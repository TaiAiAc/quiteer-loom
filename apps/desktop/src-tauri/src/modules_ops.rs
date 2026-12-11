use shadow_core::json::escape_json_string;
use shadow_core::skills::{install_external, skill_workspace};
use std::fs;
use std::path::Path;
use std::process::Command;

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
    for target in targets {
        if !GLOBAL_RULE_TARGETS.contains(&target.as_str()) {
            return Err(format!("安全拦截：仅允许写入用户全局规则目录，禁止写入 {}", target));
        }
        let dest = expand_home_path(&target);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建全局规则目录失败: {}", e))?;
        }
        shadow_core::backup::backup_existing(&dest).map_err(|e| format!("创建备份失败: {e}"))?;
        let begin_marker = "<!-- quiteer-loom:begin -->";
        let end_marker = "<!-- quiteer-loom:end -->";
        let block = format!("{}\n{}\n{}", begin_marker, content.trim(), end_marker);
        let merged = if dest.exists() {
            let existing = fs::read_to_string(&dest).map_err(|e| format!("读取 {target} 失败: {e}"))?;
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
        return Err(format!("读取 git worktree 失败: {}", String::from_utf8_lossy(&out.stderr).trim()));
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
        let written: Vec<_> = shadow_core::skills::install_builtin()?.iter()
            .map(|dest| escape_json_string(&dest.to_string_lossy())).collect();
        return Ok(format!(r#"{{"installed":true,"paths":[{}]}}"#, written.join(",")));
    }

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

    let daemon = crate::daemon_manager::find_daemon_cli_script()
        .ok_or("未找到工具链，请重新安装完整的 Quiteer Loom。")?;
    let node = shadow_core::bundled_node(&daemon)
        .or_else(|| crate::setup_tools::resolve_executable("node"))
        .ok_or("未找到 Node 运行时，请重新安装完整的 Quiteer Loom。")?;
    install_external(&daemon, &node, project_root, source,
        skill_flag.as_deref().filter(|s| !s.is_empty()), node_skill.then_some("claude-code"),
        !node_skill || global_scope)?;
    Ok(format!(r#"{{"installed":true,"source":{}}}"#, escape_json_string(source)))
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
        Path::new(&home).join(".agents/skills"),
        Path::new(&home).join(".codex/skills"),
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
