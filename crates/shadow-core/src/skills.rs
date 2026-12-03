use crate::workspace::{resolve_cache_base_dir, resolve_workspace_endpoint};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub fn skill_workspace(project: &str) -> PathBuf {
    let endpoint = resolve_workspace_endpoint(project, None);
    resolve_cache_base_dir(None)
        .join(endpoint.project_hash)
        .join("skills")
}

/// Use the shipped JS entry directly, including on Windows where npx is a batch file.
pub fn install_external(
    daemon: &Path,
    node: &Path,
    project: &str,
    source: &str,
    skill: Option<&str>,
    agent: Option<&str>,
    global: bool,
) -> Result<(), String> {
    let root = daemon.ancestors().nth(3).ok_or("无效的工具链目录")?;
    let entry = Path::new("node_modules/skills/bin/cli.mjs");
    let mut installer = root.join(entry);
    if !installer.is_file() && root.ends_with("modules/toolchain") {
        // npm workspaces hoist dependencies in a source checkout.
        installer = root.join("../..").join(entry);
    }
    if !installer.is_file() {
        return Err("安装包缺少 Skills 安装器，请重新安装完整的 Quiteer Loom。".into());
    }
    let work = skill_workspace(project);
    let parent = work
        .ancestors()
        .find(|p| p.exists())
        .ok_or("无效的影子缓存路径")?;
    let work = parent
        .canonicalize()
        .map_err(|e| e.to_string())?
        .join(work.strip_prefix(parent).map_err(|e| e.to_string())?);
    if !project.trim().is_empty()
        && Path::new(project)
            .canonicalize()
            .is_ok_and(|host| work.starts_with(host))
    {
        return Err("影子缓存必须位于宿主项目之外".into());
    }
    fs::create_dir_all(&work).map_err(|e| format!("无法创建 Skills 影子目录：{e}"))?;

    let mut command = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.arg(installer).args(["add", source]);
    if let Some(name) = skill {
        command.args(["--skill", name]);
    }
    if let Some(name) = agent {
        command.args(["--agent", name]);
    }
    if global {
        command.arg("-g");
    }
    let out = command
        .arg("-y")
        .current_dir(work)
        .env("NO_COLOR", "1")
        .env("DISABLE_TELEMETRY", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("无法启动 Skills 安装器（{}）：{e}", node.display()))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    // The installer also lists project-only agents in global mode. It reports
    // their unsupported scope alongside successful installs to supported agents.
    let installed_any = stdout.lines().any(|line| {
        line.split_once("Installed ").is_some_and(|(_, rest)| {
            rest.split_whitespace()
                .next()
                .and_then(|n| n.parse::<usize>().ok())
                .is_some_and(|n| n > 0)
        })
    });
    let mut failures = stdout
        .lines()
        .filter(|line| line.contains('✗') && line.contains('→'));
    let write_failure = failures.any(|line| {
        !(global && installed_any && line.contains("does not support global skill installation"))
    });
    if !out.status.success() || write_failure {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stdout.contains("spawn git ENOENT") || stderr.contains("spawn git ENOENT") {
            return Err("下载此 Skill 需要 Git，请安装 Git 后重新打开 Quiteer Loom。".into());
        }
        let log = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
        let details = log
            .lines()
            .skip_while(|line| {
                ![
                    "Failed to clone",
                    "No matching skills",
                    "No valid skills",
                    "Failed to install",
                ]
                .iter()
                .any(|reason| line.contains(reason))
            })
            .take(6)
            .collect::<Vec<_>>()
            .join("\n");
        let details = if details.is_empty() { log } else { &details };
        return Err(format!("安装 {source} 失败\n{details}"));
    }
    Ok(())
}

pub fn install_builtin() -> Result<Vec<PathBuf>, String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map_err(|_| "无法定位用户 Skills 目录")?;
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
        fs::write(
            &dest,
            include_str!("../../../skills/quiteer-shadow/SKILL.md"),
        )
        .map_err(|e| format!("写入 SKILL.md 失败: {}", e))?;
        written.push(dest);
    }
    Ok(written)
}
