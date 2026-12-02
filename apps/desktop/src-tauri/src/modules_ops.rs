use shadow_core::json::escape_json_string;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

/// 1. 端口与僵尸进程雷达：扫描当前监听的开发端口
pub fn scan_listening_ports() -> Result<String, String> {
    let mut entries = Vec::new();

    #[cfg(not(windows))]
    {
        let output = Command::new("lsof")
            .args(["-nP", "-iTCP", "-sTCP:LISTEN"])
            .output()
            .map_err(|e| format!("执行 lsof 失败: {}", e))?;

        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 9 {
                continue;
            }
            let command = cols[0];
            let pid = cols[1];
            let addr = cols[cols.len() - 2];
            let port = addr.rsplit(':').next().unwrap_or("");
            if port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty() {
                entries.push(format!(
                    r#"{{"command":{},"pid":{},"port":{},"address":{}}}"#,
                    escape_json_string(command),
                    pid,
                    port,
                    escape_json_string(addr)
                ));
            }
        }
    }

    #[cfg(windows)]
    {
        use std::collections::{HashMap, HashSet};
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let mut pid_names: HashMap<u32, String> = HashMap::new();
        if let Ok(tl) = Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let tl_text = String::from_utf8_lossy(&tl.stdout);
            for line in tl_text.lines() {
                // CSV format: "image.exe","1234","Console","1","12,345 K"
                let parts: Vec<&str> = line.split("\",\"").collect();
                if parts.len() >= 2 {
                    let name = parts[0].trim_start_matches('"').trim();
                    let pid_str = parts[1].trim_matches('"').trim();
                    if let Ok(pid_num) = pid_str.parse::<u32>() {
                        if !name.is_empty() {
                            pid_names.insert(pid_num, name.to_string());
                        }
                    }
                }
            }
        }

        let output = Command::new("netstat")
            .args(["-ano", "-p", "TCP"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("执行 netstat 失败: {}", e))?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut seen: HashSet<(u32, u32)> = HashSet::new();
        let mut parsed_rows: Vec<(u32, u32, String, String)> = Vec::new();

        for line in text.lines() {
            if !line.contains("LISTENING") {
                continue;
            }
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 5 {
                continue;
            }
            let addr = cols[1];
            let pid_num = match cols[4].parse::<u32>() {
                Ok(n) => n,
                Err(_) => continue,
            };
            let port_num = match addr.rsplit(':').next().and_then(|p| p.parse::<u32>().ok()) {
                Some(n) => n,
                None => continue,
            };
            if !seen.insert((port_num, pid_num)) {
                continue;
            }
            let cmd_name = pid_names
                .get(&pid_num)
                .cloned()
                .unwrap_or_else(|| if pid_num == 4 { "System".to_string() } else { "unknown".to_string() });
            parsed_rows.push((port_num, pid_num, cmd_name, addr.to_string()));
        }

        parsed_rows.sort_by_key(|(port, pid, _, _)| (*port, *pid));
        for (port_num, pid_num, cmd_name, addr) in parsed_rows {
            entries.push(format!(
                r#"{{"command":{},"pid":{},"port":{},"address":{}}}"#,
                escape_json_string(&cmd_name),
                pid_num,
                port_num,
                escape_json_string(&addr)
            ));
        }
    }

    Ok(format!("[{}]", entries.join(",")))
}

pub fn kill_process_by_pid(pid: u32) -> Result<String, String> {
    #[cfg(not(windows))]
    let status = Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map_err(|e| format!("终止进程失败: {}", e))?;

    #[cfg(windows)]
    let status = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .status()
        .map_err(|e| format!("终止进程失败: {}", e))?;

    if status.success() {
        Ok(format!(r#"{{"killed":true,"pid":{}}}"#, pid))
    } else {
        Err(format!("未能终止 PID {}（可能权限不足或进程已退出）", pid))
    }
}

/// 2. 多端 AI 全局规则同步中心（严格零侵入，仅写入用户全局目录，绝不碰宿主仓库）
const GLOBAL_RULE_TARGETS: [&str; 3] = [
    "~/.codex/AGENTS.md",
    "~/.gemini/config/rules/quiteer-loom.md",
    "~/.claude/CLAUDE.md",
];

fn expand_home_path(raw: &str) -> std::path::PathBuf {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    if let Some(rest) = raw.strip_prefix("~/") {
        std::path::PathBuf::from(home).join(rest)
    } else {
        std::path::PathBuf::from(raw)
    }
}

pub fn read_project_rules(_project_root: &str) -> String {
    let mut items = Vec::new();
    let mut primary_content = String::new();

    for target in GLOBAL_RULE_TARGETS {
        let p = expand_home_path(target);
        let exists = p.exists();
        let len = if exists {
            let content = fs::read_to_string(&p).unwrap_or_default();
            if primary_content.is_empty() && !content.trim().is_empty() {
                primary_content = content.clone();
            }
            content.len()
        } else {
            0
        };
        items.push(format!(
            r#"{{"path":{},"exists":{},"bytes":{}}}"#,
            escape_json_string(target),
            exists,
            len
        ));
    }

    format!(
        r#"{{"content":{},"files":[{}]}}"#,
        escape_json_string(&primary_content),
        items.join(",")
    )
}

pub fn sync_project_rules(
    _project_root: &str,
    content: &str,
    targets: Vec<String>,
) -> Result<String, String> {
    let mut synced = Vec::new();
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    for target in targets {
        if !GLOBAL_RULE_TARGETS.contains(&target.as_str()) {
            return Err(format!("安全拦截：仅允许写入用户全局规则目录，禁止写入 {}", target));
        }
        let dest = expand_home_path(&target);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建全局规则目录失败: {}", e))?;
        }
        if dest.exists() {
            let bak = std::path::PathBuf::from(format!("{}.bak.{}", dest.to_string_lossy(), ts));
            let _ = fs::copy(&dest, &bak);
        }
        let begin_marker = "<!-- quiteer-loom:begin -->";
        let end_marker = "<!-- quiteer-loom:end -->";
        let block = format!("{}\n{}\n{}", begin_marker, content.trim(), end_marker);
        let merged = if dest.exists() {
            let existing = fs::read_to_string(&dest).unwrap_or_default();
            if let (Some(start), Some(end_rel)) = (existing.find(begin_marker), existing.find(end_marker)) {
                let end = end_rel + end_marker.len();
                if start <= end_rel {
                    format!("{}{}{}", &existing[..start], block, &existing[end..])
                } else {
                    format!("{}\n\n{}\n", existing.trim_end(), block)
                }
            } else if existing.trim().is_empty() {
                format!("{}\n", block)
            } else {
                format!("{}\n\n{}\n", existing.trim_end(), block)
            }
        } else {
            format!("{}\n", block)
        };
        fs::write(&dest, merged).map_err(|e| format!("写入 {} 失败: {}", target, e))?;
        synced.push(escape_json_string(&target));
    }
    Ok(format!(r#"{{"synced":[{}]}}"#, synced.join(",")))
}

/// 3. Git Worktree 与 AI 改前安全快照（使用独立 refs/quiteer-snapshots/*，零污染提交历史与 stash）
pub fn list_git_worktrees(project_root: &str) -> Result<String, String> {
    let out = Command::new("git")
        .args(["-C", project_root, "worktree", "list", "--porcelain"])
        .output()
        .map_err(|e| format!("读取 git worktree 失败: {}", e))?;

    if !out.status.success() {
        return Ok("[]".to_string());
    }

    let text = String::from_utf8_lossy(&out.stdout);
    let mut trees = Vec::new();
    let mut cur_path = String::new();
    let mut cur_branch = String::from("detached");

    for line in text.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            if !cur_path.is_empty() {
                trees.push(format!(
                    r#"{{"path":{},"branch":{}}}"#,
                    escape_json_string(&cur_path),
                    escape_json_string(&cur_branch)
                ));
            }
            cur_path = p.trim().to_string();
            cur_branch = "detached".to_string();
        } else if let Some(b) = line.strip_prefix("branch ") {
            cur_branch = b.trim().trim_start_matches("refs/heads/").to_string();
        }
    }
    if !cur_path.is_empty() {
        trees.push(format!(
            r#"{{"path":{},"branch":{}}}"#,
            escape_json_string(&cur_path),
            escape_json_string(&cur_branch)
        ));
    }

    Ok(format!("[{}]", trees.join(",")))
}

pub fn create_safety_snapshot(project_root: &str, label: &str) -> Result<String, String> {
    let stash = Command::new("git")
        .args(["-C", project_root, "stash", "create", label])
        .output()
        .map_err(|e| format!("创建快照失败: {}", e))?;

    let mut sha = String::from_utf8_lossy(&stash.stdout).trim().to_string();
    if sha.is_empty() {
        // 工作区干净时回退记录当前 HEAD
        let head = Command::new("git")
            .args(["-C", project_root, "rev-parse", "HEAD"])
            .output()
            .map_err(|e| format!("获取 HEAD 失败: {}", e))?;
        sha = String::from_utf8_lossy(&head.stdout).trim().to_string();
    }
    if sha.is_empty() {
        return Err("当前目录不是有效的 Git 仓库".to_string());
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let clean_label: String = label
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(28)
        .collect();
    let ref_name = format!("refs/quiteer-snapshots/{}-{}", ts, clean_label);

    let upd = Command::new("git")
        .args(["-C", project_root, "update-ref", &ref_name, &sha])
        .status()
        .map_err(|e| format!("写入快照引用失败: {}", e))?;

    if !upd.success() {
        return Err("写入 Git 快照引用失败".to_string());
    }

    Ok(format!(
        r#"{{"refName":{},"sha":{}}}"#,
        escape_json_string(&ref_name),
        escape_json_string(&sha)
    ))
}

pub fn list_safety_snapshots(project_root: &str) -> Result<String, String> {
    let out = Command::new("git")
        .args([
            "-C",
            project_root,
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname) %(objectname:short)",
            "refs/quiteer-snapshots",
        ])
        .output()
        .map_err(|e| format!("列出快照失败: {}", e))?;

    if !out.status.success() {
        return Ok("[]".to_string());
    }

    let mut items = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut parts = line.split_whitespace();
        if let (Some(ref_name), Some(short_sha)) = (parts.next(), parts.next()) {
            let display = ref_name.trim_start_matches("refs/quiteer-snapshots/");
            items.push(format!(
                r#"{{"refName":{},"label":{},"sha":{}}}"#,
                escape_json_string(ref_name),
                escape_json_string(display),
                escape_json_string(short_sha)
            ));
        }
    }
    Ok(format!("[{}]", items.join(",")))
}


/// 4. 精选官方白名单 Skills 安装与探测（严格白名单校验，防止任意命令执行）
const NODE_SKILLS_SOURCE: &str = "jasnell/node-skills";
const ALLOWED_SKILL_SOURCES: [&str; 8] = [
    "builtin:quiteer-shadow",
    "vuejs-ai/skills",
    "antfu/skills",
    NODE_SKILLS_SOURCE,
    "GoogleChrome/modern-web-guidance",
    "ChromeDevTools/chrome-devtools-mcp",
    "microsoft/playwright-cli",
    "vercel-labs/agent-skills",
];

const BUILTIN_QUITEER_SKILL_MD: &str = include_str!("../../../../skills/quiteer-shadow/SKILL.md");

fn skill_workspace(project_root: &str) -> PathBuf {
    let ep = shadow_core::workspace::resolve_workspace_endpoint(project_root, None);
    shadow_core::workspace::resolve_cache_base_dir(None).join(ep.project_hash).join("skills")
}

pub fn install_curated_skill(
    project_root: &str,
    source: &str,
    skill_flag: Option<String>,
    global_scope: bool,
) -> Result<String, String> {
    if !ALLOWED_SKILL_SOURCES.contains(&source) {
        return Err(format!("安全拦截：{} 不在 Quiteer Loom 官方白名单中", source));
    }

    if source == "builtin:quiteer-shadow" {
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_else(|_| ".".to_string());
        let targets = vec![
            Path::new(&home).join(".gemini/config/skills/quiteer-shadow/SKILL.md"),
            Path::new(&home).join(".claude/skills/quiteer-shadow/SKILL.md"),
            Path::new(&home).join(".codex/skills/quiteer-shadow/SKILL.md"),
        ];

        let mut written = Vec::new();
        for dest in targets {
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建 Skill 目录失败: {}", e))?;
            }
            fs::write(&dest, BUILTIN_QUITEER_SKILL_MD)
                .map_err(|e| format!("写入 SKILL.md 失败: {}", e))?;
            written.push(escape_json_string(&dest.to_string_lossy()));
        }
        return Ok(format!(r#"{{"installed":true,"paths":[{}]}}"#, written.join(",")));
    }

    let npx = if cfg!(windows) { "npx.cmd" } else { "npx" };
    let node_skill = source == NODE_SKILLS_SOURCE;
    if node_skill {
        match skill_flag.as_deref() {
            Some("node-experimental-check" | "node-test-runner") => {}
            _ => return Err("请选择一个已收录的 Node.js Skill".to_string()),
        }
        if !global_scope && !Path::new(project_root).is_dir() {
            return Err("请先选择有效的项目目录".to_string());
        }
    }

    let mut args = Vec::new();
    if node_skill {
        args.push("--yes".to_string());
    }
    args.extend(["skills".to_string(), "add".to_string(), source.to_string()]);
    if let Some(flag) = skill_flag {
        if !flag.is_empty() {
            args.push("--skill".to_string());
            args.push(flag);
        }
    }
    if node_skill {
        args.extend(["--agent".to_string(), "claude-code".to_string()]);
    }
    if !node_skill || global_scope {
        args.push("-g".to_string());
    }
    args.push("-y".to_string());

    let mut command = Command::new(npx);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.args(&args);
    let work = skill_workspace(project_root);
    let parent = work.ancestors().find(|p| p.exists())
        .ok_or_else(|| "无效的影子缓存路径".to_string())?;
    let resolved = parent.canonicalize().map_err(|e| e.to_string())?
        .join(work.strip_prefix(parent).map_err(|e| e.to_string())?);
    if !project_root.trim().is_empty() && Path::new(project_root).canonicalize()
        .is_ok_and(|host| resolved.starts_with(host)) {
        return Err("影子缓存必须位于宿主项目之外".into());
    }
    fs::create_dir_all(&resolved).map_err(|e| e.to_string())?;
    command.current_dir(resolved);
    let out = command.output()
        .map_err(|e| format!("调用 npx skills add 失败: {}", e))?;

    if out.status.success() {
        Ok(format!(
            r#"{{"installed":true,"source":{}}}"#,
            escape_json_string(source)
        ))
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr);
        Err(format!("安装 Skill 失败: {}", stderr.trim()))
    }
}

fn estimate_skill_tokens(skill_md: &str) -> (usize, usize) {
    let total_chars = skill_md.chars().count();
    let trigger_tokens = (total_chars / 4).max(1);
    let always_on_chars = if let Some(rest) = skill_md.strip_prefix("---") {
        rest.find("
---").map(|idx| idx + 3).unwrap_or(160)
    } else {
        total_chars.min(180)
    };
    let always_on_tokens = (always_on_chars / 4).max(1);
    (always_on_tokens, trigger_tokens)
}

pub fn list_installed_skills(project_root: &str) -> String {
    let mut seen = Vec::new();
    let mut json_items = Vec::new();
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());

    let shadow = skill_workspace(project_root);
    let dirs = [
        shadow.join(".agents/skills"),
        shadow.join(".claude/skills"),
        Path::new(project_root).join(".agents/skills"),
        Path::new(project_root).join(".claude/skills"),
        Path::new(&home).join(".gemini/config/skills"),
        Path::new(&home).join(".claude/skills"),
    ];

    for dir in dirs {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let skill_file = entry.path().join("SKILL.md");
                if entry.path().is_dir() && skill_file.exists() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !seen.contains(&name) {
                        seen.push(name.clone());
                        let content = fs::read_to_string(&skill_file).unwrap_or_default();
                        let (always_on, trigger) = estimate_skill_tokens(&content);
                        json_items.push(format!(
                            r#"{{"name":{},"alwaysOnTokens":{},"triggerTokens":{}}}"#,
                            escape_json_string(&name),
                            always_on,
                            trigger
                        ));
                    }
                }
            }
        }
    }

    format!("[{}]", json_items.join(","))
}

pub fn uninstall_installed_skill(project_root: &str, skill_name: &str) -> Result<String, String> {
    let trimmed = skill_name.trim();
    if trimmed.is_empty() || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("无效的 Skill 名称".to_string());
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());

    let shadow = skill_workspace(project_root);
    let mut dirs = vec![
        shadow.join(".agents/skills"),
        shadow.join(".claude/skills"),
        Path::new(&home).join(".agents/skills"),
        Path::new(&home).join(".codex/skills"),
        Path::new(&home).join(".gemini/config/skills"),
        Path::new(&home).join(".claude/skills"),
    ];
    if !project_root.trim().is_empty() {
        dirs.push(Path::new(project_root).join(".agents/skills"));
        dirs.push(Path::new(project_root).join(".claude/skills"));
    }

    let mut removed = 0usize;
    for dir in dirs {
        let target = dir.join(trimmed);
        if target.is_dir() {
            fs::remove_dir_all(&target).map_err(|e| format!("卸载 {} 失败: {}", target.display(), e))?;
            removed += 1;
        }
    }
    Ok(format!(r#"{{"removed":{}}}"#, removed))
}


/// 5. 发现用户全局外部插件（~/.config/quiteer-loom/plugins/*/plugin.json），零预置第三方业务厂商
pub fn discover_external_plugins() -> String {
    let mut dirs = Vec::new();
    if let Some(cli) = crate::daemon_manager::find_daemon_cli_script() {
        if let Some(root) = cli.ancestors().nth(4) { dirs.push(root.join("plugins")); }
    }
    dirs.push(expand_home_path("~/.config/quiteer-loom/plugins"));
    let mut seen = std::collections::HashSet::new();
    let mut manifests = Vec::new();
    for dir in dirs {
        let Ok(entries) = fs::read_dir(dir) else { continue };
        for entry in entries.flatten() {
            let Ok(raw) = fs::read_to_string(entry.path().join("plugin.json")) else { continue };
            let Ok(manifest) = shadow_core::json::parse_json(&raw) else { continue };
            if let Some(id) = manifest.get("id").and_then(|v| v.as_str()) {
                if seen.insert(id.to_owned()) { manifests.push(raw); }
            }
        }
    }
    format!("[{}]", manifests.join(","))
}
