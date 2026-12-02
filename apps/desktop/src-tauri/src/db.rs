use rusqlite::{params, Connection};
use shadow_core::json::{escape_json_string, parse_json, JsonValue};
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

pub fn db_file_path() -> PathBuf {
    home_dir().join(".config").join("quiteer-loom").join("quiteer.db")
}

fn now_iso_secs() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}

pub fn open_db_at(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建数据库目录失败: {}", e))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("打开 SQLite 失败: {}", e))?;
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    let _ = conn.pragma_update(None, "busy_timeout", 3000);
    init_schema(&conn)?;
    Ok(conn)
}

pub fn open_db() -> Result<Connection, String> {
    open_db_at(&db_file_path())
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspaces (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            primary_path TEXT NOT NULL,
            folders_json TEXT NOT NULL,
            sources_json TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS telemetry_events (
            id TEXT PRIMARY KEY,
            project_root TEXT NOT NULL,
            timestamp TEXT NOT NULL,
            caller TEXT NOT NULL,
            tool TEXT NOT NULL,
            files_json TEXT NOT NULL,
            duration_ms INTEGER NOT NULL,
            status TEXT NOT NULL,
            error_count INTEGER NOT NULL,
            warning_count INTEGER NOT NULL,
            estimated_tokens_saved INTEGER NOT NULL,
            note TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_events(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_telemetry_proj ON telemetry_events(project_root, timestamp DESC);

        CREATE TABLE IF NOT EXISTS runtime_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_root TEXT NOT NULL,
            level TEXT NOT NULL,
            source TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_runtime_logs_proj ON runtime_logs(project_root, id DESC);

        CREATE TABLE IF NOT EXISTS todos (
            project_root TEXT NOT NULL,
            id TEXT NOT NULL,
            title TEXT NOT NULL,
            note TEXT,
            content_html TEXT,
            priority TEXT NOT NULL,
            status TEXT NOT NULL,
            attachments_json TEXT,
            created_at TEXT NOT NULL,
            completed_at TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_root, id)
        );
        "#,
    )
    .map_err(|e| format!("初始化 SQLite 表结构失败: {}", e))
}

pub fn get_setting(key: &str) -> Result<Option<String>, String> {
    let conn = open_db()?;
    let mut stmt = conn
        .prepare("SELECT value FROM app_settings WHERE key = ?1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![key]).map_err(|e| e.to_string())?;
    if let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let val: String = row.get(0).map_err(|e| e.to_string())?;
        return Ok(Some(val));
    }
    Ok(None)
}

pub fn set_setting(key: &str, value: &str) -> Result<(), String> {
    let conn = open_db()?;
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_iso_secs()],
    )
    .map_err(|e| format!("写入设置失败: {}", e))?;
    Ok(())
}

pub fn get_all_settings_json() -> Result<String, String> {
    let conn = open_db()?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM app_settings")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut pairs = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let k: String = row.get(0).map_err(|e| e.to_string())?;
        let v: String = row.get(1).map_err(|e| e.to_string())?;
        pairs.push(format!("{}:{}", escape_json_string(&k), escape_json_string(&v)));
    }
    Ok(format!("{{{}}}", pairs.join(",")))
}

/// 将 workspaces JSON 数组同步写入 SQLite `workspaces` 表
pub fn sync_workspaces_json(json_str: &str) -> Result<(), String> {
    let parsed = parse_json(json_str).map_err(|e| format!("解析工作区 JSON 失败: {}", e))?;
    let items = match parsed {
        JsonValue::Array(arr) => arr,
        _ => return Err("workspaces JSON 必须是数组".to_string()),
    };
    let mut conn = open_db()?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM workspaces", []).map_err(|e| e.to_string())?;
    let ts = now_iso_secs();
    for (idx, item) in items.iter().enumerate() {
        let id = item.get("id").and_then(JsonValue::as_str).unwrap_or("");
        let name = item.get("name").and_then(JsonValue::as_str).unwrap_or("");
        let path = item.get("path").and_then(JsonValue::as_str).unwrap_or("");
        if id.is_empty() || path.is_empty() {
            continue;
        }
        let folders_vec: Vec<String> = item
            .get("folders")
            .and_then(JsonValue::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(JsonValue::as_str)
                    .map(|s| escape_json_string(s))
                    .collect()
            })
            .unwrap_or_else(|| vec![escape_json_string(path)]);
        let folders_json = format!("[{}]", folders_vec.join(","));

        let sources_json = serialize_json_value(
            item.get("sources").unwrap_or(&JsonValue::Array(Vec::new())),
        );

        tx.execute(
            "INSERT INTO workspaces (id, name, primary_path, folders_json, sources_json, sort_order, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, name, path, folders_json, sources_json, idx as i64, ts],
        )
        .map_err(|e| format!("写入工作区到 SQLite 失败: {}", e))?;
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn load_workspaces_json() -> Result<String, String> {
    let conn = open_db()?;
    let mut stmt = conn
        .prepare("SELECT id, name, primary_path, folders_json, sources_json FROM workspaces ORDER BY sort_order ASC")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let name: String = row.get(1).map_err(|e| e.to_string())?;
        let path: String = row.get(2).map_err(|e| e.to_string())?;
        let folders_json: String = row.get(3).map_err(|e| e.to_string())?;
        let sources_json: String = row.get(4).map_err(|e| e.to_string())?;
        out.push(format!(
            r#"{{"id":{},"name":{},"path":{},"folders":{},"sources":{}}}"#,
            escape_json_string(&id),
            escape_json_string(&name),
            escape_json_string(&path),
            folders_json,
            sources_json
        ));
    }
    Ok(format!("[{}]", out.join(",")))
}

/// 批量持久化 AI 调用轨迹事件（按 id 去重，保留历史记录）
pub fn upsert_telemetry_events_json(project_root: &str, events_json: &str) -> Result<usize, String> {
    let parsed = parse_json(events_json).map_err(|e| format!("解析轨迹 JSON 失败: {}", e))?;
    let items = match parsed {
        JsonValue::Array(arr) => arr,
        _ => return Ok(0),
    };
    let mut conn = open_db()?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut count = 0usize;
    for ev in items {
        let id = ev.get("id").and_then(JsonValue::as_str).unwrap_or("");
        if id.is_empty() {
            continue;
        }
        let ts = ev.get("timestamp").and_then(JsonValue::as_str).unwrap_or("");
        let caller = ev.get("caller").and_then(JsonValue::as_str).unwrap_or("unknown");
        let tool = ev.get("tool").and_then(JsonValue::as_str).unwrap_or("");
        let files_json = serialize_json_value(ev.get("files").unwrap_or(&JsonValue::Array(Vec::new())));
        let duration_ms = ev.get("durationMs").and_then(JsonValue::as_u64).unwrap_or(0) as i64;
        let status = ev.get("status").and_then(JsonValue::as_str).unwrap_or("ok");
        let error_count = ev.get("errorCount").and_then(JsonValue::as_u64).unwrap_or(0) as i64;
        let warning_count = ev.get("warningCount").and_then(JsonValue::as_u64).unwrap_or(0) as i64;
        let saved_tokens = ev.get("estimatedTokensSaved").and_then(JsonValue::as_u64).unwrap_or(0) as i64;
        let note = ev.get("note").and_then(JsonValue::as_str);

        tx.execute(
            "INSERT INTO telemetry_events (id, project_root, timestamp, caller, tool, files_json, duration_ms, status, error_count, warning_count, estimated_tokens_saved, note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
               duration_ms = excluded.duration_ms,
               status = excluded.status,
               error_count = excluded.error_count,
               warning_count = excluded.warning_count,
               estimated_tokens_saved = excluded.estimated_tokens_saved,
               note = excluded.note",
            params![id, project_root, ts, caller, tool, files_json, duration_ms, status, error_count, warning_count, saved_tokens, note],
        )
        .map_err(|e| format!("写入轨迹事件失败: {}", e))?;
        count += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(count)
}

pub fn query_telemetry_history_json(project_root: Option<&str>, limit: usize) -> Result<String, String> {
    let conn = open_db()?;
    let cap = limit.clamp(1, 500) as i64;
    let mut items = Vec::new();
    let sql = if project_root.is_some_and(|s| !s.trim().is_empty()) {
        "SELECT id, project_root, timestamp, caller, tool, files_json, duration_ms, status, error_count, warning_count, estimated_tokens_saved, note
         FROM telemetry_events WHERE project_root = ?1 ORDER BY timestamp DESC LIMIT ?2"
    } else {
        "SELECT id, project_root, timestamp, caller, tool, files_json, duration_ms, status, error_count, warning_count, estimated_tokens_saved, note
         FROM telemetry_events ORDER BY timestamp DESC LIMIT ?1"
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = if let Some(root) = project_root.filter(|s| !s.trim().is_empty()) {
        stmt.query(params![root, cap]).map_err(|e| e.to_string())?
    } else {
        stmt.query(params![cap]).map_err(|e| e.to_string())?
    };

    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let id: String = row.get(0).map_err(|e| e.to_string())?;
        let root: String = row.get(1).map_err(|e| e.to_string())?;
        let ts: String = row.get(2).map_err(|e| e.to_string())?;
        let caller: String = row.get(3).map_err(|e| e.to_string())?;
        let tool: String = row.get(4).map_err(|e| e.to_string())?;
        let files_json: String = row.get(5).map_err(|e| e.to_string())?;
        let dur: i64 = row.get(6).map_err(|e| e.to_string())?;
        let status: String = row.get(7).map_err(|e| e.to_string())?;
        let errs: i64 = row.get(8).map_err(|e| e.to_string())?;
        let warns: i64 = row.get(9).map_err(|e| e.to_string())?;
        let saved: i64 = row.get(10).map_err(|e| e.to_string())?;
        let note: Option<String> = row.get(11).map_err(|e| e.to_string())?;
        let note_json = note.map(|n| escape_json_string(&n)).unwrap_or_else(|| "null".to_string());
        items.push(format!(
            r#"{{"id":{},"projectRoot":{},"timestamp":{},"caller":{},"tool":{},"files":{},"durationMs":{},"status":{},"errorCount":{},"warningCount":{},"estimatedTokensSaved":{},"note":{}}}"#,
            escape_json_string(&id),
            escape_json_string(&root),
            escape_json_string(&ts),
            escape_json_string(&caller),
            escape_json_string(&tool),
            files_json,
            dur,
            escape_json_string(&status),
            errs,
            warns,
            saved,
            note_json
        ));
    }
    Ok(format!("[{}]", items.join(",")))
}

pub fn append_runtime_log(project_root: &str, level: &str, source: &str, message: &str) -> Result<(), String> {
    let conn = open_db()?;
    conn.execute(
        "INSERT INTO runtime_logs (project_root, level, source, message, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![project_root, level, source, message, now_iso_secs()],
    )
    .map_err(|e| format!("写入运行日志失败: {}", e))?;
    Ok(())
}

pub fn sync_todos_json(project_root: &str, todos_json: &str) -> Result<(), String> {
    let parsed = parse_json(todos_json).map_err(|e| format!("解析待办 JSON 失败: {}", e))?;
    let items = match parsed {
        JsonValue::Array(arr) => arr,
        _ => return Ok(()),
    };
    let mut conn = open_db()?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM todos WHERE project_root = ?1", params![project_root])
        .map_err(|e| e.to_string())?;
    let ts = now_iso_secs();
    for t in items {
        let id = t.get("id").and_then(JsonValue::as_str).unwrap_or("");
        let title = t.get("title").and_then(JsonValue::as_str).unwrap_or("");
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let note = t.get("note").and_then(JsonValue::as_str);
        let content_html = t.get("contentHtml").and_then(JsonValue::as_str);
        let priority = t.get("priority").and_then(JsonValue::as_str).unwrap_or("normal");
        let status = t.get("status").and_then(JsonValue::as_str).unwrap_or("pending");
        let atts_json = t.get("attachments").map(serialize_json_value);
        let created_at = t.get("createdAt").and_then(JsonValue::as_str).unwrap_or("");
        let completed_at = t.get("completedAt").and_then(JsonValue::as_str);
        tx.execute(
            "INSERT INTO todos (project_root, id, title, note, content_html, priority, status, attachments_json, created_at, completed_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![project_root, id, title, note, content_html, priority, status, atts_json, created_at, completed_at, ts],
        )
        .map_err(|e| format!("同步待办到 SQLite 失败: {}", e))?;
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn get_db_stats_json() -> Result<String, String> {
    let path = db_file_path();
    let conn = open_db_at(&path)?;
    let count_of = |table: &str| -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
            .unwrap_or(0)
    };
    let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(format!(
        r#"{{"path":{},"sizeBytes":{},"settingsCount":{},"workspacesCount":{},"telemetryCount":{},"runtimeLogsCount":{},"todosCount":{}}}"#,
        escape_json_string(&path.to_string_lossy()),
        size_bytes,
        count_of("app_settings"),
        count_of("workspaces"),
        count_of("telemetry_events"),
        count_of("runtime_logs"),
        count_of("todos"),
    ))
}

fn serialize_json_value(val: &JsonValue) -> String {
    match val {
        JsonValue::Null => "null".to_string(),
        JsonValue::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        JsonValue::Number(n) => {
            if n.fract() == 0.0 {
                format!("{}", *n as i64)
            } else {
                format!("{}", n)
            }
        }
        JsonValue::String(s) => escape_json_string(s),
        JsonValue::Array(arr) => {
            let items: Vec<String> = arr.iter().map(serialize_json_value).collect();
            format!("[{}]", items.join(","))
        }
        JsonValue::Object(map) => {
            let pairs: Vec<String> = map
                .iter()
                .map(|(k, v)| format!("{}:{}", escape_json_string(k), serialize_json_value(v)))
                .collect();
            format!("{{{}}}", pairs.join(","))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_schema_and_roundtrip_work() {
        let tmp = env::temp_dir().join(format!("quiteer-db-test-{}.db", now_iso_secs()));
        let conn = open_db_at(&tmp).expect("open temp db");
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
            params!["theme", "dark", "1"],
        )
        .expect("insert setting");
        let val: String = conn
            .query_row("SELECT value FROM app_settings WHERE key = 'theme'", [], |r| r.get(0))
            .expect("query setting");
        assert_eq!(val, "dark");
        drop(conn);
        let _ = fs::remove_file(&tmp);
    }
}
