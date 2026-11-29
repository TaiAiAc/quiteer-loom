use shadow_core::json::escape_json_string;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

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

    let mut backup_path: Option<String> = None;
    if full_path.exists() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let bak = PathBuf::from(format!("{}.bak.{}", full_path.to_string_lossy(), ts));
        fs::copy(&full_path, &bak).map_err(|e| format!("创建备份失败: {}", e))?;
        backup_path = Some(bak.to_string_lossy().to_string());
    }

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
    let exists = root.exists();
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
    let has_tsconfig = root.join("tsconfig.json").exists() || root.join("tsconfig.app.json").exists();

    let recommended_typecheck = if has_ts7 {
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
    let has_cmd = |cmd: &str| -> bool {
        std::process::Command::new(cmd)
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };
    let has_node = has_cmd("node");
    let has_npx = has_cmd("npx");
    let has_uvx = has_cmd("uvx");
    let has_bundled_sidecar = env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join("shadow-check").exists() || d.join("shadow-check.exe").exists()))
        .unwrap_or(false);
    format!(
        r#"{{"node":{},"npx":{},"uvx":{},"bundledSidecar":{}}}"#,
        has_node, has_npx, has_uvx, has_bundled_sidecar
    )
}


/// 每次启动桌面端自动执行的轻量自检（毫秒级，不阻塞界面）
pub fn run_startup_self_check() -> String {
    let has_cmd = |cmd: &str| -> bool {
        std::process::Command::new(cmd)
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };
    let exe_dir = env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let sidecar_ok = exe_dir
        .as_ref()
        .map(|d| d.join("shadow-check").exists() || d.join("shadow-check.exe").exists())
        .unwrap_or(false)
        || has_cmd("shadow-check");
    let bundled_tc_ok = exe_dir
        .as_ref()
        .map(|d| {
            d.join("resources/toolchain/dist/cli/daemon-cli.js").exists()
                || d.join("../Resources/resources/toolchain/dist/cli/daemon-cli.js").exists()
        })
        .unwrap_or(false)
        || env::current_dir()
            .map(|d| d.join("modules/toolchain/dist/cli/daemon-cli.js").exists())
            .unwrap_or(false);
    let cache_dir = home_dir().join(".cache").join("shadow-toolchain");
    let cache_ok = fs::create_dir_all(&cache_dir).is_ok();
    let npx_ok = has_cmd("npx");
    let uvx_ok = has_cmd("uvx");
    let all_core_ok = sidecar_ok && cache_ok && npx_ok;

    format!(
        r#"{{"ok":{},"items":[{{"id":"cli","label":"Rust shadow-check","ok":{},"detail":{}}},{{"id":"toolchain","label":"内置守护进程与 Oxlint","ok":{},"detail":{}}},{{"id":"cache","label":"影子缓存可写性","ok":{},"detail":{}}},{{"id":"runners","label":"外部运行器 (npx/uvx)","ok":{},"detail":{}}}]}}"#,
        all_core_ok,
        sidecar_ok,
        escape_json_string(if sidecar_ok { "Sidecar / CLI 就绪" } else { "未检测到 shadow-check，请先构建" }),
        bundled_tc_ok,
        escape_json_string(if bundled_tc_ok { "已就绪" } else { "开发态按需启动" }),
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
pub fn pick_workspace_directory() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    let output = std::process::Command::new("osascript")
        .args([
            "-e",
            "POSIX path of (choose folder with prompt \"选择 Quiteer Loom 托管工作区目录\")",
        ])
        .output()
        .map_err(|e| format!("无法打开 macOS 目录选择器: {}", e))?;

    #[cfg(target_os = "windows")]
    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '选择 Quiteer Loom 托管工作区目录'; if ($f.ShowDialog() -eq 'OK') { Write-Output $f.SelectedPath }",
        ])
        .output()
        .map_err(|e| format!("无法打开 Windows 目录选择器: {}", e))?;

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let output = std::process::Command::new("zenity")
        .args(["--file-selection", "--directory", "--title=选择工作区目录"])
        .output()
        .map_err(|e| format!("无法打开目录选择器: {}", e))?;

    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let cleaned = raw.trim_end_matches('/').trim_end_matches('\\').to_string();
    if cleaned.is_empty() {
        return Ok(r#"{"cancelled":true}"#.to_string());
    }
    let name = Path::new(&cleaned)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("workspace")
        .to_string();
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


fn feishu_session_file() -> PathBuf {
    home_dir().join(".config").join("quiteer-loom").join("secrets").join("feishu-session.json")
}

/// 读取已保存的飞书扫码登录状态（无需填 App ID / Secret）
pub fn get_feishu_session_status() -> String {
    let p = feishu_session_file();
    if let Ok(raw) = fs::read_to_string(&p) {
        if raw.contains("accessToken") {
            return format!(r#"{{"loggedIn":true,"sessionPath":{},"raw":{}}}"#, escape_json_string(&p.to_string_lossy()), raw);
        }
    }
    r#"{"loggedIn":false}"#.to_string()
}

fn locate_feishu_cli() -> Option<PathBuf> {
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            for rel in [
                "resources/plugins/feishu-tables/src/cli.mjs",
                "../Resources/resources/plugins/feishu-tables/src/cli.mjs",
            ] {
                let p = dir.join(rel);
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }
    if let Ok(mut cur) = env::current_dir() {
        for _ in 0..5 {
            let p = cur.join("modules/plugins/feishu-tables/src/cli.mjs");
            if p.exists() {
                return Some(p);
            }
            if !cur.pop() {
                break;
            }
        }
    }
    None
}

/// 真实拉起内置飞书 OAuth 扫码登录（打开系统浏览器扫码 + 127.0.0.1:41928 回调换取真实 token 并落盘）
pub fn start_feishu_qr_login() -> Result<String, String> {
    let cli = locate_feishu_cli()
        .ok_or_else(|| "未找到内置飞书模块 cli.mjs，请确认已执行 prepare-sidecars 构建".to_string())?;
    let out = std::process::Command::new("node")
        .arg(cli)
        .arg("qr-login")
        .output()
        .map_err(|e| format!("无法启动飞书扫码登录进程: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Err(if !stderr.is_empty() { stderr } else { stdout });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 退出飞书登录并清除本地会话文件
pub fn logout_feishu_session() -> Result<String, String> {
    let p = feishu_session_file();
    if p.exists() {
        fs::remove_file(&p).map_err(|e| format!("清除飞书登录态失败: {}", e))?;
    }
    Ok(r#"{"loggedIn":false}"#.to_string())
}
