use shadow_core::ipc::send_ndjson_request;
use shadow_core::json::{escape_json_string, parse_json};
use shadow_core::workspace::{physical_destination, resolve_workspace_endpoint};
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

fn codex_home() -> PathBuf {
    env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".codex"))
}

pub fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/.codex/") {
        codex_home().join(rest)
    } else if let Some(rest) = raw.strip_prefix("~/.claude/") {
        env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)
            .unwrap_or_else(|| home_dir().join(".claude")).join(rest)
    } else if let Some(rest) = raw.strip_prefix("~/") {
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
    #[allow(unused_variables)]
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
            // Standalone installations keep each build's runtime beside the CLI.
            let revision = option_env!("LOOM_CLI_RUNTIME_ID").unwrap_or(env!("CARGO_PKG_VERSION"));
            candidates.push(d.join("quiteer-loom-runtime").join(revision).join("toolchain").join(rel_path));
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
pub fn resolve_mcp_command() -> Result<(String, Vec<String>), String> {
    if let Some(script) = resolve_toolchain_script("dist/mcp/server.js") {
        let node = runtime_node(&script)?;
        return Ok((node.to_string_lossy().into_owned(), vec![script.to_string_lossy().into_owned()]));
    }
    // A separately installed stdio server need not implement --version.
    let path = env::var_os("PATH").unwrap_or_default();
    for dir in env::split_paths(&path).filter(|dir| dir.is_absolute()) {
        for name in if cfg!(windows) { &["shadow-mcp.exe", "shadow-mcp.cmd"][..] } else { &["shadow-mcp"][..] } {
            let file = dir.join(name);
            if !file.is_file() { continue; }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if !fs::metadata(&file).is_ok_and(|m| m.permissions().mode() & 0o111 != 0) { continue; }
            }
            return Ok((file.to_string_lossy().into_owned(), vec![]));
        }
    }
    Err("未找到 shadow-mcp，请安装包含运行时的完整 CLI 归档或桌面版。".into())
}

fn runtime_node(script: &Path) -> Result<PathBuf, String> {
    shadow_core::bundled_node(script).or_else(|| resolve_executable("node"))
        .ok_or_else(|| "未找到 Node 运行时，请重新安装完整 CLI 或桌面版。".into())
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
    let mut cmd = match resolve_toolchain_script("dist/cli/daemon-cli.js") {
        Some(script) => {
            let node = shadow_core::bundled_node(&script).or_else(|| resolve_executable("node")).unwrap_or_else(|| PathBuf::from("node"));
            let mut cmd = Command::new(node);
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

const GOLDEN_RULES_MD: &str = "# Quiteer Loom 全局协作协议
- 查询项目链接：每次相关提问或追问都调用 pull_source 或 shadow-check pull，引用当次结果。拉取失败时说明原因，历史包仅供人工查档。
- 查栈：开局优先跑 `shadow-check context`（或 `get_project_context`），读目录用 `shadow-check map --focus <dir>`，读文件骨架用 `shadow-check skim <file>`。
- 防改崩与防覆盖：动公共模块前跑 `shadow-check impact <file>`；多文件重构前先 `shadow-check snapshot`；多会话并行时遵守 PreToolUse 跨会话文件互斥锁。
- 质检：改完 `.ts/.vue` 跑 `shadow-check <files> --fresh`，改 Electron/Tauri 通信跑 `shadow-check ipc-check`，不跑冷启动全量 `eslint`/`vue-tsc`。
- 零侵入：绝不修改宿主 `eslint`/`tsconfig` 迁就 AI，不起阻塞的 `dev` 服务抢端口。
- 止损：同一文件同一错误连修 2 次未过，立刻暂停并汇报卡点，严禁原地打转。
";

/// 1. `shadow-check setup [all|claude-code|antigravity|codex|cursor|deepseek]` — 一键为本机 AI 工具配置 MCP + 3 段式 Hooks（自动留 .bak 备份）
pub fn run_setup(project_root: &str, args: &[String], json_output: bool, cache_dir: Option<&str>) -> Result<(), String> {
    let project = Path::new(project_root);
    if !project.is_dir() { return Err(format!("项目目录无效: {}", project.display())); }
    let canonical = shadow_core::workspace::resolve_canonical_path(project);
    let project_root = canonical.as_str();
    if !shadow_core::workspace::plugin_is_enabled(&home_dir(), project_root, "ai-harness") {
        return Err("此工作区已停用 AI 接入插件。".into());
    }
    let target = args.first().map(|s| s.as_str()).unwrap_or("all");
    let disable_arg = args
        .iter()
        .find(|a| a.starts_with("--disable="))
        .cloned()
        .unwrap_or_default();
    let sync_rules = !args.iter().any(|a| a == "--no-rules");
    #[allow(unused_variables)]
    let home = home_dir();

    let claude_settings = expand_tilde("~/.claude/settings.json");
    let claude_profile = env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)
        .unwrap_or_else(|| home.clone()).join(".claude.json");

    let agents: Vec<&str> = match target {
        "all" | "detect" => {
            let mut detected = Vec::new();
            if claude_profile.exists() || claude_settings.parent().is_some_and(Path::is_dir) {
                detected.push("claude-code");
            }
            if home.join(".gemini").exists() {
                detected.push("antigravity");
            }
            if codex_home().is_dir() {
                detected.push("codex");
            }
            if home.join(".cursor").exists() {
                detected.push("cursor");
            }
            let dsh_home = std::env::var_os("DSH_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".dsh"));
            if dsh_home.is_dir() { detected.push("deepseek"); }
            if detected.is_empty() {
                vec!["claude-code", "antigravity", "codex", "cursor"]
            } else {
                detected
            }
        }
        "claude" | "claude-code" => vec!["claude-code"],
        "agy" | "antigravity" | "gemini" => vec!["antigravity"],
        "deepseek" | "deepseek-harness" | "dsh" => vec!["deepseek"],
        "codex" => vec!["codex"],
        "cursor" => vec!["cursor"],
        other => return Err(format!("未知 AI 工具目标: {}（可选: all | claude-code | antigravity | codex | cursor | deepseek）", other)),
    };

    if agents.contains(&"codex") {
        let host = fs::canonicalize(project).map_err(|e| e.to_string())?;
        let dir = std::path::absolute(codex_home()).map_err(|e| e.to_string())?;
        for name in ["config.toml", "hooks.json", "AGENTS.md"] {
            if name == "AGENTS.md" && !sync_rules { continue; }
            let file = dir.join(name);
            if physical_destination(&file).map_err(|e| format!("{}: {}", file.display(), e))?.starts_with(&host) {
                return Err(format!("Codex 配置位于宿主项目内: {}", file.display()));
            }
        }
    }

    // DeepSeek needs the CLI script as well as the MCP entry. Resolve both before
    // creating any client file or backup, including in a mixed setup all.
    if agents.contains(&"deepseek") { toolchain_command("setup")?; }
    let (mcp_cmd, mcp_prefix_args) = resolve_mcp_command()?;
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
        let prompt_hook = if matches!(agent_name, "claude-code" | "codex") {
            format!(r#""UserPromptSubmit":[{{"hooks":[{{"type":"command","command":"shadow-check source-prompt --agent {}","timeout":310}}]}}],"#, agent_name)
        } else { String::new() };
        format!(
            r#"{{
  "hooks": {{
    {prompt_hook}"SessionStart": [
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

    let mut rule_files = Vec::new();
    if sync_rules {
        for agent in &agents {
            let r = match *agent {
                "codex" => "~/.codex/AGENTS.md",
                "claude-code" => "~/.claude/CLAUDE.md",
                "antigravity" => "~/.gemini/config/rules/quiteer-loom.md",
                _ => continue,
            };
            let rp = expand_tilde(r);
            written_files.push(rp.to_string_lossy().to_string());
            rule_files.push(rp);
        }
    }

    let rules = plan_rule_files(project_root, &rule_files)?;
    let mut plans = Vec::new();
    let mut dsh_launch = None;
    for agent in &agents {
        match *agent {
            "deepseek" => {
                let mut command = toolchain_command("setup")?;
                // The Rust setup command already journals this operation, including setup all.
                command.env("QUITEER_SETUP_TRACKED", "1");
                command.args(["deepseek", "--project", project_root, "--json"]);
                if let Some(dir) = cache_dir { command.args(["--cache-dir", dir]); }
                if !disable_arg.is_empty() { command.arg(&disable_arg); }
                let output = command.output().map_err(|e| e.to_string())?;
                if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
                let receipt = parse_json(&String::from_utf8_lossy(&output.stdout)).map_err(|e| e.to_string())?;
                let file = receipt.get("written").and_then(|v| v.as_array()).and_then(|v| v.first())
                    .and_then(|v| v.as_str()).ok_or("DSH 未返回配置路径")?;
                written_files.push(file.to_owned());
                dsh_launch = Some(receipt.get("launchCommand").and_then(|v| v.as_str())
                    .ok_or("DSH 未返回启动命令")?.to_owned());
            }
            "claude-code" => {
                let host = fs::canonicalize(project).map_err(|e| e.to_string())?;
                for file in [&claude_settings, &claude_profile] {
                    let absolute = std::path::absolute(file).map_err(|e| e.to_string())?;
                    if physical_destination(&absolute).map_err(|e| e.to_string())?.starts_with(&host) {
                        return Err(format!("Claude 配置位于宿主项目内: {}", file.display()));
                    }
                }
                let hooks = build_hooks_json("claude-code", "Edit|Write|MultiEdit", "Bash|Edit|Write|MultiEdit");
                let mcp = build_mcp_json("claude-code");
                plans.extend([
                    crate::config_merge::plan(&claude_settings, |old| crate::config_merge::merge_hooks(old, &hooks))?,
                    crate::config_merge::plan(&claude_profile, |old| crate::config_merge::claude_profile(old, &mcp))?,
                ]);
                written_files.push(claude_settings.display().to_string());
                written_files.push(claude_profile.display().to_string());
            }
            "antigravity" => {
                let mcp_p = home.join(".gemini/config/mcp_config.json");
                let hooks_p = home.join(".gemini/config/hooks.json");
                plans.push(crate::config_merge::plan(&hooks_p, |_| Ok(build_hooks_json("antigravity",
                    "Edit|Write|MultiEdit|edit_file|write_file|replace_file_content|write_to_file",
                    "Bash|run_command|Edit|Write|MultiEdit|edit_file|write_file|replace_file_content|write_to_file")))?);
                plans.push(crate::config_merge::plan(&mcp_p, |_| Ok(build_mcp_json("antigravity")))?);
                written_files.push(mcp_p.to_string_lossy().to_string());
                written_files.push(hooks_p.to_string_lossy().to_string());
            }
            "codex" => {
                let toml_p = codex_home().join("config.toml");
                let hooks_p = codex_home().join("hooks.json");
                let toml_content = format!(
                    r#"[mcp_servers.shadow-toolchain]
command = {}
args = [{}"--project", {}, "--agent", "codex"{}]

"#,
                    escape_json_string(&mcp_cmd),
                    mcp_prefix_str,
                    escape_json_string(project_root),
                    disable_extra
                );
                let hooks_content = build_hooks_json(
                        "codex",
                        "apply_patch|Edit|Write|MultiEdit",
                        "shell|exec_command|apply_patch|Bash|Edit|Write|MultiEdit",
                    );
                plans.extend([
                    crate::config_merge::plan(&toml_p, |old| crate::config_merge::codex_toml(old, &toml_content))?,
                    crate::config_merge::plan(&hooks_p, |old| crate::config_merge::merge_hooks(old, &hooks_content))?,
                ]);
                written_files.push(toml_p.to_string_lossy().to_string());
                written_files.push(hooks_p.to_string_lossy().to_string());
            }
            "cursor" => {
                let mcp_p = home.join(".cursor/mcp.json");
                let hooks_p = home.join(".cursor/hooks.json");
                plans.push(crate::config_merge::plan(&mcp_p, |_| Ok(build_mcp_json("cursor")))?);
                plans.push(crate::config_merge::plan(&hooks_p, |_| Ok(build_hooks_json("cursor", "Edit|Write|MultiEdit", "Bash|Edit|Write|MultiEdit")))?);
                written_files.push(mcp_p.to_string_lossy().to_string());
                written_files.push(hooks_p.to_string_lossy().to_string());
            }
            _ => {}
        }
    }

    if !plans.is_empty() {
        let payload: Vec<_> = plans.iter().map(|plan| serde_json::json!({
            "file": plan.file, "before": plan.before, "after": plan.after,
        })).collect();
        let mut child = toolchain_command("harness-publish")?.arg(project_root).stdin(Stdio::piped())
            .stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        serde_json::to_writer(child.stdin.take().ok_or("missing stdin")?, &payload).map_err(|e| e.to_string())?;
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
    }
    crate::config_merge::publish(&rules)?;

    if json_output {
        let arr: Vec<String> = written_files.iter().map(|s| escape_json_string(s)).collect();
        let launch = dsh_launch.as_deref().map(|cmd| format!(r#","launchCommand":{}"#, escape_json_string(cmd))).unwrap_or_default();
        println!(r#"{{"ok":true,"projectRoot":{},"written":[{}]{}}}"#, escape_json_string(project_root), arr.join(","), launch);
    } else {
        println!("[Quiteer Loom Setup] Configured {} AI tool(s) for project {} (0 host-repo intrusion, .bak backups saved):", agents.len(), project_root);
        if let Some(cmd) = dsh_launch { println!("{}", cmd); }
        for f in &written_files {
            println!("  ✓ {}", f);
        }
    }
    Ok(())
}

/// 2. `shadow-check rules [show|sync]` — 查看或一键同步多端全局规则
fn plan_rule_files(project: &str, files: &[PathBuf]) -> Result<Vec<crate::config_merge::Plan>, String> {
    let host = fs::canonicalize(project).map_err(|e| e.to_string())?;
    let mut plans = Vec::new();
    for file in files {
        let absolute = std::path::absolute(file).map_err(|e| e.to_string())?;
        let dest = physical_destination(&absolute).map_err(|e| format!("{}: {e}", file.display()))?;
        if dest.starts_with(&host) {
            return Err(format!("规则目标位于宿主项目内: {}", file.display()));
        }
        plans.push(crate::config_merge::plan(&dest, |old| crate::config_merge::rules(old, GOLDEN_RULES_MD))?);
    }
    Ok(plans)
}

pub fn run_rules(project: &str, args: &[String], json_output: bool) -> Result<(), String> {
    let sub = args.first().map(|s| s.as_str()).unwrap_or("show");
    let targets = ["~/.codex/AGENTS.md", "~/.gemini/config/rules/quiteer-loom.md", "~/.claude/CLAUDE.md"];
    if sub == "sync" {
        crate::config_merge::publish(&plan_rule_files(project, &targets.map(expand_tilde))?)?;
        if json_output {
            println!(r#"{{"ok":true,"synced":3}}"#);
        } else {
            println!("OK: synced Golden Rules to {}, ~/.gemini/config/rules/quiteer-loom.md, ~/.claude/CLAUDE.md", codex_home().join("AGENTS.md").display());
        }
        return Ok(());
    }
    for t in targets {
        let p = expand_tilde(t);
        let exists = p.exists();
        let len = if exists { fs::metadata(&p).map(|m| m.len()).unwrap_or(0) } else { 0 };
        println!("{} -> {} ({} bytes)", p.display(), if exists { "EXISTS" } else { "MISSING" }, len);
    }
    Ok(())
}

/// 3. `shadow-check daemon [start|stop|status]` — 纯命令行启停或查看后台守护进程
pub fn run_daemon(project_root: &str, args: &[String], cache: Option<&str>) -> Result<(), String> {
    let action = args.first().map(|s| s.as_str()).unwrap_or("status");
    if action == "start" {
        if !Path::new(project_root).is_dir() { return Err(format!("项目目录无效：{}", project_root)); }
        if !ensure_daemon_with_cache(project_root, cache) { return Err("守护进程未能就绪，请检查运行时与项目路径。".into()); }
        println!("OK: shadow-daemon ready for {}", project_root);
        return Ok(());
    }
    let daemon_script = resolve_toolchain_script("dist/cli/daemon-cli.js");
    let node_bin = daemon_script.as_deref().and_then(shadow_core::bundled_node)
        .or_else(|| resolve_executable("node")).unwrap_or_else(|| PathBuf::from("node"));

    let mut cmd = if let Some(script) = daemon_script {
        let mut c = Command::new(node_bin);
        c.arg(script);
        c
    } else { Command::new("shadow-daemon") };
    if let Some(dir) = cache { cmd.env("SHADOW_TOOLCHAIN_CACHE_DIR", dir); }
    let status_cmd = cmd.args([action, "--project", project_root]).status();
    match status_cmd {
        Ok(s) if s.success() => Ok(()),
        Ok(_) => Err(format!("shadow-daemon {} 返回非零状态", action)),
        Err(e) => Err(format!("执行 shadow-daemon 失败: {}", e)),
    }
}

/// Open the requested page in the desktop's main window.
pub fn run_ui(project: Option<&str>, args: &[String]) -> Result<(), String> {
    let module = args.iter().position(|s| s == "--module" || s == "--popout")
        .map(|i| args.get(i + 1).filter(|value| !value.starts_with('-'))
            .ok_or("请在 --module 后指定页面，例如 plugins-hub。")).transpose()?;
    let mut dirs = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() { dirs.push(dir.to_path_buf()); }
    }
    #[cfg(windows)]
    for var in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(dir) = env::var_os(var) { dirs.push(PathBuf::from(dir).join("Quiteer Loom")); }
    }
    #[cfg(target_os = "macos")]
    dirs.push(PathBuf::from("/Applications/Quiteer Loom.app/Contents/MacOS"));
    if let Some(path) = env::var_os("PATH") { dirs.extend(env::split_paths(&path)); }

    let names = ["quiteer-desktop", "quiteer-loom", "Quiteer Loom"];
    let bin = dirs.iter().flat_map(|dir| names.iter().map(move |name|
        dir.join(format!("{}{}", name, env::consts::EXE_SUFFIX))))
        .find(|p| p.is_file()).ok_or("未找到 Quiteer Loom 桌面程序，请先安装桌面工作台。")?;
    let mut cmd = Command::new(&bin);
    if let Some(module) = module { cmd.args(["--module", module]); }
    if let Some(dir) = project {
        cmd.args(["--project", &shadow_core::workspace::resolve_canonical_path(Path::new(dir))]);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|err| format!("打开主工作台失败: {}", err))?;
    println!("OK: opened Quiteer Loom ({})", bin.display());
    Ok(())
}

fn probe_cache(workspace: &Path, project: &Path) -> std::io::Result<()> {
    let physical = physical_destination(workspace)?;
    if physical.starts_with(physical_destination(project)?) {
        return Err(std::io::Error::other("缓存必须位于宿主项目外"));
    }
    fs::create_dir_all(&physical)?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let probe = physical.join(format!(".doctor-{}-{}", std::process::id(), stamp));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&probe)?;
    let result = std::io::Write::write_all(&mut file, b"ok");
    drop(file);
    let cleanup = fs::remove_file(probe);
    result.and(cleanup)
}

/// 5. `shadow-check doctor` — 全量命令行环境与宿主项目体检
pub fn run_doctor(project_root: &str, json_output: bool, explicit_cache: Option<&str>) -> Result<(), String> {
    let daemon = resolve_toolchain_script("dist/cli/daemon-cli.js");
    let node_ok = daemon.as_deref().and_then(shadow_core::bundled_node).is_some() || resolve_executable("node").is_some();
    let daemon_ok = daemon.is_some() && node_ok;
    let mcp_ok = resolve_mcp_command().is_ok();
    let npx_ok = resolve_executable("npx").is_some();
    let uvx_ok = resolve_executable("uvx").is_some();
    let cache_dir = std::path::absolute(shadow_core::workspace::resolve_cache_base_dir(explicit_cache))
        .map_err(|e| e.to_string())?;
    let project = shadow_core::workspace::resolve_canonical_path(Path::new(project_root));
    let workspace = cache_dir.join(shadow_core::workspace::compute_project_hash(&project));
    let cache_ok = probe_cache(&workspace, Path::new(&project)).is_ok();
    let pkg_raw = fs::read_to_string(Path::new(project_root).join("package.json")).unwrap_or_default();
    let has_vue = pkg_raw.contains("\"vue\"");
    let has_tauri = Path::new(project_root).join("src-tauri").exists() || pkg_raw.contains("@tauri-apps");
    let has_electron = pkg_raw.contains("\"electron\"");

    if json_output {
        println!(
            r#"{{"ok":{},"node":{},"npx":{},"uvx":{},"cacheWritable":{},"cacheDir":{},"daemonRuntime":{},"mcpRuntime":{},"projectRoot":{},"hasVue":{},"hasTauri":{},"hasElectron":{}}}"#,
            node_ok && npx_ok && cache_ok && daemon_ok && mcp_ok,
            node_ok,
            npx_ok,
            uvx_ok,
            cache_ok,
            escape_json_string(&cache_dir.to_string_lossy()),
            daemon_ok,
            mcp_ok,
            escape_json_string(project_root),
            has_vue,
            has_tauri,
            has_electron
        );
    } else {
        println!("[Quiteer Loom Doctor]");
        println!("  ✓ Rust shadow-check CLI : ready");
        println!("    shadow-daemon runtime : {}", if daemon_ok { "ready" } else { "missing" });
        println!("    MCP runtime           : {}", if mcp_ok { "ready" } else { "missing" });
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

    let tool = if cfg!(windows) { "netstat" } else { "lsof" };
    let output = out.map_err(|e| format!("{} 端口查询失败: {}", tool, e))?;
    let no_matches = !cfg!(windows) && output.status.code() == Some(1)
        && output.stdout.is_empty() && output.stderr.is_empty();
    if !output.status.success() && !no_matches {
        return Err(format!("{} 端口查询失败 ({}): {}", tool, output.status, String::from_utf8_lossy(&output.stderr).trim()));
    }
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
        ("web-design-guidelines", "vercel-labs/agent-skills", "官方认证 · Vercel Web Design Guidelines"),
    ];

    if sub == "install" {
        let target = args.get(1).ok_or_else(|| "Usage: shadow-check skills install <id-or-source>".to_string())?;
        let target = if target == "frontend-design" { "web-design-guidelines" } else { target };
        let matched = whitelist
            .iter()
            .find(|(id, src, _)| *id == target || *src == target)
            .ok_or_else(|| format!("安全拦截：{} 不在 Quiteer Loom 官方白名单中", target))?;

        if matched.1 == "builtin:quiteer-shadow" {
            for path in shadow_core::skills::install_builtin()? { println!("{}", path.display()); }
        } else {
            let daemon = resolve_toolchain_script("dist/cli/daemon-cli.js")
                .ok_or("未找到工具链，请重新安装完整的 Quiteer Loom。")?;
            let skill = match matched.0 {
                "antfu-vue" => Some("vue"),
                "web-design-guidelines" | "playwright-cli" | "chrome-devtools" => Some(matched.0),
                _ => None,
            };
            shadow_core::skills::install_external(&daemon, &runtime_node(&daemon)?, project_root,
                matched.1, skill, None, true)?;
        }
        println!("OK: installed skill {} ({})", matched.0, matched.1);
        return Ok(());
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
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned()); }
    print!("{}", String::from_utf8_lossy(&out.stdout));
    Ok(())
}

pub fn run_list_snapshots(project_root: &str) -> Result<(), String> {
    let out = Command::new("git")
        .args([
            "-C",
            project_root,
            "for-each-ref",
            "--sort=-version:refname",
            "--format=%(objectname:short)  %(refname:short)",
            "refs/quiteer-snapshots",
        ])
        .output()
        .map_err(|e| format!("读取快照失败: {}", e))?;
    if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned()); }
    let txt = String::from_utf8_lossy(&out.stdout);
    if txt.trim().is_empty() {
        println!("No safety snapshots found in refs/quiteer-snapshots/*");
    } else {
        print!("{}", txt);
        println!("选定的工作树：{}", shadow_core::workspace::resolve_canonical_path(Path::new(project_root)));
        println!("这些引用由所有工作树共享。请核对上方目标目录，在该目录查看 git show <ref>。");
        println!("含暂存和未暂存改动的 stash 快照，可在对应基线的干净工作树执行 git stash apply --index <ref> 恢复两层状态。仅记录 HEAD 的快照可用 git show 查看。");
        println!("未跟踪文件未备份；恢复不会移除后来新增的文件。");
    }
    Ok(())
}

/// Forward administrative commands to the same runtime used by the desktop application.
fn toolchain_command(command: &str) -> Result<Command, String> {
    let script = resolve_toolchain_script("dist/cli/daemon-cli.js")
        .ok_or_else(|| "未找到内置 shadow-daemon".to_string())?;
    let mut cmd = Command::new(runtime_node(&script)?);
    cmd.arg(script).arg(command);
    Ok(cmd)
}

pub fn run_feishu_tasks(args: &[String]) -> Result<u8, String> {
    let status = toolchain_command("feishu-tasks")?
        .args(args)
        .status()
        .map_err(|error| format!("启动飞书任务命令失败: {error}"))?;
    Ok(status.code().and_then(|code| u8::try_from(code).ok()).unwrap_or(1))
}

pub fn run_plugin(args: &[String]) -> Result<u8, String> {
    let status = toolchain_command("plugin")?.args(args).status()
        .map_err(|_| "无法启动插件运行时。".to_string())?;
    status.code().and_then(|code| u8::try_from(code).ok())
        .ok_or_else(|| "插件运行时进程异常退出。".to_string())
}

pub fn run_toolchain_command(command: &str, args: &[String]) -> Result<(), String> {
    let status = toolchain_command(command)?.args(args).status()
        .map_err(|e| format!("启动 {} 失败: {}", command, e))?;
    if status.success() { Ok(()) } else { Err(format!("{} 命令执行失败", command)) }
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
                .env_remove("CODEX_HOME").env_remove("CLAUDE_CONFIG_DIR").env("LOOM_SETUP_TEST_ROOT", &root.0).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            return;
        }

        let root = env::current_exe().unwrap().parent().unwrap().to_owned();
        assert_eq!(home_dir().canonicalize().unwrap(), root.canonicalize().unwrap());
        let script = root.join("resources/toolchain/dist/mcp/server.js");
        fs::create_dir_all(script.parent().unwrap()).unwrap();
        fs::write(&script, "// bundled fixture").unwrap();
        let cli = root.join("resources/toolchain/dist/cli/daemon-cli.js");
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../modules/toolchain/dist/cli/daemon-cli.js");
        fs::write(&cli, format!("import(require('node:url').pathToFileURL({}).href);",
            escape_json_string(&built.to_string_lossy()))).unwrap();
        let (cmd, args) = resolve_mcp_command().unwrap();
        assert_eq!(Path::new(&cmd).file_stem().unwrap(), "node");
        assert_eq!(args.len(), 1);
        assert_eq!(Path::new(&args[0]), script);

        let host = root.join("host");
        fs::create_dir(&host).unwrap();
        run_setup(host.to_str().unwrap(), &["codex".into()], true, None).unwrap();
        let config = fs::read_to_string(root.join(".codex/config.toml")).unwrap();
        assert!(config.contains("[mcp_servers.shadow-toolchain]"));
        assert_eq!(config.matches("[mcp_servers.").count(), 1);
        assert!(root.join(".codex/AGENTS.md").is_file());
        assert!(!root.join(".gemini").exists() && !root.join(".claude").exists());

        let alternate = root.join("active-codex");
        env::set_var("CODEX_HOME", &alternate);
        fs::create_dir_all(&alternate).unwrap();
        fs::write(alternate.join("config.toml"), "model = 'custom'\n[mcp_servers.mine]\ncommand = 'mine'\n").unwrap();
        fs::write(alternate.join("hooks.json"), r#"{"hooks":{"SessionStart":[{"hooks":[{"command":"custom"}]}]}}"#).unwrap();
        fs::write(alternate.join("AGENTS.md"), "my rules\n").unwrap();
        run_setup("./host", &["codex".into()], true, None).unwrap();
        let active_config = fs::read(alternate.join("config.toml")).unwrap();
        let merged = String::from_utf8(active_config.clone()).unwrap();
        assert!(merged.contains("model = 'custom'") && merged.contains("[mcp_servers.mine]"));
        let hooks = fs::read_to_string(alternate.join("hooks.json")).unwrap();
        assert!(hooks.contains("custom") && hooks.contains("shadow-check bootstrap"));
        run_setup("./host", &["codex".into()], true, None).unwrap();
        assert_eq!(hooks, fs::read_to_string(alternate.join("hooks.json")).unwrap());
        let rules = fs::read_to_string(alternate.join("AGENTS.md")).unwrap();
        assert!(rules.starts_with("my rules\n"));
        assert_eq!(rules.matches("<!-- quiteer-loom:begin -->").count(), 1);
        let denied = [alternate.join("AGENTS.md"), host.join("rules.md")];
        assert!(plan_rule_files(host.to_str().unwrap(), &denied).is_err());
        assert!(!host.join("rules.md").exists());
        let canonical = shadow_core::workspace::resolve_canonical_path(&host);
        assert!(String::from_utf8_lossy(&active_config).contains(&escape_json_string(&canonical)));
        assert!(alternate.join("hooks.json").is_file() && alternate.join("AGENTS.md").is_file());
        assert!(run_setup("./missing", &["codex".into()], true, None).is_err());
        assert_eq!(active_config, fs::read(alternate.join("config.toml")).unwrap());
        assert_eq!(config, fs::read_to_string(root.join(".codex/config.toml")).unwrap());
        let hooks = fs::read(alternate.join("hooks.json")).unwrap();
        fs::write(alternate.join("AGENTS.md"), "<!-- quiteer-loom:begin -->").unwrap();
        let other = root.join("other");
        fs::create_dir(&other).unwrap();
        assert!(run_setup(other.to_str().unwrap(), &["codex".into()], true, None).is_err());
        assert_eq!(fs::read(alternate.join("config.toml")).unwrap(), active_config);
        assert_eq!(fs::read(alternate.join("hooks.json")).unwrap(), hooks);
        let http = "[mcp_servers.shadow-toolchain]\nurl='https://example.invalid/loom'\n";
        fs::write(alternate.join("config.toml"), http).unwrap();
        assert!(run_setup(other.to_str().unwrap(), &["codex".into(), "--no-rules".into()], true, None).is_err());
        assert_eq!(fs::read_to_string(alternate.join("config.toml")).unwrap(), http);
        env::remove_var("CODEX_HOME");

        let settings = root.join(".claude/settings.json");
        fs::create_dir_all(settings.parent().unwrap()).unwrap();
        fs::write(&settings, b"{\"previous\":true}\n").unwrap();
        run_setup(host.to_str().unwrap(), &["claude".into(), "--no-rules".into()], false, None).unwrap();
        let first_setup = fs::read(&settings).unwrap();
        run_setup(host.to_str().unwrap(), &["claude".into(), "--no-rules".into()], false, None).unwrap();
        let backups: Vec<_> = fs::read_dir(settings.parent().unwrap()).unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.file_name().unwrap().to_string_lossy().strip_prefix("settings.json.bak.")
                .is_some_and(|ts| ts.parse::<u64>().is_ok()))
            .collect();
        assert_eq!(backups.len(), 1);
        let versions: Vec<_> = backups.iter().map(|p| fs::read(p).unwrap()).collect();
        assert!(versions.contains(&b"{\"previous\":true}\n".to_vec()));
        assert_eq!(fs::read(&settings).unwrap(), first_setup);
        let active: serde_json::Value = serde_json::from_slice(&first_setup).unwrap();
        assert_eq!(active["previous"], true);
        let profile: serde_json::Value = serde_json::from_slice(&fs::read(root.join(".claude.json")).unwrap()).unwrap();
        let configured_script = profile["mcpServers"]["shadow-toolchain"]["args"][0].as_str().unwrap();
        assert_eq!(Path::new(configured_script), script);
        assert!(!root.join(".claude/mcp.json").exists());
        assert!(fs::read_to_string(settings).unwrap().contains("PostToolUse"));
    }
}
