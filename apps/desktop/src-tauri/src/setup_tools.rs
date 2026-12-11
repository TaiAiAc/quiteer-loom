#[path = "../../../../crates/shared/harness_json.rs"]
mod harness_json;
use shadow_core::json::escape_json_string;
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn home_dir() -> PathBuf {
    env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn expand_target_path(raw: &str, project_root: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        p
    } else {
        Path::new(project_root).join(p)
    }
}

/// 兼容 macOS Finder / GUI 启动 PATH 缺失的场景，探测可执行文件是否可用
pub(crate) fn resolve_executable(cmd: &str) -> Option<PathBuf> {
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
        if let Ok(local) = env::var("LOCALAPPDATA") {
            candidates.push(PathBuf::from(&local).join("Volta").join("bin").join(format!("{}.exe", cmd)));
        }
        candidates.push(home.join(".cargo").join("bin").join(format!("{}.exe", cmd)));
        candidates.push(PathBuf::from(r"C:\Program Files\nodejs").join(format!("{}.exe", cmd)));
        candidates.push(PathBuf::from(r"C:\Program Files\nodejs").join(format!("{}.cmd", cmd)));
    }

    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(cmd));
        candidates.push(PathBuf::from("/usr/local/bin").join(cmd));
        candidates.push(home.join(".volta").join("bin").join(cmd));
        candidates.push(home.join(".local").join("bin").join(cmd));
        candidates.push(home.join(".cargo").join("bin").join(cmd));

        // 兼容 nvm 安装的 node/npx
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

    for candidate in candidates {
        if candidate.exists() && runnable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// 探测随包内置或开发态的 daemon-cli.js 是否存在（与 Start Daemon 共用同一查找逻辑）
fn toolchain_node() -> Option<PathBuf> {
    crate::daemon_manager::find_daemon_cli_script()
        .and_then(|script| shadow_core::bundled_node(&script))
        .or_else(|| resolve_executable("node"))
}

/// 自动探测本机已安装的 AI Coding 工具
pub fn detect_installed_agents() -> String {
    let home = home_dir();
    let claude = env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)
        .unwrap_or_else(|| home.join(".claude")).exists() || home.join(".claude.json").exists();
    let antigravity = home.join(".gemini").exists();
    let codex = home.join(".codex").exists();
    let cursor = home.join(".cursor").exists();
    let deepseek = env::var_os("DSH_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".dsh")).is_dir();

    format!(
        r#"{{"claude-code":{},"antigravity":{},"codex":{},"cursor":{},"deepseek":{}}}"#,
        claude, antigravity, codex, cursor, deepseek
    )
}

/// 安全写入 AI 工具配置文件：若目标文件已存在，先自动生成 `.bak.<timestamp>` 备份
pub fn write_agent_config_with_backup(
    target_path: &str,
    content: &str,
    project_root: &str,
) -> Result<String, String> {
    let canonical_root = shadow_core::workspace::resolve_canonical_path(Path::new(project_root));
    if !shadow_core::workspace::plugin_is_enabled(&home_dir(), &canonical_root, "ai-harness") {
        return Err("此工作区已停用 AI 接入插件。".into());
    }
    let claude_user = target_path == "~/.claude.json";
    let claude_hooks = target_path == "~/.claude/settings.json";
    let custom = env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from);
    let full_path = if claude_user {
        custom.unwrap_or_else(home_dir).join(".claude.json")
    } else if claude_hooks {
        custom.unwrap_or_else(|| home_dir().join(".claude")).join("settings.json")
    } else { expand_target_path(target_path, project_root) };
    let claude = claude_user || claude_hooks;
    if claude {
        let abs = std::path::absolute(&full_path).map_err(|e| e.to_string())?;
        let dest = shadow_core::workspace::physical_destination(&abs).map_err(|e| e.to_string())?;
        let host = fs::canonicalize(project_root).map_err(|e| e.to_string())?;
        if dest.starts_with(host) || full_path.is_symlink() { return Err("Claude 配置目标必须位于宿主项目外且不是符号链接。".into()); }
    }
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }

    let before = if claude {
        match fs::read_to_string(&full_path) {
            Ok(text) => Some(text),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        }
    } else { None };
    let merged;
    let content = if claude {
        let original = before.as_deref().unwrap_or("");
        merged = if claude_hooks { harness_json::merge_hooks(original, content)? }
            else { harness_json::claude_profile(original, content)? };
        &merged
    } else { content };
    let backup_path = shadow_core::backup::backup_existing(&full_path)
        .map_err(|e| format!("创建备份失败: {e}"))?
        .map(|bak| bak.to_string_lossy().into_owned());

    if claude {
        let mut pending = tempfile::NamedTempFile::new_in(full_path.parent().ok_or("Claude 配置目录无效")?)
            .map_err(|e| e.to_string())?;
        pending.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
        if before.is_none() {
            pending.persist_noclobber(&full_path).map_err(|e| e.to_string())?;
        } else {
            if fs::read_to_string(&full_path).map_err(|e| e.to_string())?.as_str() != before.as_deref().unwrap_or("") {
                return Err("Claude 配置刚被更新，请重试。".into());
            }
            pending.persist(&full_path).map_err(|e| e.to_string())?;
        }
    } else {
        fs::write(&full_path, content).map_err(|e| format!("写入配置文件失败: {}", e))?;
    }

    let backup_json = match backup_path {
        Some(p) => escape_json_string(&p),
        None => "null".to_string(),
    };
    Ok(format!(
        r#"{{"writtenPath":{},"backupPath":{}}}"#,
        escape_json_string(&full_path.to_string_lossy()),
        backup_json
    ))
}

/// 宿主项目环境体检（Preflight）：检测框架栈、ESLint 版本与 TS 7.1 / vue-tsc 就绪情况
pub fn run_project_preflight(project_root: &str) -> String {
    let root = Path::new(project_root);
    let exists = !project_root.trim().is_empty() && root.exists();
    let pkg_raw = fs::read_to_string(root.join("package.json")).unwrap_or_default();

    let has_vue = pkg_raw.contains("\"vue\"");
    let has_electron = pkg_raw.contains("\"electron\"") || pkg_raw.contains("electron-vite");
    let has_tauri = root.join("src-tauri").exists() || pkg_raw.contains("@tauri-apps");

    let eslint_mode = if ["eslint.config.mjs", "eslint.config.js", "eslint.config.ts", "eslint.config.cjs"]
        .iter()
        .any(|f| root.join(f).exists())
    {
        "eslint-v9-flat"
    } else if [".eslintrc.json", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.yml"]
        .iter()
        .any(|f| root.join(f).exists())
    {
        "eslint-v8-legacy"
    } else if root.join(".oxlintrc.json").exists() {
        "oxlint-native"
    } else {
        "none"
    };

    let bin_dir = root.join("node_modules").join(".bin");
    let has_oxlint = bin_dir.join("oxlint").exists() || bin_dir.join("oxlint.cmd").exists();
    let has_ts7 = bin_dir.join("tsgo").exists()
        || bin_dir.join("tsgo.cmd").exists()
        || pkg_raw.contains("@vue/content-mapper");
    let has_vue_tsc = bin_dir.join("vue-tsc").exists() || bin_dir.join("vue-tsc.cmd").exists();
    let has_tsconfig = ["tsconfig.json", "tsconfig.app.json", "tsconfig.web.json"].iter().any(|name| root.join(name).is_file());

    let recommended_typecheck = if !has_tsconfig {
        "未配置（未检测到 tsconfig）"
    } else if has_ts7 {
        "ts7 + @vue/content-mapper"
    } else if has_vue_tsc {
        "vue-tsc --watch (自动降级)"
    } else {
        "tsc --watch (基础模式)"
    };

    format!(
        r#"{{"exists":{},"hasVue":{},"hasElectron":{},"hasTauri":{},"hasTsconfig":{},"eslintMode":{},"hasLocalOxlint":{},"hasTs7Mapper":{},"hasVueTsc":{},"recommendedTypecheck":{}}}"#,
        exists,
        has_vue,
        has_electron,
        has_tauri,
        has_tsconfig,
        escape_json_string(eslint_mode),
        has_oxlint,
        has_ts7,
        has_vue_tsc,
        escape_json_string(recommended_typecheck)
    )
}

/// 探测本机外部生态运行前提（npx / uvx）与内置 sidecar 状态
pub fn detect_runtime_prereqs() -> String {
    let node_path = toolchain_node();
    let has_node = node_path.is_some();
    let has_npx = resolve_executable("npx").is_some();
    let has_uvx = resolve_executable("uvx").is_some();
    let external = run_toolchain_args("external-mcp", &[], None, None)
        .ok().filter(|json| matches!(shadow_core::json::parse_json(json), Ok(shadow_core::json::JsonValue::Object(_))))
        .unwrap_or_else(|| "{}".to_string());
    let has_bundled_sidecar = env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join("shadow-check").exists() || d.join("shadow-check.exe").exists()))
        .unwrap_or(false);
    let mcp_server_path = crate::daemon_manager::find_daemon_cli_script().and_then(|cli_path| {
        let candidate = cli_path
            .parent()
            .and_then(|p| p.parent())
            .map(|dist| dist.join("mcp").join("server.js"));
        candidate.filter(|p| p.is_file()).map(|p| p.to_string_lossy().to_string())
    });
    let mcp_cmd_json = node_path
        .map(|p| escape_json_string(&p.to_string_lossy()))
        .unwrap_or_else(|| "null".to_string());
    let mcp_srv_json = mcp_server_path
        .map(|p| escape_json_string(&p))
        .unwrap_or_else(|| "null".to_string());
    format!(
        r#"{{"node":{},"npx":{},"uvx":{},"bundledSidecar":{},"mcpCommand":{},"mcpServerPath":{},"externalMcp":{}}}"#,
        has_node, has_npx, has_uvx, has_bundled_sidecar, mcp_cmd_json, mcp_srv_json, external
    )
}

pub fn configure_harness(action: &str, project: &str, disabled: &str) -> Result<String, String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let binary = exe.with_file_name(if cfg!(windows) { "shadow-check.exe" } else { "shadow-check" });
    let binary = binary.to_string_lossy();
    run_toolchain_args("harness", &[action, "--project", project, "--sidecar", &binary, &format!("--disable={}", disabled)], None, None)
}

/// 每次启动桌面端自动执行的轻量自检（全部 4 项均通过才返回 ok: true，杜绝 3/4 误报通过）
pub fn run_startup_self_check() -> String {
    let exe_dir = env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let sidecar_ok = exe_dir
        .as_ref()
        .map(|d| d.join("shadow-check").exists() || d.join("shadow-check.exe").exists())
        .unwrap_or(false)
        || resolve_executable("shadow-check").is_some();
    let node_ok = toolchain_node().is_some();
    let bundled_tc_ok = crate::daemon_manager::find_daemon_cli_script().is_some() && node_ok;
    let cache_dir = home_dir().join(".cache").join("shadow-toolchain");
    let cache_ok = fs::create_dir_all(&cache_dir).is_ok();
    let npx_ok = resolve_executable("npx").is_some();
    let uvx_ok = resolve_executable("uvx").is_some();
    let all_core_ok = sidecar_ok && bundled_tc_ok && cache_ok && npx_ok;

    let tc_detail = if bundled_tc_ok {
        "内置 daemon-cli 与 Oxlint 已就绪"
    } else if !node_ok {
        "未检测到 Node.js，内置守护进程无法启动"
    } else {
        "未找到内置 daemon-cli.js（请执行 npm run build:ts && node scripts/prepare-sidecars.mjs）"
    };

    format!(
        r#"{{"ok":{},"items":[{{"id":"cli","label":"Rust shadow-check","ok":{},"detail":{}}},{{"id":"toolchain","label":"内置守护进程与 Oxlint","ok":{},"detail":{}}},{{"id":"cache","label":"影子缓存可写性","ok":{},"detail":{}}},{{"id":"runners","label":"外部运行器 (npx/uvx)","ok":{},"detail":{}}}]}}"#,
        all_core_ok,
        sidecar_ok,
        escape_json_string(if sidecar_ok { "Sidecar / CLI 就绪" } else { "未检测到 shadow-check，请先构建" }),
        bundled_tc_ok,
        escape_json_string(tc_detail),
        cache_ok,
        escape_json_string(&cache_dir.to_string_lossy()),
        npx_ok,
        escape_json_string(&format!("npx={}, uvx={}", if npx_ok { "就绪" } else { "缺失" }, if uvx_ok { "就绪" } else { "未装" }))
    )
}

fn workspaces_registry_path() -> PathBuf {
    home_dir().join(".config").join("quiteer-loom").join("workspaces.json")
}

/// 调起系统原生文件夹选择器，读取用户选中的工作区目录（不侵入宿主仓库）
pub fn pick_workspace_directory(initial_dir: Option<&str>) -> Result<String, String> {
    let _ = initial_dir;
    #[cfg(target_os = "macos")]
    let output = Command::new("osascript")
        .args([
            "-e",
            "POSIX path of (choose folder with prompt \"选择 Quiteer Loom 托管工作区目录\")",
        ])
        .output()
        .map_err(|e| format!("无法打开 macOS 目录选择器: {}", e))?;

    #[cfg(target_os = "windows")]
    let output = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '选择 Quiteer Loom 托管工作区目录'; if ($f.ShowDialog() -eq 'OK') { Write-Output $f.SelectedPath }",
        ])
        .output()
        .map_err(|e| format!("无法打开 Windows 目录选择器: {}", e))?;

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let output = Command::new("zenity")
        .args(["--file-selection", "--directory", "--title=选择工作区目录"])
        .arg(format!("--filename={}/", initial_dir.map(PathBuf::from)
            .filter(|p| p.is_dir()).unwrap_or_else(home_dir).display()))
        .output()
        .map_err(|e| format!("无法打开目录选择器: {}", e))?;

    let raw = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        if output.status.code() == Some(1) && (detail.trim().is_empty() || detail.contains("(-128)")) {
            return Ok(r#"{"cancelled":true}"#.to_string());
        }
        return Err(format!("目录选择器失败（{}）：{}", output.status, detail.trim()));
    }
    let chosen = raw.trim_end_matches(['\r', '\n']);
    if chosen.is_empty() {
        return Ok(r#"{"cancelled":true}"#.to_string());
    }
    validate_workspace_directory(chosen)
}

pub fn validate_workspace_directory(raw: &str) -> Result<String, String> {
    let dir = Path::new(raw);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(format!("请选择存在的目录或输入完整绝对路径：{}", raw));
    }
    // Components remove trailing separators while preserving Unix, drive and UNC roots.
    let path: PathBuf = dir.components().collect();
    let cleaned = path.to_string_lossy();
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or(&cleaned);
    Ok(format!(
        r#"{{"cancelled":false,"path":{},"name":{}}}"#,
        escape_json_string(&cleaned),
        escape_json_string(&name)
    ))
}

pub fn read_workspaces_registry() -> Result<String, String> {
    if !workspaces_registry_path().exists() {
        let legacy = crate::db::load_workspaces_json()?;
        if legacy.trim() != "[]" { write_workspaces_registry(&legacy, Some("[]"))?; }
    }
    history_request(r#"{"action":"registry-read"}"#)
}

pub fn write_workspaces_registry(json_str: &str, before: Option<&str>) -> Result<String, String> {
    let before = before.filter(|value| !value.is_empty() && *value != "null")
        .ok_or("请先读取工作区，再保存修改。")?;
    history_request(&format!(r#"{{"action":"registry-write","after":{},"before":{}}}"#, json_str, before))
}

pub fn configure_deepseek(project: &str, disabled: &str, external_mcp: Option<&str>) -> Result<String, String> {
    validate_workspace_directory(project)?;
    let mut args = vec!["deepseek", "--project", project, "--json"];
    let flag = format!("--disable={}", disabled);
    if !disabled.is_empty() { args.push(&flag); }
    let external_mcp_flag = external_mcp.filter(|value| !value.is_empty()).map(|value| format!("--external-mcp={value}"));
    if let Some(flag) = &external_mcp_flag { args.push(flag); }
    run_toolchain_args("setup", &args, None, None)
}

pub fn history_request(request: &str) -> Result<String, String> {
    run_toolchain_args("history", &["--input", "-"], Some(request), None)
}

fn run_feishu_args(
    args: &[&str],
    input: Option<&str>,
    progress: Option<tauri::ipc::Channel<String>>,
) -> Result<String, String> {
    run_toolchain_args("feishu", args, input, progress)
}

fn run_toolchain_args(
    command: &str, args: &[&str], input: Option<&str>, progress: Option<tauri::ipc::Channel<String>>,
) -> Result<String, String> {
    let script = crate::daemon_manager::find_daemon_cli_script()
        .ok_or_else(|| "未找到内置工作台运行时".to_string())?;
    let node = shadow_core::bundled_node(&script).or_else(|| resolve_executable("node"))
        .unwrap_or_else(|| PathBuf::from("node"));
    let mut cmd = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.arg(script).arg(command).args(args).env("QUITEER_HISTORY_CALLER", "desktop")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("启动工作台命令失败: {}", e))?;
    if let (Some(data), Some(mut pipe)) = (input, child.stdin.take()) {
        pipe.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    }
    let reader = progress.map(|channel| {
        let stdout = child.stdout.take().expect("piped stdout");
        std::thread::spawn(move || -> Result<String, String> {
            let mut result = String::new();
            for line in BufReader::new(stdout).lines() {
                let line = line.map_err(|e| e.to_string())?;
                if shadow_core::json::parse_json(&line).ok().is_some_and(|v| v.get("stage").is_some()) {
                    let _ = channel.send(line);
                } else {
                    result = line;
                }
            }
            Ok(result)
        })
    });
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(if message.is_empty() { "操作未完成，请重试。".to_owned() } else { message });
    }
    if let Some(reader) = reader {
        return reader.join().map_err(|_| "无法读取飞书授权结果".to_string())?;
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

pub fn feishu_table(action: String, url: String, payload: String, confirmed: bool, project: Option<String>) -> Result<String, String> {
    if !matches!(action.as_str(), "list" | "create" | "update" | "delete") {
        return Err("未知的飞书表格操作".to_string());
    }
    let mut args = vec![action.as_str(), "--url", &url, "--input", "-"];
    if let Some(root) = project.as_deref() { args.extend(["--project", root]); }
    if confirmed { args.push("--yes"); }
    run_feishu_args(&args, Some(&payload), None)
}

pub fn feishu_tasks_read(
    action: &str, task_guid: Option<&str>, tasklist: Option<&str>, status: Option<&str>, allow_complete: Option<bool>,
) -> Result<String, String> {
    let args = match action {
        "list" => {
            let mut args = vec!["desktop-list"];
            if let Some(tasklist) = tasklist { args.extend(["--tasklist", tasklist]); }
            if let Some(status) = status { args.extend(["--status", status]); }
            args
        }
        "show" => vec!["desktop-show", task_guid.ok_or("请提供 task_guid。")?],
        "settings" => match allow_complete {
            Some(value) => vec!["settings", "--allow-complete", if value { "true" } else { "false" }],
            None => vec!["settings"],
        },
        _ => return Err("未知的飞书任务操作。".into()),
    };
    run_toolchain_args("feishu-tasks", &args, None, None)
}

pub fn feishu_tasks_comment(task_guid: &str, comment: &str) -> Result<String, String> {
    let payload = serde_json::json!({ "task_guid": task_guid, "comment": comment }).to_string();
    run_toolchain_args("feishu-tasks", &["desktop-comment"], Some(&payload), None)
}

pub fn get_feishu_session_status() -> Result<String, String> {
    run_feishu_args(&["status"], None, None)
}

pub fn manage_feishu_cli(action: &str, confirmed: bool, expected: Option<&str>) -> Result<String, String> {
    match action {
        "install" => run_feishu_args(&["install"], None, None),
        "uninstall" if confirmed => {
            let target = expected.filter(|path| !path.is_empty()).ok_or("请刷新飞书 CLI 状态后再卸载。")?;
            run_feishu_args(&["uninstall", "--yes", "--expected-cli", target], None, None)
        }
        "uninstall" => Err("请先确认卸载飞书 CLI。".into()),
        _ => Err("未知的飞书 CLI 操作。".into()),
    }
}

pub fn start_feishu_qr_login(
    mode: Option<String>,
    app_id: Option<String>,
    app_secret: Option<String>,
    progress: Option<tauri::ipc::Channel<String>>,
) -> Result<String, String> {
    let m = mode.unwrap_or_else(|| "oauth".to_string());
    let id = app_id.unwrap_or_default();
    let sec = app_secret.unwrap_or_default();
    if id.trim().is_empty() || sec.trim().is_empty() {
        let args = if progress.is_some() { vec!["qr-login", "--progress"] } else { vec!["qr-login"] };
        return run_feishu_args(&args, None, progress);
    }
    run_feishu_args(&["login", "--mode", &m, "--app-id", id.trim(), "--app-secret", sec.trim()], None, None)
}

pub fn logout_feishu_session() -> Result<String, String> {
    run_feishu_args(&["logout"], None, None)
}

#[cfg(test)]
mod workspace_tests {
    use super::*;

    #[test]
    fn plain_js_preflight_and_full_directory_path() {
        let root = env::temp_dir().join(format!("loom-目录 {}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("package.json"), "{}").unwrap();
        fs::write(root.join("index.js"), "export default 1").unwrap();
        let report = run_project_preflight(root.to_str().unwrap());
        assert!(report.contains("\"hasTsconfig\":false"));
        assert!(!report.contains("tsc --watch"));
        let expected = escape_json_string(root.to_str().unwrap());
        assert!(validate_workspace_directory(&format!("{}/", root.display())).unwrap().contains(&expected));
        assert!(validate_workspace_directory(root.join("index.js").to_str().unwrap()).is_err());
        assert!(validate_workspace_directory(".").is_err());
        #[cfg(unix)]
        assert!(validate_workspace_directory("/").unwrap().contains("\"path\":\"/\""));
        fs::write(root.join("tsconfig.app.json"), "{}").unwrap();
        assert!(run_project_preflight(root.to_str().unwrap()).contains("tsc --watch"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finds_bundled_feishu_runtime_across_platform_layouts() {
        let tmp = env::temp_dir().join(format!("loom-feishu-locate-{}", std::process::id()));
        let win_exe_dir = tmp.join("win");
        let win_cli = win_exe_dir.join("resources").join("toolchain/dist/cli/daemon-cli.js");
        fs::create_dir_all(win_cli.parent().unwrap()).unwrap();
        fs::write(&win_cli, b"// win cli").unwrap();
        fs::write(win_cli.with_file_name("history.js"), b"").unwrap();
        let runtime = win_cli.ancestors().nth(3).unwrap().join("runtime");
        fs::create_dir_all(&runtime).unwrap();
        fs::write(runtime.join("operation-history.mjs"), b"").unwrap();
        assert_eq!(crate::daemon_manager::bundled_daemon_cli_from_exe_dir(&win_exe_dir), Some(win_cli));

        let linux_exe_dir = tmp.join("linux/usr/bin");
        let linux_cli = tmp.join("linux/usr/lib/Quiteer Loom/resources").join("toolchain/dist/cli/daemon-cli.js");
        fs::create_dir_all(&linux_exe_dir).unwrap();
        fs::create_dir_all(linux_cli.parent().unwrap()).unwrap();
        fs::write(&linux_cli, b"// linux cli").unwrap();
        fs::write(linux_cli.with_file_name("history.js"), b"").unwrap();
        let runtime = linux_cli.ancestors().nth(3).unwrap().join("runtime");
        fs::create_dir_all(&runtime).unwrap();
        fs::write(runtime.join("operation-history.mjs"), b"").unwrap();
        assert_eq!(crate::daemon_manager::bundled_daemon_cli_from_exe_dir(&linux_exe_dir), Some(linux_cli));

        fs::remove_dir_all(&tmp).ok();
    }
}
