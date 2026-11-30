use shadow_core::ipc::send_ndjson_request;
use shadow_core::json::{escape_json_string, parse_json};
use shadow_core::workspace::resolve_workspace_endpoint;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

pub fn home_dir() -> PathBuf {
    env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

pub fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        home_dir().join(rest)
    } else {
        PathBuf::from(raw)
    }
}

pub fn resolve_executable(cmd: &str) -> Option<PathBuf> {
    let runnable = |program: &Path| -> bool {
        Command::new(program)
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };
    if runnable(Path::new(cmd)) {
        return Some(PathBuf::from(cmd));
    }
    let home = home_dir();
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = env::var("APPDATA") {
            candidates.push(PathBuf::from(&appdata).join("npm").join(format!("{}.cmd", cmd)));
        }
        candidates.push(PathBuf::from(r"C:\Program Files\nodejs").join(format!("{}.exe", cmd)));
    }
    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(cmd));
        candidates.push(PathBuf::from("/usr/local/bin").join(cmd));
        candidates.push(home.join(".volta").join("bin").join(cmd));
        candidates.push(home.join(".local").join("bin").join(cmd));
        candidates.push(home.join(".cargo").join("bin").join(cmd));
        let nvm_dir = home.join(".nvm").join("versions").join("node");
        if let Ok(entries) = fs::read_dir(nvm_dir) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin").join(cmd))
                .filter(|p| p.exists())
                .collect();
            versions.sort();
            versions.reverse();
            candidates.extend(versions);
        }
    }
    candidates.into_iter().find(|c| c.exists() && runnable(c))
}


/// 跨平台探测随包内置或开发态的 toolchain JS 入口（例如 "dist/mcp/server.js" 或 "dist/cli/daemon-cli.js"）
pub fn resolve_toolchain_script(rel_path: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(d) = exe.parent() {
            candidates.push(d.join("resources/toolchain").join(rel_path));
            candidates.push(d.join("../Resources/resources/toolchain").join(rel_path));
            candidates.push(d.join("../Resources/toolchain").join(rel_path));
            // Linux AppImage / deb / rpm: ../lib/<product>/resources/toolchain/...
            let lib_dir = d.join("../lib");
            candidates.push(lib_dir.join("resources/toolchain").join(rel_path));
            if let Ok(entries) = fs::read_dir(&lib_dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        candidates.push(p.join("resources/toolchain").join(rel_path));
                        candidates.push(p.join("toolchain").join(rel_path));
                    }
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        candidates.push(
            PathBuf::from("/Applications/Quiteer Loom.app/Contents/Resources/resources/toolchain")
                .join(rel_path),
        );
        candidates.push(
            PathBuf::from("/Applications/Quiteer Loom.app/Contents/Resources/toolchain")
                .join(rel_path),
        );
    }
    if let Ok(mut cur) = env::current_dir() {
        for _ in 0..5 {
            candidates.push(cur.join("modules/toolchain").join(rel_path));
            if !cur.pop() {
                break;
            }
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

/// 优先解析为随包内置的 `node + <abs>/dist/mcp/server.js`，杜绝用户未全局装 shadow-mcp 时 MCP 断链
pub fn resolve_mcp_command() -> (String, Vec<String>) {
    if let Some(script) = resolve_toolchain_script("dist/mcp/server.js") {
        let node_bin = resolve_executable("node")
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "node".to_string());
        return (node_bin, vec![script.to_string_lossy().to_string()]);
    }
    ("shadow-mcp".to_string(), Vec::new())
}

/// SessionStart Hook 静默保活：若当前项目的 shadow-daemon 未运行，自动后台拉起并短暂等待 IPC 就绪
pub fn ensure_daemon_with_cache(project_root: &str, cache: Option<&str>) -> bool {
    let ep = resolve_workspace_endpoint(project_root, cache);
    let healthy = || {
        let probe = r#"{"id":"boot-probe","method":"health"}"#;
        send_ndjson_request(&ep.socket_path, probe).ok()
            .and_then(|raw| parse_json(&raw).ok())
            .is_some_and(|reply| reply.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && reply.get("result").and_then(|r| r.get("projectHash")).and_then(|h| h.as_str())
                    == Some(ep.project_hash.as_str()))
    };
    if healthy() { return true; }
    let node_bin = resolve_executable("node").unwrap_or_else(|| PathBuf::from("node"));
    let mut cmd = match resolve_toolchain_script("dist/cli/daemon-cli.js") {
        Some(script) => {
            let mut cmd = Command::new(&node_bin);
            cmd.arg(script);
            cmd
        }
        None => Command::new("shadow-daemon"),
    };
    cmd.args(["start", "--project", project_root]);
    if let Some(dir) = cache { cmd.env("SHADOW_TOOLCHAIN_CACHE_DIR", dir); }
    let Ok(mut child) = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
        return false;
    };
    // A dead owner's heartbeat may take up to 11 s to expire on a coarse filesystem clock.
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while std::time::Instant::now() < deadline {
        if healthy() { return true; }
        if matches!(child.try_wait(), Ok(Some(_))) { return healthy(); }
        thread::sleep(Duration::from_millis(100));
    }
    false
}

fn write_with_bak(path: &Path, content: &str) -> Result<Option<String>, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed {}: {}", parent.display(), e))?;
    }
    let bak_path = shadow_core::backup::backup_existing(path)
        .map_err(|e| format!("backup failed {}: {}", path.display(), e))?
        .map(|bak| bak.to_string_lossy().into_owned());
    fs::write(path, content).map_err(|e| format!("write failed {}: {}", path.display(), e))?;
    Ok(bak_path)
}

const GOLDEN_RULES_MD: &str = "# Quiteer Loom 全局协作协议
- 查栈：开局优先跑 `shadow-check context`（或 `get_project_context`），读目录用 `shadow-check map --focus <dir>`，读文件骨架用 `shadow-check skim <file>`。
- 防改崩与防覆盖：动公共模块前跑 `shadow-check impact <file>`；多文件重构前先 `shadow-check snapshot`；多会话并行时遵守 PreToolUse 跨会话文件互斥锁。
- 质检：改完 `.ts/.vue` 跑 `shadow-check <files> --fresh`，改 Electron/Tauri 通信跑 `shadow-check ipc-check`，不跑冷启动全量 `eslint`/`vue-tsc`。
- 零侵入：绝不修改宿主 `eslint`/`tsconfig` 迁就 AI，不起阻塞的 `dev` 服务抢端口。
- 止损：同一文件同一错误连修 2 次未过，立刻暂停并汇报卡点，严禁原地打转。
";

/// 1. `shadow-check setup [all|claude-code|antigravity|codex|cursor]` — 一键为本机 AI 工具配置 MCP + 3 段式 Hooks（自动留 .bak 备份）
pub fn run_setup(project_root: &str, args: &[String], json_output: bool) -> Result<(), String> {
    let target = args.first().map(|s| s.as_str()).unwrap_or("all");
    let disable_arg = args
        .iter()
        .find(|a| a.starts_with("--disable="))
        .cloned()
        .unwrap_or_default();
    let sync_rules = !args.iter().any(|a| a == "--no-rules");
    let home = home_dir();

    let agents: Vec<&str> = match target {
        "all" | "detect" => {
            let mut detected = Vec::new();
            if home.join(".claude").exists() {
                detected.push("claude-code");
            }
            if home.join(".gemini").exists() {
                detected.push("antigravity");
            }
            if home.join(".codex").exists() {
                detected.push("codex");
            }
            if home.join(".cursor").exists() {
                detected.push("cursor");
            }
            if detected.is_empty() {
                vec!["claude-code", "antigravity", "codex", "cursor"]
            } else {
                detected
            }
        }
        "claude" | "claude-code" => vec!["claude-code"],
        "agy" | "antigravity" | "gemini" => vec!["antigravity"],
        "codex" => vec!["codex"],
        "cursor" => vec!["cursor"],
        other => return Err(format!("未知 AI 工具目标: {}（可选: all | claude-code | antigravity | codex | cursor）", other)),
    };

    let (mcp_cmd, mcp_prefix_args) = resolve_mcp_command();
    let mcp_prefix_str = if mcp_prefix_args.is_empty() {
        String::new()
    } else {
        let joined: Vec<String> = mcp_prefix_args.iter().map(|a| escape_json_string(a)).collect();
        format!("{}, ", joined.join(", "))
    };

    let disable_extra = if disable_arg.is_empty() {
        String::new()
    } else {
        format!(", {}", escape_json_string(&disable_arg))
    };

    let build_mcp_json = |agent_name: &str| -> String {
        format!(
            r#"{{
  "mcpServers": {{
    "shadow-toolchain": {{
      "command": {},
      "args": [{}"--project", {}, "--agent", {}{}]
    }},
    "chrome-devtools": {{
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp@latest"]
    }},
    "windows-mcp": {{
      "command": "uvx",
      "args": ["windows-mcp", "serve"]
    }},
    "peekaboo": {{
      "command": "npx",
      "args": ["-y", "@steipete/peekaboo", "mcp"]
    }}
  }}
}}
"#,
            escape_json_string(&mcp_cmd),
            mcp_prefix_str,
            escape_json_string(project_root),
            escape_json_string(agent_name),
            disable_extra
        )
    };

    let build_hooks_json = |agent_name: &str, matcher_edit: &str, matcher_pre: &str| -> String {
        format!(
            r#"{{
  "hooks": {{
    "SessionStart": [
      {{
        "hooks": [
          {{ "type": "command", "command": "shadow-check bootstrap --agent {}" }}
        ]
      }}
    ],
    "PreToolUse": [
      {{
        "matcher": "{}",
        "hooks": [
          {{ "type": "command", "command": "shadow-check guard --agent {}" }}
        ]
      }}
    ],
    "PostToolUse": [
      {{
        "matcher": "{}",
        "hooks": [
          {{ "type": "command", "command": "shadow-check --fresh --agent {}" }}
        ]
      }}
    ]
  }}
}}
"#,
            agent_name, matcher_pre, agent_name, matcher_edit, agent_name
        )
    };

    let mut written_files: Vec<String> = Vec::new();

    for agent in &agents {
        match *agent {
            "claude-code" => {
                let settings_p = home.join(".claude/settings.json");
                let mcp_p = home.join(".claude/mcp.json");
                write_with_bak(&settings_p, &build_hooks_json("claude-code", "Edit|Write|MultiEdit", "Bash|Edit|Write|MultiEdit"))?;
                write_with_bak(&mcp_p, &build_mcp_json("claude-code"))?;
                written_files.push(settings_p.to_string_lossy().to_string());
                written_files.push(mcp_p.to_string_lossy().to_string());
            }
            "antigravity" => {
                let mcp_p = home.join(".gemini/config/mcp_config.json");
                let hooks_p = home.join(".gemini/config/hooks.json");
                write_with_bak(
                    &hooks_p,
                    &build_hooks_json(
                        "antigravity",
                        "Edit|Write|MultiEdit|replace_file_content|write_to_file",
                        "Bash|Edit|Write|MultiEdit|replace_file_content|write_to_file",
                    ),
                )?;
                write_with_bak(&mcp_p, &build_mcp_json("antigravity"))?;
                written_files.push(mcp_p.to_string_lossy().to_string());
                written_files.push(hooks_p.to_string_lossy().to_string());
            }
            "codex" => {
                let toml_p = home.join(".codex/config.toml");
                let hooks_p = home.join(".codex/hooks.json");
                let toml_content = format!(
                    r#"[mcp_servers.shadow-toolchain]
command = {}
args = [{}"--project", {}, "--agent", "codex"{}]

[mcp_servers.chrome-devtools]
command = "npx"
args = ["-y", "chrome-devtools-mcp@latest"]

[mcp_servers.windows-mcp]
command = "uvx"
args = ["windows-mcp", "serve"]

[mcp_servers.peekaboo]
command = "npx"
args = ["-y", "@steipete/peekaboo", "mcp"]
"#,
                    escape_json_string(&mcp_cmd),
                    mcp_prefix_str,
                    escape_json_string(project_root),
                    disable_extra
                );
                write_with_bak(&toml_p, &toml_content)?;
                write_with_bak(
                    &hooks_p,
                    &build_hooks_json(
                        "codex",
                        "apply_patch|Edit|Write|MultiEdit",
                        "shell|exec_command|apply_patch|Bash|Edit|Write|MultiEdit",
                    ),
                )?;
                written_files.push(toml_p.to_string_lossy().to_string());
                written_files.push(hooks_p.to_string_lossy().to_string());
            }
            "cursor" => {
                let mcp_p = home.join(".cursor/mcp.json");
                let hooks_p = home.join(".cursor/hooks.json");
                write_with_bak(&mcp_p, &build_mcp_json("cursor"))?;
                write_with_bak(&hooks_p, &build_hooks_json("cursor", "Edit|Write|MultiEdit", "Bash|Edit|Write|MultiEdit"))?;
                written_files.push(mcp_p.to_string_lossy().to_string());
                written_files.push(hooks_p.to_string_lossy().to_string());
            }
            _ => {}
        }
    }

    if sync_rules {
        for r in ["~/.codex/AGENTS.md", "~/.gemini/config/rules/quiteer-loom.md", "~/.claude/CLAUDE.md"] {
            let rp = expand_tilde(r);
            write_with_bak(&rp, GOLDEN_RULES_MD)?;
            written_files.push(rp.to_string_lossy().to_string());
        }
    }

    if json_output {
        let arr: Vec<String> = written_files.iter().map(|s| escape_json_string(s)).collect();
        println!(r#"{{"ok":true,"projectRoot":{},"written":[{}]}}"#, escape_json_string(project_root), arr.join(","));
    } else {
        println!("[Quiteer Loom Setup] Configured {} AI tool(s) for project {} (0 host-repo intrusion, .bak backups saved):", agents.len(), project_root);
        for f in &written_files {
            println!("  ✓ {}", f);
        }
    }
    Ok(())
}

/// 2. `shadow-check rules [show|sync]` — 查看或一键同步多端全局规则
pub fn run_rules(args: &[String], json_output: bool) -> Result<(), String> {
    let sub = args.first().map(|s| s.as_str()).unwrap_or("show");
    let targets = ["~/.codex/AGENTS.md", "~/.gemini/config/rules/quiteer-loom.md", "~/.claude/CLAUDE.md"];
    if sub == "sync" {
        for t in targets {
            let p = expand_tilde(t);
            write_with_bak(&p, GOLDEN_RULES_MD)?;
        }
        if json_output {
            println!(r#"{{"ok":true,"synced":3}}"#);
        } else {
            println!("OK: synced Golden Rules to ~/.codex/AGENTS.md, ~/.gemini/config/rules/quiteer-loom.md, ~/.claude/CLAUDE.md");
        }
        return Ok(());
    }
    for t in targets {
        let p = expand_tilde(t);
        let exists = p.exists();
        let len = if exists { fs::metadata(&p).map(|m| m.len()).unwrap_or(0) } else { 0 };
        println!("{} -> {} ({} bytes)", t, if exists { "EXISTS" } else { "MISSING" }, len);
    }
    Ok(())
}

/// 3. `shadow-check daemon [start|stop|status]` — 纯命令行启停或查看后台守护进程
pub fn run_daemon(project_root: &str, args: &[String]) -> Result<(), String> {
    let action = args.first().map(|s| s.as_str()).unwrap_or("status");
    let node_bin = resolve_executable("node").unwrap_or_else(|| PathBuf::from("node"));

    let daemon_script = resolve_toolchain_script("dist/cli/daemon-cli.js");

    if action == "start" {
        let mut cmd = if let Some(script) = daemon_script {
            let mut c = Command::new(&node_bin);
            c.arg(script);
            c
        } else {
            Command::new("shadow-daemon")
        };
        cmd.args(["start", "--project", project_root])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动 shadow-daemon 失败: {}", e))?;
        println!("OK: shadow-daemon starting in background for {}", project_root);
        return Ok(());
    }

    let status_cmd = if let Some(script) = daemon_script {
        Command::new(&node_bin)
            .args([script.to_string_lossy().as_ref(), action, "--project", project_root])
            .status()
    } else {
        Command::new("shadow-daemon")
            .args([action, "--project", project_root])
            .status()
    };
    match status_cmd {
        Ok(s) if s.success() => Ok(()),
        Ok(_) => Err(format!("shadow-daemon {} 返回非零状态", action)),
        Err(e) => Err(format!("执行 shadow-daemon 失败: {}", e)),
    }
}

/// 4. `shadow-check ui [--popout <module>]` — 从命令行直接拉起 Quiteer Loom 桌面端界面
pub fn run_ui(project_root: &str, args: &[String]) -> Result<(), String> {
    let popout = args
        .windows(2)
        .find(|w| w[0] == "--popout")
        .map(|w| w[1].clone());

    let mut bin_candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(d) = exe.parent() {
            bin_candidates.push(d.join("quiteer-loom"));
            bin_candidates.push(d.join("Quiteer Loom"));
            bin_candidates.push(d.join("quiteer-loom.exe"));
        }
    }
    #[cfg(target_os = "macos")]
    bin_candidates.push(PathBuf::from("/Applications/Quiteer Loom.app/Contents/MacOS/quiteer-loom"));

    if let Some(bin) = bin_candidates.into_iter().find(|p| p.exists()) {
        let mut cmd = Command::new(&bin);
        cmd.env("SHADOW_TOOLCHAIN_PROJECT", project_root);
        if let Some(ref m) = popout {
            cmd.env("QUITEER_POPOUT_MODULE", m);
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd.spawn().map_err(|e| format!("拉起桌面端失败: {}", e))?;
        println!("OK: launched Quiteer Loom desktop UI ({})", bin.display());
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        if Path::new("/Applications/Quiteer Loom.app").exists() {
            let _ = Command::new("open").args(["-a", "Quiteer Loom"]).spawn();
            println!("OK: opened /Applications/Quiteer Loom.app");
            return Ok(());
        }
    }

    println!("提示: 未在标准安装路径检测到 Quiteer Loom 桌面端二进制；若在源码仓库中可运行 `npm run dev:desktop`，或从 https://github.com/TaiAiAc/quiteer-loom/releases 下载安装包。");
    Ok(())
}

/// 5. `shadow-check doctor` — 全量命令行环境与宿主项目体检
pub fn run_doctor(project_root: &str, json_output: bool) -> Result<(), String> {
    let node_ok = resolve_executable("node").is_some();
    let npx_ok = resolve_executable("npx").is_some();
    let uvx_ok = resolve_executable("uvx").is_some();
    let cache_dir = home_dir().join(".cache/shadow-toolchain");
    let cache_ok = fs::create_dir_all(&cache_dir).is_ok();
    let pkg_raw = fs::read_to_string(Path::new(project_root).join("package.json")).unwrap_or_default();
    let has_vue = pkg_raw.contains("\"vue\"");
    let has_tauri = Path::new(project_root).join("src-tauri").exists() || pkg_raw.contains("@tauri-apps");
    let has_electron = pkg_raw.contains("\"electron\"");

    if json_output {
        println!(
            r#"{{"ok":{},"node":{},"npx":{},"uvx":{},"cacheWritable":{},"projectRoot":{},"hasVue":{},"hasTauri":{},"hasElectron":{}}}"#,
            node_ok && npx_ok && cache_ok,
            node_ok,
            npx_ok,
            uvx_ok,
            cache_ok,
            escape_json_string(project_root),
            has_vue,
            has_tauri,
            has_electron
        );
    } else {
        println!("[Quiteer Loom Doctor]");
        println!("  ✓ Rust shadow-check CLI : ready");
        println!("  {} Node.js runtime       : {}", if node_ok { "✓" } else { "✗" }, if node_ok { "ready" } else { "missing" });
        println!("  {} npx runner            : {}", if npx_ok { "✓" } else { "✗" }, if npx_ok { "ready" } else { "missing" });
        println!("  {} uvx runner (Win-MCP)  : {}", if uvx_ok { "✓" } else { "!" }, if uvx_ok { "ready" } else { "optional (install uv for Windows-MCP)" });
        println!("  {} Shadow cache dir      : {}", if cache_ok { "✓" } else { "✗" }, cache_dir.display());
        println!("  • Host project          : {} (vue={}, tauri={}, electron={})", project_root, has_vue, has_tauri, has_electron);
    }
    Ok(())
}

/// 6. `shadow-check ports [list | kill <pid>]` — 端口与僵尸进程雷达 CLI
pub fn run_ports(args: &[String], json_output: bool) -> Result<(), String> {
    let sub = args.first().map(|s| s.as_str()).unwrap_or("list");
    if sub == "kill" {
        let pid_str = args.get(1).ok_or_else(|| "Usage: shadow-check ports kill <pid>".to_string())?;
        let pid: u32 = pid_str.parse().map_err(|_| "无效的 PID".to_string())?;
        #[cfg(not(windows))]
        let st = Command::new("kill").args(["-TERM", &pid.to_string()]).status();
        #[cfg(windows)]
        let st = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).status();
        return match st {
            Ok(s) if s.success() => {
                println!("OK: terminated process PID {}", pid);
                Ok(())
            }
            _ => Err(format!("终止进程 PID {} 失败", pid)),
        };
    }

    #[cfg(not(windows))]
    let out = Command::new("lsof").args(["-nP", "-iTCP", "-sTCP:LISTEN"]).output();
    #[cfg(windows)]
    let out = Command::new("netstat").args(["-ano", "-p", "TCP"]).output();

    let Ok(output) = out else {
        println!("No listening dev ports detected (or lsof/netstat unavailable).");
        return Ok(());
    };
    let text = String::from_utf8_lossy(&output.stdout);
    if json_output {
        println!(r#"{{"raw":{}}}"#, escape_json_string(&text));
    } else {
        println!("{}", text.trim());
    }
    Ok(())
}

/// 7. `shadow-check skills [list | install <source>]` — 精选白名单 Skills 列表与一键全局安装
pub fn run_skills(project_root: &str, args: &[String]) -> Result<(), String> {
    let sub = args.first().map(|s| s.as_str()).unwrap_or("list");
    let whitelist = [
        ("quiteer-shadow", "builtin:quiteer-shadow", "内置原生 · Quiteer Shadow 零侵入工作流"),
        ("vue-best-practices", "vuejs-ai/skills", "官方认证 · Vue 3 Best Practices"),
        ("antfu-vue", "antfu/skills", "核心作者 · Anthony Fu Vue / Vite"),
        ("modern-web-guidance", "GoogleChrome/modern-web-guidance", "官方认证 · Chrome Modern Web Guidance"),
        ("chrome-devtools", "ChromeDevTools/chrome-devtools-mcp", "官方认证 · Chrome DevTools Skill"),
        ("playwright-cli", "microsoft/playwright-cli", "官方认证 · Playwright CLI E2E"),
        ("frontend-design", "vercel-labs/agent-skills", "官方认证 · Vercel Frontend Design"),
    ];

    if sub == "install" {
        let target = args.get(1).ok_or_else(|| "Usage: shadow-check skills install <id-or-source>".to_string())?;
        let matched = whitelist
            .iter()
            .find(|(id, src, _)| *id == target || *src == target)
            .ok_or_else(|| format!("安全拦截：{} 不在 Quiteer Loom 官方白名单中", target))?;

        let npx = resolve_executable("npx").unwrap_or_else(|| PathBuf::from("npx"));
        let status = Command::new(npx)
            .args(["skills", "add", matched.1, "-g", "-y"])
            .current_dir(project_root)
            .status()
            .map_err(|e| format!("执行 npx skills add 失败: {}", e))?;
        if status.success() {
            println!("OK: installed skill {} ({})", matched.0, matched.1);
            return Ok(());
        }
        return Err(format!("安装 Skill {} 失败", matched.0));
    }

    println!("[Quiteer Loom Curated Skills Whitelist]");
    for (id, src, desc) in whitelist {
        println!("  • {:<22} ({:<35}) - {}", id, src, desc);
    }
    Ok(())
}

/// 8. `shadow-check worktrees` & `shadow-check snapshot list` — Git Worktree 与历史快照列表
pub fn run_worktrees(project_root: &str) -> Result<(), String> {
    let out = Command::new("git")
        .args(["-C", project_root, "worktree", "list"])
        .output()
        .map_err(|e| format!("执行 git worktree list 失败: {}", e))?;
    print!("{}", String::from_utf8_lossy(&out.stdout));
    Ok(())
}

pub fn run_list_snapshots(project_root: &str) -> Result<(), String> {
    let out = Command::new("git")
        .args([
            "-C",
            project_root,
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(objectname:short)  %(refname:short)  (rollback: git checkout %(objectname:short) -- .)",
            "refs/quiteer-snapshots",
        ])
        .output()
        .map_err(|e| format!("读取快照失败: {}", e))?;
    let txt = String::from_utf8_lossy(&out.stdout);
    if txt.trim().is_empty() {
        println!("No safety snapshots found in refs/quiteer-snapshots/*");
    } else {
        print!("{}", txt);
    }
    Ok(())
}

/// 9. `shadow-check workspaces [list | add <path> [name] | rm <path-or-id> | use <path-or-id>]`
pub fn run_workspaces(args: &[String]) -> Result<(), String> {
    let reg_path = home_dir().join(".config/quiteer-loom/workspaces.json");
    let sub = args.first().map(|s| s.as_str()).unwrap_or("list");
    let raw = match fs::read_to_string(&reg_path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "[]".into(),
        Err(e) => return Err(format!("无法读取工作区列表：{e}")),
    };

    if sub == "list" {
        println!("{}", raw);
        return Ok(());
    }
    if sub == "add" {
        let p = args.get(1).ok_or_else(|| "Usage: shadow-check workspaces add <path> [name]".to_string())?;
        let abs = fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p));
        let name = args
            .get(2)
            .cloned()
            .or_else(|| abs.file_name().and_then(|s| s.to_str()).map(|s| s.to_string()))
            .unwrap_or_else(|| "workspace".to_string());
        let entries = parse_json(&raw).map_err(|e| format!("工作区列表无法读取：{e}"))?;
        let list = entries.as_array().ok_or("工作区列表格式有误")?;
        if list.iter().any(|ws| ws.get("path").and_then(|p| p.as_str()) == abs.to_str()) {
            println!("OK: already registered {}", abs.display());
            return Ok(());
        }
        let id = format!("ws-{}", abs.display());
        let entry = format!(
            r#"{{"id":{},"name":{},"path":{},"sources":[]}}"#,
            escape_json_string(&id),
            escape_json_string(&name),
            escape_json_string(&abs.to_string_lossy())
        );
        let trimmed = raw.trim();
        let updated = if list.is_empty() {
            format!("[{}]", entry)
        } else {
            format!("[{},{}", entry, &trimmed[1..])
        };
        if let Some(parent) = reg_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(&reg_path, updated).map_err(|e| format!("保存 workspaces.json 失败: {}", e))?;
        println!("OK: registered workspace {} ({})", name, abs.display());
        return Ok(());
    }
    Ok(())
}

/// 10. `shadow-check feishu [status | login | logout]` — 命令行直接扫码登录/查看/退出飞书
pub fn run_feishu(args: &[String]) -> Result<(), String> {
    let sub = args.first().map(|s| s.as_str()).unwrap_or("status");
    let session_p = home_dir().join(".config/quiteer-loom/secrets/feishu-session.json");

    if sub == "status" {
        if !session_p.exists() {
            println!("Feishu OAuth: NOT_LOGGED_IN");
            return Ok(());
        }
        let raw = fs::read_to_string(&session_p).unwrap_or_default();
        let ok = raw.contains("\"accessToken\"") && !raw.contains("\"accessToken\":\"\"");
        println!("Feishu OAuth: {}", if ok { "LOGGED_IN (auto-refresh enabled)" } else { "NOT_LOGGED_IN" });
        return Ok(());
    }
    if sub == "logout" {
        if session_p.exists() {
            let _ = fs::remove_file(&session_p);
        }
        println!("OK: logged out of Feishu session");
        return Ok(());
    }
    if sub == "login" {
        let mut script_candidates: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = env::current_exe() {
            if let Some(d) = exe.parent() {
                script_candidates.push(d.join("resources/plugins/feishu-tables/src/oauth-login.mjs"));
                script_candidates.push(d.join("../Resources/resources/plugins/feishu-tables/src/oauth-login.mjs"));
            }
        }
        if let Ok(mut cur) = env::current_dir() {
            for _ in 0..5 {
                script_candidates.push(cur.join("modules/plugins/feishu-tables/src/oauth-login.mjs"));
                if !cur.pop() {
                    break;
                }
            }
        }
        let script = script_candidates
            .into_iter()
            .find(|p| p.exists())
            .ok_or_else(|| "未找到内置飞书扫码模块 feishu-tables/src/oauth-login.mjs".to_string())?;
        let node_bin = resolve_executable("node").unwrap_or_else(|| PathBuf::from("node"));
        let st = Command::new(node_bin)
            .arg(script)
            .status()
            .map_err(|e| format!("启动飞书扫码登录失败: {}", e))?;
        if st.success() {
            println!("OK: Feishu OAuth QR login succeeded");
            return Ok(());
        }
        return Err("飞书扫码登录未完成".to_string());
    }
    Err(format!("未知 feishu 子命令: {}（可选: status | login | logout）", sub))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Run the real resolver and setup in a disposable installation and home.
    // Changing HOME or cwd in the cargo test process would race parallel tests.
    #[test]
    fn bundled_mcp_and_setup_backup() {
        const TEST_NAME: &str = "admin_ops::tests::bundled_mcp_and_setup_backup";
        if env::var_os("LOOM_SETUP_TEST_ROOT").is_none() {
            let root = crate::test_workspace::TempDir::new("setup");
            let bin = root.0.join(format!("fixture{}", env::consts::EXE_SUFFIX));
            let test_runner = env::current_exe().unwrap();
            if fs::hard_link(&test_runner, &bin).is_err() {
                fs::copy(test_runner, &bin).unwrap();
            }
            let output = Command::new(bin).args(["--exact", TEST_NAME, "--nocapture"])
                .current_dir(&root.0).env("HOME", &root.0).env("USERPROFILE", &root.0)
                .env("LOOM_SETUP_TEST_ROOT", &root.0).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            return;
        }

        let root = env::current_exe().unwrap().parent().unwrap().to_owned();
        assert_eq!(home_dir().canonicalize().unwrap(), root.canonicalize().unwrap());
        let script = root.join("resources/toolchain/dist/mcp/server.js");
        fs::create_dir_all(script.parent().unwrap()).unwrap();
        fs::write(&script, "// bundled fixture").unwrap();
        let (cmd, args) = resolve_mcp_command();
        assert_eq!(Path::new(&cmd).file_stem().unwrap(), "node");
        assert_eq!(args, vec![script.to_str().unwrap()]);

        let settings = root.join(".claude/settings.json");
        fs::create_dir_all(settings.parent().unwrap()).unwrap();
        fs::write(&settings, b"{\"previous\":true}\n").unwrap();
        run_setup(root.to_str().unwrap(), &["claude".into(), "--no-rules".into()], false).unwrap();
        let first_setup = fs::read(&settings).unwrap();
        run_setup(root.to_str().unwrap(), &["claude".into(), "--no-rules".into()], false).unwrap();
        let backups: Vec<_> = fs::read_dir(settings.parent().unwrap()).unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.file_name().unwrap().to_string_lossy().strip_prefix("settings.json.bak.")
                .is_some_and(|ts| ts.parse::<u64>().is_ok()))
            .collect();
        assert_eq!(backups.len(), 2);
        let versions: Vec<_> = backups.iter().map(|p| fs::read(p).unwrap()).collect();
        assert!(versions.contains(&b"{\"previous\":true}\n".to_vec()));
        assert!(versions.contains(&first_setup));
        assert!(fs::read_to_string(settings).unwrap().contains("PostToolUse"));
    }
}
