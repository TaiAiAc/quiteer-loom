use shadow_core::json::escape_json_string;
use std::env;
use std::fs;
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
fn resolve_executable(cmd: &str) -> Option<PathBuf> {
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
fn has_bundled_toolchain() -> bool {
    crate::daemon_manager::find_daemon_cli_script().is_some()
}

/// 自动探测本机已安装的 4 端 AI Coding 工具
pub fn detect_installed_agents() -> String {
    let home = home_dir();
    let claude = home.join(".claude").exists();
    let antigravity = home.join(".gemini").exists();
    let codex = home.join(".codex").exists();
    let cursor = home.join(".cursor").exists();

    format!(
        r#"{{"claude-code":{},"antigravity":{},"codex":{},"cursor":{}}}"#,
        claude, antigravity, codex, cursor
    )
}

/// 安全写入 AI 工具配置文件：若目标文件已存在，先自动生成 `.bak.<timestamp>` 备份
pub fn write_agent_config_with_backup(
    target_path: &str,
    content: &str,
    project_root: &str,
) -> Result<String, String> {
    let full_path = expand_target_path(target_path, project_root);
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }

    let backup_path = shadow_core::backup::backup_existing(&full_path)
        .map_err(|e| format!("创建备份失败: {e}"))?
        .map(|bak| bak.to_string_lossy().into_owned());

    fs::write(&full_path, content).map_err(|e| format!("写入配置文件失败: {}", e))?;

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
    let has_node = resolve_executable("node").is_some();
    let has_npx = resolve_executable("npx").is_some();
    let has_uvx = resolve_executable("uvx").is_some();
    let has_bundled_sidecar = env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join("shadow-check").exists() || d.join("shadow-check.exe").exists()))
        .unwrap_or(false);
    format!(
        r#"{{"node":{},"npx":{},"uvx":{},"bundledSidecar":{}}}"#,
        has_node, has_npx, has_uvx, has_bundled_sidecar
    )
}

/// 每次启动桌面端自动执行的轻量自检（全部 4 项均通过才返回 ok: true，杜绝 3/4 误报通过）
pub fn run_startup_self_check() -> String {
    let exe_dir = env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let sidecar_ok = exe_dir
        .as_ref()
        .map(|d| d.join("shadow-check").exists() || d.join("shadow-check.exe").exists())
        .unwrap_or(false)
        || resolve_executable("shadow-check").is_some();
    let node_ok = resolve_executable("node").is_some();
    let bundled_tc_ok = has_bundled_toolchain() && node_ok;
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

/// 读取用户全局多工作区配置（~/.config/quiteer-loom/workspaces.json）
pub fn read_workspaces_registry() -> String {
    let p = workspaces_registry_path();
    fs::read_to_string(p).unwrap_or_else(|_| "[]".to_string())
}

/// 保存用户全局多工作区配置（含每个工作区的多条飞书/蓝湖/MasterGo 链接及版本号备注）
pub fn write_workspaces_registry(json_str: &str) -> Result<String, String> {
    let p = workspaces_registry_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {}", e))?;
    }
    fs::write(&p, json_str).map_err(|e| format!("写入工作区配置失败: {}", e))?;
    Ok(format!(r#"{{"saved":true,"path":{}}}"#, escape_json_string(&p.to_string_lossy())))
}

fn feishu_session_path() -> PathBuf {
    home_dir()
        .join(".config")
        .join("quiteer-loom")
        .join("secrets")
        .join("feishu-session.json")
}

/// 读取飞书 OAuth 登录态（不包含敏感 token 明文，仅返回状态与用户名）
pub fn get_feishu_session_status() -> String {
    let p = feishu_session_path();
    let Ok(raw) = fs::read_to_string(&p) else {
        return r#"{"loggedIn":false}"#.to_string();
    };
    let logged_in = raw.contains("\"accessToken\"") && !raw.contains("\"accessToken\":\"\"");
    if !logged_in {
        return r#"{"loggedIn":false}"#.to_string();
    }
    let user_name = raw
        .split("\"userName\"")
        .nth(1)
        .and_then(|s| s.split('"').nth(1))
        .unwrap_or("飞书用户");
    format!(
        r#"{{"loggedIn":true,"userName":{}}}"#,
        escape_json_string(user_name)
    )
}

const FEISHU_CLI_REL: &str = "plugins/feishu-tables/src/cli.mjs";

fn find_feishu_cli_in_exe_dir(exe_dir: &Path) -> Option<PathBuf> {
    let mut candidates = vec![
        exe_dir.join("resources").join(FEISHU_CLI_REL),
        exe_dir.join("../Resources/resources").join(FEISHU_CLI_REL),
        exe_dir.join("../Resources").join(FEISHU_CLI_REL),
    ];
    if let Some(install_prefix) = exe_dir.parent() {
        let lib_dir = install_prefix.join("lib");
        candidates.push(lib_dir.join("resources").join(FEISHU_CLI_REL));
        if let Ok(entries) = fs::read_dir(&lib_dir) {
            for entry in entries.flatten() {
                let base = entry.path();
                candidates.push(base.join("resources").join(FEISHU_CLI_REL));
                candidates.push(base.join(FEISHU_CLI_REL));
            }
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn find_feishu_cli_script() -> Option<PathBuf> {
    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if let Some(found) = find_feishu_cli_in_exe_dir(exe_dir) {
                return Some(found);
            }
        }
    }
    if let Ok(appdir) = env::var("APPDIR") {
        let usr_bin = PathBuf::from(appdir).join("usr").join("bin");
        if let Some(found) = find_feishu_cli_in_exe_dir(&usr_bin) {
            return Some(found);
        }
    }
    if let Ok(mut dir) = env::current_dir() {
        for _ in 0..5 {
            let dev_candidate = dir.join("modules").join(FEISHU_CLI_REL);
            if dev_candidate.is_file() {
                return Some(dev_candidate);
            }
            if !dir.pop() {
                break;
            }
        }
    }
    None
}

/// 启动内置飞书 OAuth 扫码登录脚本（本地 127.0.0.1:41928 回调并自动续期）
pub fn start_feishu_qr_login(
    app_id: Option<String>,
    app_secret: Option<String>,
) -> Result<String, String> {
    let script = find_feishu_cli_script()
        .ok_or_else(|| "未找到内置飞书扫码登录模块（feishu-tables/src/cli.mjs）".to_string())?;

    let node_bin = resolve_executable("node").unwrap_or_else(|| PathBuf::from("node"));
    let mut cmd = Command::new(node_bin);
    cmd.arg(&script).arg("qr-login");
    if let Some(id) = app_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        cmd.arg("--app-id").arg(id);
    }
    if let Some(secret) = app_secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        cmd.arg("--app-secret").arg(secret);
    }
    if env::var("QUITEER_FEISHU_APP_ID").map(|v| v.is_empty()).unwrap_or(true) {
        if let Some(bundled_id) = option_env!("QUITEER_FEISHU_APP_ID").filter(|v| !v.is_empty()) {
            cmd.env("QUITEER_FEISHU_APP_ID", bundled_id);
        }
    }
    if env::var("QUITEER_FEISHU_APP_SECRET").map(|v| v.is_empty()).unwrap_or(true) {
        if let Some(bundled_secret) = option_env!("QUITEER_FEISHU_APP_SECRET").filter(|v| !v.is_empty()) {
            cmd.env("QUITEER_FEISHU_APP_SECRET", bundled_secret);
        }
    }

    let output = cmd
        .output()
        .map_err(|e| format!("启动飞书扫码登录失败: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "飞书扫码登录未完成或已超时".to_string()
        } else {
            stderr
        });
    }
    Ok(get_feishu_session_status())
}

/// 退出飞书登录并清除本地持久化会话文件
pub fn logout_feishu_session() -> Result<String, String> {
    let p = feishu_session_path();
    if p.exists() {
        fs::remove_file(&p).map_err(|e| format!("删除飞书会话文件失败: {}", e))?;
    }
    Ok(r#"{"loggedIn":false}"#.to_string())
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
    fn finds_bundled_feishu_cli_across_platform_layouts() {
        let tmp = env::temp_dir().join(format!("loom-feishu-locate-{}", std::process::id()));
        let win_exe_dir = tmp.join("win");
        let win_cli = win_exe_dir.join("resources").join(FEISHU_CLI_REL);
        fs::create_dir_all(win_cli.parent().unwrap()).unwrap();
        fs::write(&win_cli, b"// win cli").unwrap();
        assert_eq!(find_feishu_cli_in_exe_dir(&win_exe_dir), Some(win_cli));

        let linux_exe_dir = tmp.join("linux/usr/bin");
        let linux_cli = tmp.join("linux/usr/lib/Quiteer Loom/resources").join(FEISHU_CLI_REL);
        fs::create_dir_all(&linux_exe_dir).unwrap();
        fs::create_dir_all(linux_cli.parent().unwrap()).unwrap();
        fs::write(&linux_cli, b"// linux cli").unwrap();
        assert_eq!(find_feishu_cli_in_exe_dir(&linux_exe_dir), Some(linux_cli));

        fs::remove_dir_all(&tmp).ok();
    }
}
