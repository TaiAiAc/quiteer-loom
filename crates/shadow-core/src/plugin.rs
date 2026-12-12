//! Bounded execution for the native workspace plugins, including offline CLI calls.
use crate::workspace::{compute_project_hash, resolve_canonical_path, workspace_plugin_enabled};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

/// Drain both pipes while polling the process so a full stdout pipe cannot stall the deadline.
pub fn output(command: &mut Command, deadline: Instant) -> io::Result<Output> {
    if Instant::now() >= deadline {
        return Err(io::Error::new(io::ErrorKind::TimedOut, "PLUGIN_TIMEOUT"));
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    fn drain(
        mut pipe: impl Read + Send + 'static,
    ) -> std::sync::mpsc::Receiver<io::Result<Vec<u8>>> {
        let (tx, rx) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut data = Vec::new();
            let result = pipe.read_to_end(&mut data).map(|_| data);
            let _ = tx.send(result);
        });
        rx
    }
    let stdout = drain(child.stdout.take().unwrap());
    let stderr = drain(child.stderr.take().unwrap());
    let timeout = || io::Error::new(io::ErrorKind::TimedOut, "PLUGIN_TIMEOUT");
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(timeout());
        }
        thread::sleep(Duration::from_millis(10));
    };
    let remaining = || deadline.saturating_duration_since(Instant::now());
    Ok(Output {
        status,
        stdout: stdout.recv_timeout(remaining()).map_err(|_| timeout())??,
        stderr: stderr.recv_timeout(remaining()).map_err(|_| timeout())??,
    })
}

/// Both desktop and CLI can operate without a daemon. Keep the counter separate from
/// the daemon-owned enable/config JSON so native failures cannot overwrite a toggle.
pub fn run<T>(
    project: &Path,
    id: &str,
    task: impl FnOnce(Instant) -> Result<T, String>,
) -> Result<T, String> {
    if !matches!(id, "git-safety" | "port-radar") {
        return Err("INVALID_PLUGIN_REQUEST".into());
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .ok_or("PLUGIN_STORAGE_ERROR")?;
    let canonical = resolve_canonical_path(project);
    let dir = Path::new(&home)
        .join(".config/quiteer-loom/plugin-settings")
        .join(compute_project_hash(&canonical));
    if dir.starts_with(&canonical) || dir.ancestors().any(Path::is_symlink) {
        return Err("PLUGIN_STORAGE_UNSAFE".into());
    }
    let storage = |err: io::Error| format!("PLUGIN_STORAGE_ERROR: {err}");
    fs::create_dir_all(&dir).map_err(storage)?;
    let lock = dir.join(format!("{id}.native-lock"));
    let file = dir.join(format!("{id}.failures"));
    if lock.is_symlink() || file.is_symlink() || dir.join(format!("{id}.json")).is_symlink() {
        return Err("PLUGIN_STORAGE_UNSAFE".into());
    }
    let guard = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock)
        .map_err(storage)?;
    guard.try_lock().map_err(|_| "PLUGIN_BUSY")?;
    if !workspace_plugin_enabled(project, id) {
        return Err("PLUGIN_DISABLED".into());
    }
    let count = match fs::read_to_string(&file) {
        Ok(raw) => raw
            .trim()
            .parse::<u32>()
            .map_err(|_| "PLUGIN_STORAGE_ERROR")?,
        Err(err) if err.kind() == io::ErrorKind::NotFound => 0,
        Err(err) => return Err(storage(err)),
    };
    if count >= 3 {
        return Err(format!("PLUGIN_CIRCUIT_OPEN: loom plugin recover {id}"));
    }
    let result = task(Instant::now() + Duration::from_secs(30));
    let failures = if result.is_ok() { 0 } else { count + 1 };
    if failures != count {
        let tmp = file.with_extension(format!("{}.tmp", std::process::id()));
        let mut out = File::create_new(&tmp).map_err(storage)?;
        let publish = write!(out, "{failures}").and_then(|_| {
            drop(out);
            fs::rename(&tmp, &file)
        });
        if let Err(err) = publish {
            let _ = fs::remove_file(tmp);
            return Err(storage(err));
        }
    }
    result
}
