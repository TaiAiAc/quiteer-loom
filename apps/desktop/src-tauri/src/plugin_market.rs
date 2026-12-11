use crate::daemon_manager::{ensure_daemon_started, existing_project, ManagedDaemons};
use serde_json::{json, Value};
use shadow_core::ipc::send_ndjson_request_with_timeout;
use shadow_core::workspace::resolve_workspace_endpoint;
use tauri::State;

fn unavailable() -> Value {
    json!({
        "ok": false,
        "code": "PLUGIN_RUNTIME_UNAVAILABLE",
        "message": "Plugin runtime is unavailable.",
        "incomplete": true
    })
}

fn decode_reply(raw: &str) -> Value {
    let reply: Value = match serde_json::from_str(raw) {
        Ok(reply) => reply,
        Err(_) => return unavailable(),
    };
    if reply["ok"] == true {
        if let Some(result) = reply.get("result") {
            if result["ok"].is_boolean() {
                return result.clone();
            }
        }
    }
    unavailable()
}

async fn call(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    command: &str,
    mut args: Value,
) -> Value {
    let state = state.inner().clone();
    args["command"] = json!(command);
    let request = json!({
        "id": crate::next_id("plugin"),
        "method": "plugin_command",
        "params": args,
    });
    tauri::async_runtime::spawn_blocking(move || {
        if existing_project(&project_root).is_err() {
            return json!({
                "ok": false, "code": "INVALID_PLUGIN_REQUEST",
                "message": "Project directory does not exist.", "incomplete": true
            });
        }
        if ensure_daemon_started(&state, &project_root, false).is_err() {
            return unavailable();
        }
        let endpoint = resolve_workspace_endpoint(&project_root, None);
        send_ndjson_request_with_timeout(&endpoint.socket_path, &request.to_string(), 310_000)
            .map(|raw| decode_reply(&raw))
            .unwrap_or_else(|_| unavailable())
    })
    .await
    .unwrap_or_else(|_| unavailable())
}

#[tauri::command]
pub async fn plugin_list(state: State<'_, ManagedDaemons>, project_root: String) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_list", json!({})).await)
}

#[tauri::command]
pub async fn plugin_status(state: State<'_, ManagedDaemons>, project_root: String) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_status", json!({})).await)
}

#[tauri::command]
pub async fn plugin_doctor(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_doctor", json!({ "id": id })).await)
}

#[tauri::command]
pub async fn plugin_enable(
    switch_conflicts: Option<bool>,
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_enable", json!({ "id": id, "switchConflicts": switch_conflicts.unwrap_or(false) })).await)
}

#[tauri::command]
pub async fn plugin_disable(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_disable", json!({ "id": id })).await)
}

#[tauri::command]
pub async fn plugin_config_get(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_config_get", json!({ "id": id })).await)
}

#[tauri::command]
pub async fn plugin_cache_clear(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_cache_clear", json!({ "id": id })).await)
}

#[tauri::command]
pub async fn plugin_restart(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_restart", json!({ "id": id })).await)
}

#[tauri::command]
pub async fn plugin_recover(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_recover", json!({ "id": id })).await)
}

#[tauri::command]
pub async fn plugin_config_set(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
    key: String,
    value: Value,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_config_set", json!({ "id": id, "key": key, "value": value })).await)
}

#[tauri::command]
pub async fn plugin_logs(
    state: State<'_, ManagedDaemons>,
    project_root: String,
    id: String,
    tail: Option<Value>,
) -> Result<Value, Value> {
    let mut args = json!({ "id": id });
    if let Some(tail) = tail {
        args["tail"] = json!(tail);
    }
    Ok(call(state, project_root, "plugin_logs", args).await)
}

#[tauri::command]
pub async fn plugin_sentry(
    state: State<'_, ManagedDaemons>, project_root: String, action: String, input: Option<Value>,
) -> Result<Value, Value> {
    Ok(call(state, project_root, "plugin_sentry", json!({
        "id": "sentry-observability", "action": action, "input": input.unwrap_or(json!({})), "caller": "desktop"
    })).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_identical_success_and_failure_envelopes() {
        for result in [
            json!({ "ok": true, "result": [] }),
            json!({ "ok": false, "code": "PLUGIN_CIRCUIT_OPEN", "message": "Open", "incomplete": true }),
        ] {
            let raw = json!({ "id": "1", "ok": true, "result": result }).to_string();
            assert_eq!(decode_reply(&raw), result);
        }
        assert_eq!(decode_reply("{}"), unavailable());
        assert_eq!(decode_reply("not-json"), unavailable());
    }
}
