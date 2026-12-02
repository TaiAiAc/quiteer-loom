mod daemon_manager;
mod db;
mod modules_ops;
mod setup_tools;

use daemon_manager::{
    ensure_daemon_started, stop_all_managed_daemons, stop_managed_daemon, ManagedDaemons,
};
use shadow_core::ipc::send_ndjson_request;
use shadow_core::json::escape_json_string;
use shadow_core::workspace::resolve_workspace_endpoint;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;

const TRAY_ID: &str = "quiteer-main-tray";

struct TrayNotifyState {
    close_hint_sent: AtomicBool,
}

impl Default for TrayNotifyState {
    fn default() -> Self {
        Self {
            close_hint_sent: AtomicBool::new(false),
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
async fn open_module_popout(
    app: AppHandle,
    module_id: String,
    title: String,
    project_root: String,
) -> Result<String, String> {
    let label = format!("popout-{}", module_id);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let encoded_root = project_root
        .replace('%', "%25")
        .replace('&', "%26")
        .replace('=', "%3D")
        .replace('#', "%23")
        .replace('+', "%2B")
        .replace(' ', "%20");
    let url = format!("index.html?popout={}&project={}", module_id, encoded_root);
    let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(format!("Quiteer Loom · {}", title))
        .inner_size(940.0, 680.0)
        .min_inner_size(720.0, 500.0)
        .resizable(true)
        .build()
        .map_err(|e| format!("弹出独立窗口失败: {}", e))?;

    let app_handle = app.clone();
    let mod_id_clone = module_id.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            show_and_focus_main(&app_handle);
            let _ = app_handle.emit("window://dock-back", mod_id_clone.clone());
        }
    });

    Ok(label)
}

#[tauri::command]
async fn dock_back_to_main(app: AppHandle, module_id: String) -> Result<(), String> {
    let label = format!("popout-{}", module_id);
    show_and_focus_main(&app);
    let _ = app.emit("window://dock-back", module_id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
fn send_desktop_notification(app: AppHandle, title: String, body: String) {
    push_os_notification(&app, &title, &body);
}

#[tauri::command]
fn update_tray_status(app: AppHandle, status_text: String) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&format!("Quiteer Loom — {}", status_text)));
    }
}

async fn ipc_call(project_root: String, req: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ep = resolve_workspace_endpoint(&project_root, None);
        send_ndjson_request(&ep.socket_path, &req)
    })
    .await
    .map_err(|e| format!("IPC 异步任务失败: {}", e))?
}

#[tauri::command]
async fn start_daemon(
    app: AppHandle,
    state: State<'_, ManagedDaemons>,
    project_root: String,
) -> Result<String, String> {
    let daemons = state.inner().clone();
    let res = tauri::async_runtime::spawn_blocking(move || ensure_daemon_started(&daemons, &project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))??;
    if res.contains("\"started\":true") {
        push_os_notification(
            &app,
            "Quiteer Loom 守护进程已启动",
            "后台影子工具链已就绪，宿主仓库保持严格只读。",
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
    let res = tauri::async_runtime::spawn_blocking(move || stop_managed_daemon(&daemons, &project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))??;
    push_os_notification(&app, "守护进程已停止", "后台影子监听已安全关闭。");
    Ok(res)
}

#[tauri::command]
async fn run_shadow_engine(project_root: String, action: String) -> Result<String, String> {
    if !matches!(action.as_str(), "run_shadow_build" | "start_shadow_dev" | "stop_shadow_dev" | "get_runtime_logs") {
        return Err("Unknown shadow engine action".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let ep = resolve_workspace_endpoint(&project_root, None);
        let req = format!(r#"{{"id":"desktop-engine","method":"{}"}}"#, action);
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &req, 310_000)
    }).await.map_err(|e| e.to_string())?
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
async fn start_feishu_qr_login(
    mode: Option<String>,
    app_id: Option<String>,
    app_secret: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::start_feishu_qr_login(mode, app_id, app_secret))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn logout_feishu_session() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::logout_feishu_session)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn pick_workspace_directory() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::pick_workspace_directory)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn read_workspaces_registry() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_tools::read_workspaces_registry)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))
}

#[tauri::command]
async fn write_workspaces_registry(json_str: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || setup_tools::write_workspaces_registry(&json_str))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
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
        setup_tools::write_agent_config_with_backup(&target_path, &content, &project_root)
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

#[tauri::command]
async fn scan_listening_ports() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(modules_ops::scan_listening_ports)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn kill_process(pid: u32) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || modules_ops::kill_process_by_pid(pid))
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
        modules_ops::sync_project_rules(&project_root, &content, targets)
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
    tauri::async_runtime::spawn_blocking(move || modules_ops::create_safety_snapshot(&project_root, &label))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn install_curated_skill(
    project_root: String,
    source: String,
    skill_flag: Option<String>,
    global_scope: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        modules_ops::install_curated_skill(&project_root, &source, skill_flag, global_scope)
    })
    .await
    .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn uninstall_skill(project_root: String, skill_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        modules_ops::uninstall_installed_skill(&project_root, &skill_name)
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
async fn query_tasks(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"list_tasks","params":{{"caller":"desktop"}}}}"#,
        escape_json_string(&next_id("tasks"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn query_task_packet(project_root: String, task_id: String, version: Option<u32>) -> Result<String, String> {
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
    ipc_call(project_root, req).await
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
) -> Result<String, String> {
    let daemons = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_daemon_started(&daemons, &project_root)?;
        let ep = resolve_workspace_endpoint(&project_root, None);
        let req = format!(
            r#"{{"id":{},"method":"pull_source","params":{{"query":{},"caller":"desktop"}}}}"#,
            escape_json_string(&next_id("source-pull")),
            escape_json_string(&alias)
        );
        shadow_core::ipc::send_ndjson_request_with_timeout(&ep.socket_path, &req, 65_000)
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
    let daemons = state.inner().clone();
    let root = project_root.clone();
    tauri::async_runtime::spawn_blocking(move || ensure_daemon_started(&daemons, &root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))??;
    let req = format!(
        r#"{{"id":{},"method":"save_source","params":{}}}"#,
        escape_json_string(&next_id("source-save")),
        source_json
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn remove_workspace_source(project_root: String, alias: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"delete_source","params":{{"alias":{}}}}}"#,
        escape_json_string(&next_id("source-del")),
        escape_json_string(&alias)
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn query_todos(project_root: String) -> Result<String, String> {
    let req = format!(
        r#"{{"id":{},"method":"list_todos","params":{{"status":"all","caller":"desktop"}}}}"#,
        escape_json_string(&next_id("todos"))
    );
    ipc_call(project_root, req).await
}

#[tauri::command]
async fn create_todo(
    project_root: String,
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
        r#"{{"id":{},"method":"add_todo","params":{{"title":{}{}{}{}{}}}}}"#,
        escape_json_string(&next_id("todo-add")),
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
    priority: Option<String>,
    status: Option<String>,
) -> Result<String, String> {
    let mut extra = String::new();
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
        r#"{{"id":{},"method":"delete_todo","params":{{"id":{}}}}}"#,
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
        r#"{{"id":{},"method":"manage_task_version","params":{{"taskId":{},"action":{}{}{}}}}}"#,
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
    tauri::async_runtime::spawn_blocking(move || modules_ops::list_safety_snapshots(&project_root))
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_get_all_settings() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(db::get_all_settings_json)
        .await
        .map_err(|e| format!("异步任务失败: {}", e))?
}

#[tauri::command]
async fn db_set_setting(key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::set_setting(&key, &value))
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
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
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
                    "open-ports" => {
                        show_and_focus_main(app);
                        let _ = app.emit("tray://navigate", "port-radar");
                    }
                    "open-setup" => {
                        show_and_focus_main(app);
                        let _ = app.emit("tray://navigate", "setup");
                    }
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
            // 仅主窗口关闭时缩进托盘；独立弹出子窗口正常关闭并触发回归主窗详情页
            if window.label() == "main" {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();

                let notify_state = window.state::<TrayNotifyState>();
                if !notify_state.close_hint_sent.swap(true, Ordering::SeqCst) {
                    push_os_notification(
                        window.app_handle(),
                        "Quiteer Loom 已驻留系统托盘",
                        "后台影子工具链仍在运行，左键点击托盘图标可随时唤出窗口。",
                    );
                }
            }
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_module_popout,
            dock_back_to_main,
            send_desktop_notification,
            update_tray_status,
            start_daemon,
            stop_daemon,
            run_shadow_engine,
            query_daemon_health,
            query_diagnostics,
            trigger_lint,
            query_telemetry,
            detect_installed_agents,
            detect_runtime_prereqs,
            run_startup_self_check,
            get_feishu_session_status,
            start_feishu_qr_login,
            logout_feishu_session,
            pick_workspace_directory,
            read_workspaces_registry,
            write_workspaces_registry,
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
        .run(tauri::generate_context!())
        .expect("error while running Quiteer Loom");
}
