use shadow_core::ipc::send_ndjson_request;
use shadow_core::json::escape_json_string;
use shadow_core::workspace::resolve_workspace_endpoint;
use std::collections::HashMap;
use std::env;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub struct ManagedDaemons {
    pub children: Mutex<HashMap<String, Child>>,
}

impl Default for ManagedDaemons {
    fn default() -> Self {
        Self {
            children: Mutex::new(HashMap::new()),
        }
    }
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

fn locate_daemon_entry() -> Option<(String, Vec<String>)> {
    if let Ok(explicit) = env::var("QUITEER_DAEMON_SCRIPT") {
        if PathBuf::from(&explicit).exists() {
            return Some(("node".to_string(), vec![explicit]));
        }
    }
    // 生产态内置优先：查找随 Tauri 安装包分发的 resources/toolchain/dist/cli/daemon-cli.js
    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for rel in [
                "resources/toolchain/dist/cli/daemon-cli.js",
                "../Resources/resources/toolchain/dist/cli/daemon-cli.js",
            ] {
                let bundled = exe_dir.join(rel);
                if bundled.exists() {
                    return Some((
                        "node".to_string(),
                        vec![bundled.to_string_lossy().to_string()],
                    ));
                }
            }
        }
    }
    // 开发态：向上查找 Monorepo 中的 modules/toolchain/dist/cli/daemon-cli.js
    if let Ok(mut dir) = env::current_dir() {
        for _ in 0..5 {
            let candidate = dir.join("modules/toolchain/dist/cli/daemon-cli.js");
            if candidate.exists() {
                return Some((
                    "node".to_string(),
                    vec![candidate.to_string_lossy().to_string()],
                ));
            }
            if !dir.pop() {
                break;
            }
        }
    }
    // 生产态回退：PATH 中的 shadow-daemon 命令
    Some(("shadow-daemon".to_string(), Vec::new()))
}

pub fn ensure_daemon_started(
    state: &ManagedDaemons,
    project_root: &str,
) -> Result<String, String> {
    let ep = resolve_workspace_endpoint(project_root, None);
    if is_daemon_alive(&ep.socket_path) {
        return Ok(format!(
            r#"{{"started":false,"alreadyRunning":true,"projectHash":{},"socketPath":{}}}"#,
            escape_json_string(&ep.project_hash),
            escape_json_string(&ep.socket_path)
        ));
    }

    let (cmd, mut args) =
        locate_daemon_entry().ok_or_else(|| "无法定位 shadow-daemon 可执行文件".to_string())?;
    args.push("start".to_string());
    args.push("--project".to_string());
    args.push(ep.project_root.clone());

    let child = Command::new(&cmd)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("拉起后台守护进程失败 ({}): {}", cmd, e))?;

    if let Ok(mut map) = state.children.lock() {
        map.insert(ep.project_hash.clone(), child);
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
    let _ = send_ndjson_request(&ep.socket_path, &req);

    if let Ok(mut map) = state.children.lock() {
        if let Some(mut child) = map.remove(&ep.project_hash) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    Ok(format!(
        r#"{{"stopped":true,"projectHash":{}}}"#,
        escape_json_string(&ep.project_hash)
    ))
}

pub fn stop_all_managed_daemons(state: &ManagedDaemons) {
    if let Ok(mut map) = state.children.lock() {
        for (_, mut child) in map.drain() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
