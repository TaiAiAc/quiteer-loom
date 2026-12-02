use crate::json::escape_json_string as quote;
use std::{env, fs, io::Write, path::Path, sync::atomic::{AtomicU64, Ordering}, time::{SystemTime, UNIX_EPOCH}};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);
fn now() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() }

fn publish(file: &Path, json: &str) -> Result<(), String> {
    let temp = file.with_extension("tmp");
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| -> std::io::Result<()> {
        let mut out = options.open(&temp)?;
        out.write_all(json.as_bytes())?;
        out.sync_all()?;
        drop(out);
        fs::rename(&temp, file)
    })();
    if result.is_err() { let _ = fs::remove_file(temp); }
    result.map_err(|e| format!("保存操作记录失败: {}", e))
}

pub fn tracked<T>(caller: &str, action: &str, project: &str, target: &str, run: impl FnOnce() -> Result<T,String>) -> Result<T,String> {
    let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).ok_or("找不到用户目录")?;
    let dir = Path::new(&home).join(".config/quiteer-loom/operation-history");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let at = now();
    let pid = std::process::id();
    let id = format!("{}-{}-{}", at, pid, SEQUENCE.fetch_add(1, Ordering::Relaxed));
    let file = dir.join(format!("{}.json", id));
    let record = |status: &str, finished: Option<u128>| format!(
        r#"{{"id":{},"caller":{},"at":{},"pid":{},"project":{},"action":{},"target":{},"status":{},"finished":{}}}"#,
        quote(&id), quote(caller), at, pid, quote(project), quote(action), quote(target), quote(status),
        finished.map(|n| n.to_string()).unwrap_or_else(|| "null".into()));
    publish(&file, &record("pending", None))?;
    let result = run();
    publish(&file, &record(if result.is_ok() { "success" } else { "failed" }, Some(now())))?;
    result
}
