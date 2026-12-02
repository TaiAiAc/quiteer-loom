use shadow_core::ipc::send_ndjson_request;
use shadow_core::json::escape_json_string;
use shadow_core::workspace::resolve_workspace_endpoint;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone, Default)]
pub struct ManagedDaemons {
    pub children: Arc<Mutex<HashMap<String, Child>>>,
}

#[cfg(windows)]
fn hide_console_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console_window(_cmd: &mut Command) {}

fn home_dir() -> PathBuf {
    env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn resolve_bin_path(cmd: &str) -> Option<String> {
    let runnable = |p: &Path| -> bool {
        let mut command = Command::new(p);
        hide_console_window(&mut command);
        command
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };
    if runnable(Path::new(cmd)) {
        return Some(cmd.to_string());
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
    for c in candidates {
        if c.exists() && runnable(&c) {
            return Some(c.to_string_lossy().to_string());
        }
    }
    None
}

fn next_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("qs-{}-{}", prefix, nanos)
}

fn is_daemon_alive(socket_path: &str) -> bool {
    let req = format!(
        r#"{{"id":{},"method":"health"}}"#,
        escape_json_string(&next_id("probe"))
    );
    send_ndjson_request(socket_path, &req).is_ok()
}

const BUNDLED_DAEMON_CLI: &str = "resources/toolchain/dist/cli/daemon-cli.js";
const BUNDLED_DAEMON_CLI_FLAT: &str = "toolchain/dist/cli/daemon-cli.js";
const DEV_DAEMON_CLI: &str = "modules/toolchain/dist/cli/daemon-cli.js";

/// Collect bundled daemon-cli.js candidates for a directory that contains the desktop executable
/// (e.g. `usr/bin` in an AppImage / .deb, `Contents/MacOS` on macOS, or the exe folder on Windows).
fn bundled_daemon_cli_candidates(exe_dir: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![
        // Windows / cargo-target / some layouts: resources next to the executable
        exe_dir.join(BUNDLED_DAEMON_CLI),
        // macOS .app: Contents/Resources/...
        exe_dir.join("../Resources").join(BUNDLED_DAEMON_CLI),
        exe_dir.join("../Resources").join(BUNDLED_DAEMON_CLI_FLAT),
    ];
    // Linux AppImage / deb / rpm: ${exe_dir}/../lib/<Product Name>/resources/...
    // Product names may contain spaces (e.g. "Quiteer Loom"); scan lib/* instead of hardcoding.
    if let Some(install_prefix) = exe_dir.parent() {
        let lib_dir = install_prefix.join("lib");
        candidates.push(lib_dir.join(BUNDLED_DAEMON_CLI));
        if let Ok(entries) = fs::read_dir(&lib_dir) {
            for entry in entries.flatten() {
                let base = entry.path();
                candidates.push(base.join(BUNDLED_DAEMON_CLI));
                candidates.push(base.join(BUNDLED_DAEMON_CLI_FLAT));
            }
        }
    }
    candidates
}

fn has_desktop_runtime(script: &Path) -> bool {
    script.is_file()
        && script.with_file_name("history.js").is_file()
        && script.ancestors().nth(3).is_some_and(|root| root.join("runtime/operation-history.mjs").is_file())
}

pub(crate) fn bundled_daemon_cli_from_exe_dir(exe_dir: &Path) -> Option<PathBuf> {
    bundled_daemon_cli_candidates(exe_dir).into_iter().find(|path| has_desktop_runtime(path))
}

fn monorepo_daemon_cli() -> Option<PathBuf> {
    let mut dir = env::current_dir().ok()?;
    for _ in 0..5 {
        let candidate = dir.join(DEV_DAEMON_CLI);
        if has_desktop_runtime(&candidate) {
            return Some(candidate);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

/// Shared locator used by Start Daemon and the startup self-check.
/// A dev session can outlive the copy of the resources in target/debug.
/// Installed builds resolve their matching runtime from the platform's bundle.
pub(crate) fn find_daemon_cli_script() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(repo) = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(3) {
        let dev = repo.join(DEV_DAEMON_CLI);
        if has_desktop_runtime(&dev) {
            return Some(dev);
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if let Some(found) = bundled_daemon_cli_from_exe_dir(exe_dir) {
                return Some(found);
            }
        }
    }
    // AppImage runtime sets APPDIR to the mount root even if current_exe is unusual
    if let Ok(appdir) = env::var("APPDIR") {
        let usr_bin = PathBuf::from(appdir).join("usr").join("bin");
        if let Some(found) = bundled_daemon_cli_from_exe_dir(&usr_bin) {
            return Some(found);
        }
    }
    monorepo_daemon_cli()
}

fn locate_daemon_entry() -> Result<(String, Vec<String>), String> {
    let node_bin = resolve_bin_path("node").unwrap_or_else(|| "node".to_string());

    if let Ok(explicit) = env::var("QUITEER_DAEMON_SCRIPT") {
        if PathBuf::from(&explicit).exists() {
            return Ok((node_bin, vec![explicit]));
        }
    }
    if let Some(script) = find_daemon_cli_script() {
        let node_bin = shadow_core::bundled_node(&script)
            .map(|p| p.to_string_lossy().into_owned()).unwrap_or(node_bin);
        return Ok((node_bin, vec![script.to_string_lossy().to_string()]));
    }
    // 回退：确认 PATH 中存在 shadow-daemon 才调用，否则返回清晰排查指引
    if let Some(bin) = resolve_bin_path("shadow-daemon") {
        return Ok((bin, Vec::new()));
    }
    Err("未找到内置 shadow-daemon（resources/toolchain/dist/cli/daemon-cli.js）。请先执行 npm run build:ts && node scripts/prepare-sidecars.mjs，或下载完整正式版安装包。".to_string())
}

pub fn ensure_daemon_started(
    state: &ManagedDaemons,
    project_root: &str,
) -> Result<String, String> {
    let trimmed = project_root.trim();
    if trimmed.is_empty() {
        return Err("请先选择一个真实存在的本地项目目录".to_string());
    }
    let root_path = Path::new(trimmed);
    if !root_path.exists() {
        return Err(format!("项目目录不存在，请检查路径或重新选择目录：{}", trimmed));
    }
    if !root_path.is_dir() {
        return Err(format!("输入路径不是有效目录，请检查路径或重新选择目录：{}", trimmed));
    }

    let ep = resolve_workspace_endpoint(trimmed, None);
    if is_daemon_alive(&ep.socket_path) {
        return Ok(format!(
            r#"{{"started":false,"alreadyRunning":true,"projectHash":{},"socketPath":{}}}"#,
            escape_json_string(&ep.project_hash),
            escape_json_string(&ep.socket_path)
        ));
    }

    let (cmd, mut args) = locate_daemon_entry()?;
    args.push("start".to_string());
    args.push("--project".to_string());
    args.push(ep.project_root.clone());

    let mut command = Command::new(&cmd);
    hide_console_window(&mut command);
    let child = command
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("拉起后台守护进程失败 ({}): {}", cmd, e))?;

    if let Ok(mut map) = state.children.lock() {
        map.insert(ep.socket_path.clone(), child);
    }

    // 轮询等待 IPC 端点就绪（最多 2.5s）
    for _ in 0..25 {
        if is_daemon_alive(&ep.socket_path) {
            return Ok(format!(
                r#"{{"started":true,"alreadyRunning":false,"projectHash":{},"socketPath":{}}}"#,
                escape_json_string(&ep.project_hash),
                escape_json_string(&ep.socket_path)
            ));
        }
        thread::sleep(Duration::from_millis(100));
    }

    Err("守护进程已启动但 IPC 端点暂未就绪，请稍后重试连接".to_string())
}

pub fn stop_managed_daemon(state: &ManagedDaemons, project_root: &str) -> Result<String, String> {
    let ep = resolve_workspace_endpoint(project_root, None);
    let req = format!(
        r#"{{"id":{},"method":"shutdown"}}"#,
        escape_json_string(&next_id("stop"))
    );
    if is_daemon_alive(&ep.socket_path) {
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &req, 10_000)?;
    }
    if let Ok(mut map) = state.children.lock() {
        if let Some(child) = map.remove(&ep.socket_path) { reap(child); }
    }

    Ok(format!(
        r#"{{"stopped":true,"projectHash":{}}}"#,
        escape_json_string(&ep.project_hash)
    ))
}

fn reap(mut child: Child) {
    for _ in 0..40 {
        if matches!(child.try_wait(), Ok(Some(_))) { return; }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn stop_all_managed_daemons(state: &ManagedDaemons) {
    if let Ok(mut map) = state.children.lock() {
        for (socket, child) in map.drain() {
            let _ = shadow_core::ipc::send_ndjson_request_with_timeout(
                &socket, r#"{"id":"desktop-exit","method":"shutdown"}"#, 10_000);
            reap(child);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_linux_appimage_lib_product_resource_path() {
        let tmp = env::temp_dir().join(format!(
            "ql-daemon-locate-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let exe_dir = tmp.join("usr").join("bin");
        let script = tmp
            .join("usr")
            .join("lib")
            .join("Quiteer Loom")
            .join(BUNDLED_DAEMON_CLI);
        fs::create_dir_all(&exe_dir).unwrap();
        fs::create_dir_all(script.parent().unwrap()).unwrap();
        // sibling files in usr/lib must not confuse the scan
        fs::write(tmp.join("usr").join("lib").join("libdummy.so"), b"").unwrap();
        // A stale Windows-style copy without the history command must be skipped.
        let stale = exe_dir.join(BUNDLED_DAEMON_CLI);
        fs::create_dir_all(stale.parent().unwrap()).unwrap();
        fs::write(&stale, b"// legacy daemon-cli").unwrap();
        assert!(bundled_daemon_cli_from_exe_dir(&exe_dir).is_none());
        fs::write(&script, b"// test daemon-cli").unwrap();
        fs::write(script.with_file_name("history.js"), b"").unwrap();
        assert!(bundled_daemon_cli_from_exe_dir(&exe_dir).is_none());
        let runtime = script.ancestors().nth(3).unwrap().join("runtime");
        fs::create_dir_all(&runtime).unwrap();
        fs::write(runtime.join("operation-history.mjs"), b"").unwrap();

        let found = bundled_daemon_cli_from_exe_dir(&exe_dir).expect("should find bundled script");
        assert_eq!(found, script);

        // previously checked paths must still be missing
        assert!(!exe_dir
            .join("../Resources")
            .join(BUNDLED_DAEMON_CLI)
            .is_file());

        fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn rejects_missing_or_non_directory_project_root() {
        let state = ManagedDaemons::default();
        let tmp = env::temp_dir().join(format!(
            "ql-daemon-invalid-root-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let missing = tmp.join("does-not-exist");
        let missing_err = ensure_daemon_started(&state, missing.to_string_lossy().as_ref())
            .expect_err("missing directory must fail");
        assert!(missing_err.contains("项目目录不存在"), "got: {missing_err}");

        fs::create_dir_all(&tmp).unwrap();
        let file_path = tmp.join("not-a-dir.txt");
        fs::write(&file_path, b"hello").unwrap();
        let file_err = ensure_daemon_started(&state, file_path.to_string_lossy().as_ref())
            .expect_err("file path must fail");
        assert!(file_err.contains("不是有效目录"), "got: {file_err}");

        fs::remove_dir_all(&tmp).ok();
    }
}
