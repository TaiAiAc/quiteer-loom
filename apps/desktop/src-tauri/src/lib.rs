mod attachment_preview;
mod daemon_manager;
mod db;
mod desktop_update;
mod modules_ops;
mod plugin_market;
mod setup_tools;

use daemon_manager::{
    ensure_daemon_started, stop_all_managed_daemons, stop_managed_daemon, ManagedDaemons,
};
use shadow_core::ipc::send_ndjson_request;
use shadow_core::json::escape_json_string;
use shadow_core::workspace::resolve_workspace_endpoint;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_notification::NotificationExt;

const TRAY_ID: &str = "quiteer-main-tray";

struct TrayNotifyState {
    close_hint_acknowledged: AtomicBool,
}

impl Default for TrayNotifyState {
    fn default() -> Self {
        Self {
            close_hint_acknowledged: AtomicBool::new(false),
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

fn encode_string_array(items: &[String]) -> String {
    let escaped: Vec<String> = items.iter().map(|s| escape_json_string(s)).collect();
    format!("[{}]", escaped.join(","))
}

fn push_os_notification(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

fn show_and_focus_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn open_source_url(url: tauri::Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return Err("来源链接须以 http:// 或 https:// 开头".to_string());
    }
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
        .map_err(|error| error.to_string())
}

type LaunchTarget = (Option<String>, Option<String>);
struct MainNavigation(Mutex<Option<LaunchTarget>>);

fn launch_target(args: &[String]) -> Option<LaunchTarget> {
    let value = |flag| args.windows(2).find(|pair| pair[0] == flag)
        .map(|pair| pair[1].clone()).filter(|value| !value.is_empty() && !value.starts_with("--"));
    let target = (value("--module"), value("--project"));
    (target.0.is_some() || target.1.is_some()).then_some(target)
}

fn navigate_main(app: &AppHandle, target: Option<LaunchTarget>) {
    if let Some(target) = target {
        let state = app.state::<MainNavigation>();
        *state.0.lock().unwrap_or_else(|err| err.into_inner()) = Some(target);
        let _ = app.emit_to("main", "tray://navigate", ());
    }
    show_and_focus_main(app);
}

#[tauri::command]
fn take_main_navigation(state: State<'_, MainNavigation>) -> Option<LaunchTarget> {
    state.0.lock().unwrap_or_else(|err| err.into_inner()).take()
}

#[tauri::command]
fn send_desktop_notification(app: AppHandle, title: String, body: String) {
    push_os_notification(&app, &title, &body);
}

#[tauri::command]
fn hide_main_to_tray(window: tauri::WebviewWindow, state: State<'_, TrayNotifyState>) -> Result<(), String> {
    if window.label() != "main" { return Err("仅主窗口可收进托盘".into()); }
    window.hide().map_err(|e| e.to_string())?;
    state.close_hint_acknowledged.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn update_tray_status(app: AppHandle, status_text: String) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&format!("Quiteer Loom — {}", status_text)));
    }
}

async fn ipc_call(project_root: String, req: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = daemon_manager::existing_project(&project_root)?;
        let ep = resolve_workspace_endpoint(root, None);
        send_ndjson_request(&ep.socket_path, &req)
    })
    .await
    .map_err(|e| format!("IPC 异步任务失败: {}", e))?
}

async fn workspace_archive_call(state: &ManagedDaemons, project_root: String, req: String) -> Result<String, String> {
    let daemons = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_daemon_started(&daemons, &project_root, false)?;
        let ep = resolve_workspace_endpoint(&project_root, None);
        send_ndjson_request(&ep.socket_path, &req)
    }).await.map_err(|e| format!("IPC 异步任务失败: {}", e))?
}

#[tauri::command]
async fn start_daemon(
    app: AppHandle,
    state: State<'_, ManagedDaemons>,
    project_root: String,
) -> Result<String, String> {
    let daemons = state.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || shadow_core::history::tracked("desktop", "启动守护进程", &project_root, "", || ensure_daemon_started(&daemons, &project_root, true)))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))??;
    if res.contains("\"started\":true") {
        push_os_notification(
            &app,
            "Quiteer Loom 守护进程已启动",
            "守护进程已启动，检查进度请查看诊断页。",
        );
    }
    Ok(res)
}

#[tauri::command]
async fn stop_daemon(
    app: AppHandle,
    state: State<'_, ManagedDaemons>,
    project_root: String,
) -> Result<String, String> {
    let daemons = state.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || shadow_core::history::tracked("desktop", "停止守护进程", &project_root, "", || stop_managed_daemon(&daemons, &project_root)))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))??;
    push_os_notification(&app, "守护进程已停止", "后台影子监听已安全关闭。");
    Ok(res)
}

#[tauri::command]
async fn query_daemon_health(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"health"}}"#,
        escape_json_string(&next_id("health"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn query_diagnostics(project_root: String, files: Vec<String>) -> Result<String, String> {
    let id = escape_json_string(&next_id("diag"));
    let req = if files.is_empty() {
        format!(
            r#"{{"id":{},"method":"get_diagnostics","params":{{"includeCompactText":true,"caller":"desktop"}}}}"#,
            id
        )
    } else {
        format!(
            r#"{{"id":{},"method":"get_diagnostics","params":{{"files":{},"includeCompactText":true,"caller":"desktop"}}}}"#,
            id,
            encode_string_array(&files)
        )
    };
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn trigger_lint(project_root: String, files: Vec<String>) -> Result<String, String> {
    let id = escape_json_string(&next_id("lint"));
    let req = if files.is_empty() {
        format!(r#"{{"id":{},"method":"trigger_lint","params":{{"caller":"desktop"}}}}"#, id)
    } else {
        format!(
            r#"{{"id":{},"method":"trigger_lint","params":{{"files":{},"caller":"desktop"}}}}"#,
            id,
            encode_string_array(&files)
        )
    };
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn query_telemetry(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"get_telemetry"}}"#,
        escape_json_string(&next_id("telemetry"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn get_feishu_session_status() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::get_feishu_session_status)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn manage_feishu_cli(action: String, confirmed: bool, expected: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::manage_feishu_cli(&action, confirmed, expected.as_deref()))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_feishu_qr_login(
    webview: tauri::Webview,
    mode: Option<String>,
    app_id: Option<String>,
    app_secret: Option<String>,
    progress: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<String, String> {
    let progress = progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || setup_tools::start_feishu_qr_login(mode, app_id, app_secret, progress))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn feishu_tasks_read(
    action: String, task_guid: Option<String>, tasklist: Option<String>, status: Option<String>, allow_complete: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        setup_tools::feishu_tasks_read(&action, task_guid.as_deref(), tasklist.as_deref(), status.as_deref(), allow_complete)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn feishu_tasks_comment(task_guid: String, comment: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::feishu_tasks_comment(&task_guid, &comment))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn feishu_table(action: String, url: String, payload: String, confirmed: bool, project_root: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::feishu_table(action, url, payload, confirmed, project_root))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pick_workspace_directory(initial_dir: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::pick_workspace_directory(initial_dir.as_deref()))
        .await.map_err(|err| err.to_string())?
}

#[tauri::command]
fn validate_workspace_directory(path: String) -> Result<String, String> {
    setup_tools::validate_workspace_directory(&path)
}

#[tauri::command]
async fn logout_feishu_session() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::logout_feishu_session)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}


#[tauri::command]
async fn read_workspaces_registry() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::read_workspaces_registry)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn write_workspaces_registry(json_str: String, before: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::write_workspaces_registry(&json_str, before.as_deref()))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn configure_deepseek(project_root: String, disabled: String, external_mcp: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::configure_deepseek(&project_root, &disabled, external_mcp.as_deref()))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn manage_operation_history(request: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::history_request(&request)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn reveal_history_export(path: String) -> Result<(), String> {
    let dir = db::db_file_path().with_file_name("exports").canonicalize().map_err(|e| e.to_string())?;
    let file = std::path::Path::new(&path).canonicalize().map_err(|e| e.to_string())?;
    if file.parent() != Some(dir.as_path()) || !file.is_file() { return Err("找不到导出的记录文件。".into()); }
    tauri_plugin_opener::reveal_item_in_dir(file).map_err(|e| e.to_string())
}

#[tauri::command]
async fn configure_harness(action: String, project: String, disabled: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::configure_harness(&action, &project, &disabled))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn run_startup_self_check() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::run_startup_self_check)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn detect_runtime_prereqs() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::detect_runtime_prereqs)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn detect_installed_agents() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::detect_installed_agents)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn write_agent_config(
    target_path: String,
    content: String,
    project_root: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        shadow_core::history::tracked("desktop", "写入 AI 工具配置", &project_root, &target_path, || setup_tools::write_agent_config_with_backup(&target_path, &content, &project_root))
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn run_project_preflight(project_root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::run_project_preflight(&project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

fn require_port_radar(project_root: Option<&str>) -> Result<std::path::PathBuf, String> {
    let project = match project_root {
        Some(root) => std::path::PathBuf::from(daemon_manager::existing_project(root)?),
        None => std::env::current_dir().map_err(|error| error.to_string())?,
    };
    if shadow_core::workspace::workspace_plugin_enabled(&project, "port-radar") {
        Ok(project)
    } else {
        Err("此工作区已停用端口雷达，或插件设置不可读".into())
    }
}

#[tauri::command]
async fn scan_listening_ports(project_root: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let project = require_port_radar(project_root.as_deref())?;
        shadow_core::plugin::run(&project, "port-radar", loom_plugin_port_radar::scan_listening_ports)
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn kill_process(pid: u32, project_root: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let project = require_port_radar(project_root.as_deref())?;
        shadow_core::history::tracked("desktop", "结束进程", project_root.as_deref().unwrap_or(""), &pid.to_string(), || {
            shadow_core::plugin::run(&project, "port-radar", |deadline|
                loom_plugin_port_radar::kill_process_by_pid(pid, deadline))?;
            Ok(format!(r#"{{"killed":true,"pid":{pid}}}"#))
        })
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn read_project_rules(project_root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || modules_ops::read_project_rules(&project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn sync_project_rules(
    project_root: String,
    content: String,
    targets: Vec<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        shadow_core::history::tracked("desktop", "同步项目规则", &project_root, "", || modules_ops::sync_project_rules(&project_root, &content, targets))
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn list_git_worktrees(project_root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || modules_ops::list_git_worktrees(&project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn create_safety_snapshot(project_root: String, label: String) -> Result<String, String> {
    let request = serde_json::json!({
        "id": next_id("snap"), "method": "create_snapshot",
        "params": { "caller": "desktop", "label": label },
    });
    let raw = tauri::async_runtime::spawn_blocking(move || {
        let root = daemon_manager::existing_project(&project_root)?;
        let ep = resolve_workspace_endpoint(root, None);
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &request.to_string(), 31_000)
    }).await.map_err(|e| format!("IPC 异步任务失败: {}", e))??;
    let reply: serde_json::Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    if reply["ok"] != true {
        return Err(reply["error"]["message"].as_str().unwrap_or("创建快照失败").to_owned());
    }
    let result = &reply["result"];
    let reference = result["refName"].as_str().ok_or("快照回复缺少引用")?;
    let sha = result["fullSha"].as_str().or_else(|| result["sha"].as_str()).ok_or("快照回复缺少 SHA")?;
    Ok(serde_json::json!({
        "refName": reference, "sha": sha, "untrackedOmitted": result["untrackedOmitted"].as_bool().unwrap_or(false),
    }).to_string())
}

#[tauri::command]
async fn install_curated_skill(
    project_root: String,
    source: String,
    skill_flag: Option<String>,
    global_scope: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        shadow_core::history::tracked("desktop", "安装 Skill", &project_root, "", || modules_ops::install_curated_skill(&project_root, &source, skill_flag, global_scope))
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn uninstall_skill(project_root: String, skill_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        shadow_core::history::tracked("desktop", "卸载 Skill", &project_root, &skill_name, || modules_ops::uninstall_installed_skill(&project_root, &skill_name))
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn discover_external_plugins() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(modules_ops::discover_external_plugins)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn query_tasks(state: State<'_, ManagedDaemons>, project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"list_tasks","params":{{"caller":"desktop"}}}}"#,
        escape_json_string(&next_id("tasks"))
    );
    workspace_archive_call(state.inner(), project_root, req).await
}

#[tauri::command]
async fn query_task_packet(state: State<'_, ManagedDaemons>, project_root: String, task_id: String, version: Option<u32>) -> Result<String, String> {
    let ver_part = match version {
        Some(v) => format!(r#","version":{}"#, v),
        None => String::new(),
    };
    let req = format!(
        r#"{{"id":{},"method":"get_task_packet","params":{{"taskId":{}{},"caller":"desktop"}}}}"#,
        escape_json_string(&next_id("task")),
        escape_json_string(&task_id),
        ver_part
    );
    workspace_archive_call(state.inner(), project_root, req).await
}

#[tauri::command]
async fn query_file_locks(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"list_file_locks","params":{{}}}}"#,
        escape_json_string(&next_id("locks"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn unlock_file_lock(project_root: String, file: Option<String>, all: Option<bool>) -> Result<String, String> {
    let params = if all.unwrap_or(false) {
        r#"{"all":true}"#.to_string()
    } else if let Some(f) = file {
        format!(r#"{{"file":{}}}"#, escape_json_string(&f))
    } else {
        r#"{"all":true}"#.to_string()
    };
    let req = format!(
        r#"{{"id":{},"method":"release_file_locks","params":{}}}"#,
        escape_json_string(&next_id("unlock")),
        params
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn query_branch_overlaps(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"scan_branch_overlaps","params":{{}}}}"#,
        escape_json_string(&next_id("overlaps"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn query_sources(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"list_sources","params":{{"caller":"desktop"}}}}"#,
        escape_json_string(&next_id("sources"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn pull_workspace_source(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    alias: String,
    refresh: Option<bool>,
) -> Result<String, String> {
    let daemons = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_daemon_started(&daemons, &project_root, false)?;
        let ep = resolve_workspace_endpoint(&project_root, None);
        let req = format!(
            r#"{{"id":{},"method":"pull_source","params":{{"query":{},"caller":"desktop","refresh":{}}}}}"#,
            escape_json_string(&next_id("source-pull")),
            escape_json_string(&alias), refresh.unwrap_or(false)
        );
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &req, 305_000)
    })
    .await
    .map_err(|e| format!("IPC 异步任务失败: {}", e))?
}

#[tauri::command]
async fn workspace_document_login(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    alias: String,
    action: String,
) -> Result<String, String> {
    let daemons = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_daemon_started(&daemons, &project_root, false)?;
        let ep = resolve_workspace_endpoint(&project_root, None);
        let req = format!(
            r#"{{"id":{},"method":"document_login","params":{{"alias":{},"action":{}}}}}"#,
            escape_json_string(&next_id("document-login")),
            escape_json_string(&alias), escape_json_string(&action)
        );
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &req, 60_000)
    }).await.map_err(|e| format!("IPC 异步任务失败: {}", e))?
}

#[tauri::command]
async fn manage_lanhu_catalog(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    alias: String,
    action: String,
    selected_urls: Option<Vec<String>>,
    page_url: Option<String>,
) -> Result<String, String> {
    let daemons = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_daemon_started(&daemons, &project_root, false)?;
        let ep = resolve_workspace_endpoint(&project_root, None);
        let urls_json = serde_json::to_string(&selected_urls.unwrap_or_default())
            .map_err(|e| format!("序列化勾选列表失败: {}", e))?;
        let page_json = match page_url {
            Some(url) => escape_json_string(&url),
            None => "null".to_string(),
        };
        let req = format!(
            r#"{{"id":{},"method":"lanhu_catalog","params":{{"alias":{},"action":{},"selectedUrls":{},"pageUrl":{}}}}}"#,
            escape_json_string(&next_id("lanhu-catalog")),
            escape_json_string(&alias),
            escape_json_string(&action),
            urls_json,
            page_json
        );
        let timeout = if action == "pull" { 1_800_000 } else { 305_000 };
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &req, timeout)
    })
    .await
    .map_err(|e| format!("IPC 异步任务失败: {}", e))?
}

#[tauri::command]
async fn save_workspace_source(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    source_json: String,
) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"save_source","params":{}}}"#,
        escape_json_string(&next_id("source-save")),
        source_json
    );
    workspace_archive_call(state.inner(), project_root, req).await
}

#[tauri::command]
async fn remove_workspace_source(state: State<'_, ManagedDaemons>, project_root: String, alias: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"delete_source","params":{{"caller":"desktop","alias":{}}}}}"#,
        escape_json_string(&next_id("source-del")),
        escape_json_string(&alias)
    );
    workspace_archive_call(state.inner(), project_root, req).await
}

#[tauri::command]
async fn query_todos(app: AppHandle, state: State<'_, ManagedDaemons>, project_root: String) -> Result<String, String> {
    let ep = resolve_workspace_endpoint(&project_root, None);
    let req = format!(
        r#"{{"id":{},"method":"list_todos","params":{{"status":"all","caller":"desktop"}}}}"#,
        escape_json_string(&next_id("todos"))
    );
    let reply = workspace_archive_call(state.inner(), project_root, req).await?;
    let base = shadow_core::workspace::resolve_cache_base_dir(None);
    let scope = app.asset_protocol_scope();
    attachment_preview::with_preview_paths(&reply, &base, &ep.project_hash, |file| {
        scope.allow_file(file).is_ok()
    })
}

#[tauri::command]
async fn create_todo(
    project_root: String,
    creation_key: String,
    title: String,
    note: Option<String>,
    content_html: Option<String>,
    attachments_json: Option<String>,
    priority: Option<String>,
) -> Result<String, String> {
    let note_part = note.map(|n| format!(r#","note":{}"#, escape_json_string(&n))).unwrap_or_default();
    let html_part = content_html.map(|h| format!(r#","contentHtml":{}"#, escape_json_string(&h))).unwrap_or_default();
    let att_part = attachments_json
        .filter(|a| !a.trim().is_empty())
        .map(|a| format!(r#","attachments":{}"#, a))
        .unwrap_or_default();
    let prio_part = priority.map(|p| format!(r#","priority":{}"#, escape_json_string(&p))).unwrap_or_default();
    let req = format!(
        r#"{{"id":{},"method":"add_todo_once","params":{{"caller":"desktop","creationKey":{},"title":{}{}{}{}{}}}}}"#,
        escape_json_string(&next_id("todo-add")),
        escape_json_string(&creation_key),
        escape_json_string(&title),
        note_part,
        html_part,
        att_part,
        prio_part
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn edit_todo(
    project_root: String,
    id: String,
    title: Option<String>,
    note: Option<String>,
    content_html: Option<String>,
    attachments_json: Option<String>,
    keep_attachment_ids_json: Option<String>,
    expected_revision: Option<u64>,
    priority: Option<String>,
    status: Option<String>,
) -> Result<String, String> {
    let mut extra = String::new();
    if let Some(revision) = expected_revision {
        extra.push_str(&format!(r#","expectedRevision":{}"#, revision));
    }
    if let Some(t) = title { extra.push_str(&format!(r#","title":{}"#, escape_json_string(&t))); }
    if let Some(n) = note { extra.push_str(&format!(r#","note":{}"#, escape_json_string(&n))); }
    if let Some(h) = content_html { extra.push_str(&format!(r#","contentHtml":{}"#, escape_json_string(&h))); }
    if let Some(a) = attachments_json.filter(|s| !s.trim().is_empty()) { extra.push_str(&format!(r#","attachments":{}"#, a)); }
    if let Some(k) = keep_attachment_ids_json.filter(|s| !s.trim().is_empty()) { extra.push_str(&format!(r#","keepAttachmentIds":{}"#, k)); }
    if let Some(p) = priority { extra.push_str(&format!(r#","priority":{}"#, escape_json_string(&p))); }
    if let Some(st) = status { extra.push_str(&format!(r#","status":{}"#, escape_json_string(&st))); }
    let req = format!(
        r#"{{"id":{},"method":"update_todo","params":{{"id":{}{},"caller":"desktop"}}}}"#,
        escape_json_string(&next_id("todo-edit")),
        escape_json_string(&id),
        extra
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn remove_todo(project_root: String, id: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"delete_todo","params":{{"caller":"desktop","id":{}}}}}"#,
        escape_json_string(&next_id("todo-del")),
        escape_json_string(&id)
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn manage_task_version(
    project_root: String,
    task_id: String,
    action: String,
    version: Option<u32>,
    max_versions: Option<u32>,
) -> Result<String, String> {
    let ver_part = version.map(|v| format!(r#","version":{}"#, v)).unwrap_or_default();
    let max_part = max_versions.map(|m| format!(r#","maxVersions":{}"#, m)).unwrap_or_default();
    let req = format!(
        r#"{{"id":{},"method":"manage_task_version","params":{{"caller":"desktop","taskId":{},"action":{}{}{}}}}}"#,
        escape_json_string(&next_id("ver")),
        escape_json_string(&task_id),
        escape_json_string(&action),
        ver_part,
        max_part
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn list_installed_skills(project_root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || modules_ops::list_installed_skills(&project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn list_safety_snapshots(project_root: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !shadow_core::workspace::workspace_plugin_enabled(std::path::Path::new(&project_root), "git-safety") {
            return Err("此工作区已停用 Git 安全，或插件设置不可读".into());
        }
        let output = shadow_core::plugin::run(std::path::Path::new(&project_root), "git-safety", |deadline|
            loom_plugin_git_safety::list_snapshot_refs(&project_root, false, deadline))?;
        let rows: Vec<_> = output.lines().filter_map(|line| {
            let (reference, sha) = line.split_once(' ')?;
            Some(serde_json::json!({
                "refName": reference, "label": reference.trim_start_matches("refs/quiteer-snapshots/"), "sha": sha,
            }))
        }).collect();
        Ok(serde_json::json!(rows).to_string())
    }).await.map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_get_all_settings() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        if !db::db_file_path().with_file_name("preferences.json").exists() {
            let old = db::get_all_settings_json()?;
            if old != "{}" {
                setup_tools::history_request(&format!(r#"{{"action":"preferences-import","settings":{}}}"#, old))?;
            }
        }
        setup_tools::history_request(r#"{"action":"preferences-read"}"#)
    })
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_set_setting(key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        setup_tools::history_request(&format!(r#"{{"action":"preferences-set","key":{},"value":{}}}"#,
            escape_json_string(&key), escape_json_string(&value))).map(|_| ())
    })
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_sync_telemetry(project_root: String, events_json: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || db::upsert_telemetry_events_json(&project_root, &events_json))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_query_telemetry_history(project_root: Option<String>, limit: Option<usize>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        db::query_telemetry_history_json(project_root.as_deref(), limit.unwrap_or(100))
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_append_runtime_log(
    project_root: String,
    level: String,
    source: String,
    message: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::append_runtime_log(&project_root, &level, &source, &message))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_sync_todos(project_root: String, todos_json: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::sync_todos_json(&project_root, &todos_json))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_get_stats() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(db::get_db_stats_json)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let context = tauri::generate_context!();
    tauri::Builder::default()
        .manage(MainNavigation(Mutex::new(launch_target(&args))))
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            navigate_main(app, launch_target(&args));
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(desktop_update::DesktopUpdate::default())
        .manage(ManagedDaemons::default())
        .manage(TrayNotifyState::default())
        .setup(|app| {
            let header = MenuItem::with_id(app, "header", "Quiteer Loom · 后台守护中", false, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let show_i = MenuItem::with_id(app, "show", "打开主工作台", true, None::<&str>)?;
            let scan_i = MenuItem::with_id(app, "quick-scan", "立即增量扫描 (Lint)", true, None::<&str>)?;
            let snap_i = MenuItem::with_id(app, "quick-snapshot", "创建 Git 改前安全快照", true, None::<&str>)?;
            let ports_i = MenuItem::with_id(app, "open-ports", "查看端口与进程雷达", true, None::<&str>)?;
            let setup_i = MenuItem::with_id(app, "open-setup", "一键接入 AI 工具", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出 Quiteer Loom", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[&header, &sep1, &show_i, &scan_i, &snap_i, &ports_i, &setup_i, &sep2, &quit_i],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .tooltip("Quiteer Loom — AI 影子工具链运行中")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(false) {
                                let _ = w.hide();
                            } else {
                                show_and_focus_main(app);
                            }
                        }
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_and_focus_main(app),
                    "quick-scan" => {
                        let _ = app.emit("tray://quick-scan", ());
                    }
                    "quick-snapshot" => {
                        let _ = app.emit("tray://quick-snapshot", ());
                    }
                    "open-ports" => navigate_main(app, Some((Some("port-radar".into()), None))),
                    "open-setup" => navigate_main(app, Some((Some("setup".into()), None))),
                    "quit" => {
                        let state = app.state::<ManagedDaemons>();
                        stop_all_managed_daemons(&state);
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _tray = tray_builder.build(app)?;
            show_and_focus_main(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if window.state::<TrayNotifyState>().close_hint_acknowledged.load(Ordering::SeqCst) {
                        let _ = window.hide();
                    } else {
                        let _ = window.emit_to("main", "tray://confirm-hide", ());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            plugin_market::plugin_list,
            plugin_market::plugin_doctor,
            plugin_market::plugin_sentry,
            plugin_market::plugin_enable,
            plugin_market::plugin_disable,
            plugin_market::plugin_config_get,
            plugin_market::plugin_config_set,
            plugin_market::plugin_cache_clear,
            plugin_market::plugin_status,
            plugin_market::plugin_logs,
            plugin_market::plugin_restart,
            plugin_market::plugin_recover,
            desktop_update::check_desktop_update,
            desktop_update::download_desktop_update,
            desktop_update::restart_desktop_update,
            open_source_url,
            take_main_navigation,
            send_desktop_notification,
            update_tray_status,
            hide_main_to_tray,
            start_daemon,
            stop_daemon,
            query_daemon_health,
            query_diagnostics,
            trigger_lint,
            query_telemetry,
            detect_installed_agents,
            detect_runtime_prereqs,
            configure_harness,
            run_startup_self_check,
            get_feishu_session_status,
            manage_feishu_cli,
            start_feishu_qr_login,
            logout_feishu_session,
            feishu_table,
            feishu_tasks_read,
            feishu_tasks_comment,
            pick_workspace_directory,
            validate_workspace_directory,
            read_workspaces_registry,
            write_workspaces_registry,
            configure_deepseek,
            manage_operation_history,
            reveal_history_export,
            write_agent_config,
            run_project_preflight,
            scan_listening_ports,
            kill_process,
            read_project_rules,
            sync_project_rules,
            list_git_worktrees,
            create_safety_snapshot,
            list_safety_snapshots,
            install_curated_skill,
            uninstall_skill,
            list_installed_skills,
            discover_external_plugins,
            query_tasks,
            query_task_packet,
            manage_task_version,
            query_file_locks,
            unlock_file_lock,
            query_branch_overlaps,
            query_sources,
            pull_workspace_source,
            workspace_document_login,
            manage_lanhu_catalog,
            save_workspace_source,
            remove_workspace_source,
            query_todos,
            create_todo,
            edit_todo,
            remove_todo,
            db_get_all_settings,
            db_set_setting,
            db_sync_telemetry,
            db_query_telemetry_history,
            db_append_runtime_log,
            db_sync_todos,
            db_get_stats
        ])
        .run(context)
        .expect("error while running Quiteer Loom");
}
