//! 跨平台 NDJSON IPC 客户端（Unix Domain Socket / Windows Named Pipe）。

use std::io::{BufRead, BufReader, Write};
use std::time::Duration;

const DEFAULT_TIMEOUT_MS: u64 = 1500;

pub fn send_ndjson_request(socket_path: &str, request_json: &str) -> Result<String, String> {
    send_ndjson_request_with_timeout(socket_path, request_json, DEFAULT_TIMEOUT_MS)
}

#[cfg(unix)]
pub fn send_ndjson_request_with_timeout(
    socket_path: &str,
    request_json: &str,
    timeout_ms: u64,
) -> Result<String, String> {
    use std::os::unix::net::UnixStream;

    let mut stream = UnixStream::connect(socket_path)
        .map_err(|e| format!("Failed to connect to {}: {}", socket_path, e))?;

    let timeout = Some(Duration::from_millis(timeout_ms));
    let _ = stream.set_read_timeout(timeout);
    let _ = stream.set_write_timeout(timeout);

    stream
        .write_all(request_json.as_bytes())
        .and_then(|_| stream.write_all(b"\n"))
        .and_then(|_| stream.flush())
        .map_err(|e| format!("IPC write failed: {}", e))?;

    let mut reader = BufReader::new(stream);
    let mut response_line = String::new();
    let n = reader
        .read_line(&mut response_line)
        .map_err(|e| format!("IPC read failed: {}", e))?;

    if n == 0 {
        return Err("Daemon closed IPC connection without response".to_string());
    }
    Ok(response_line.trim().to_string())
}

#[cfg(windows)]
pub fn send_ndjson_request_with_timeout(
    socket_path: &str,
    request_json: &str,
    timeout_ms: u64,
) -> Result<String, String> {
    use std::ffi::{c_void, OsStr};
    use std::fs::OpenOptions;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Instant;

    const ERROR_PIPE_BUSY: i32 = 231;

    #[link(name = "kernel32")]
    extern "system" {
        fn WaitNamedPipeW(lpNamedPipeName: *const u16, nTimeOut: u32) -> i32;
        fn CancelIoEx(hFile: *mut c_void, lpOverlapped: *mut c_void) -> i32;
    }

    struct HandleGuard(Arc<Mutex<Option<usize>>>);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if let Ok(mut slot) = self.0.lock() {
                *slot = None;
            }
        }
    }

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(100));
    let wide_path: Vec<u16> = OsStr::new(socket_path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let pipe = loop {
        match OpenOptions::new().read(true).write(true).open(socket_path) {
            Ok(f) => break f,
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(format!(
                        "Timed out waiting for busy named pipe {}",
                        socket_path
                    ));
                }
                let wait_ms = (remaining.as_millis().min(200) as u32).max(1);
                unsafe {
                    WaitNamedPipeW(wide_path.as_ptr(), wait_ms);
                }
            }
            Err(e) => {
                return Err(format!("Failed to open named pipe {}: {}", socket_path, e));
            }
        }
    };

    let raw_handle = pipe.as_raw_handle() as usize;
    let handle_slot = Arc::new(Mutex::new(Some(raw_handle)));
    let handle_slot_worker = Arc::clone(&handle_slot);
    let req_owned = request_json.to_string();
    let (tx, rx) = mpsc::channel::<Result<String, String>>();

    std::thread::spawn(move || {
        // Declare `pipe` BEFORE `_guard` so `_guard` drops first (clearing the handle
        // slot under lock) before `pipe` drops and closes the underlying OS handle.
        let mut pipe = pipe;
        let _guard = HandleGuard(handle_slot_worker);

        let res = (|| -> Result<String, String> {
            pipe.write_all(req_owned.as_bytes())
                .and_then(|_| pipe.write_all(b"\n"))
                .and_then(|_| pipe.flush())
                .map_err(|e| format!("IPC pipe write failed: {}", e))?;

            let mut reader = BufReader::new(&mut pipe);
            let mut response_line = String::new();
            let n = reader
                .read_line(&mut response_line)
                .map_err(|e| format!("IPC pipe read failed: {}", e))?;

            if n == 0 {
                return Err("Daemon closed named pipe without response".to_string());
            }
            Ok(response_line.trim().to_string())
        })();

        let _ = tx.send(res);
    });

    let remaining = deadline.saturating_duration_since(Instant::now());
    match rx.recv_timeout(remaining) {
        Ok(res) => res,
        Err(_) => {
            if let Ok(slot) = handle_slot.lock() {
                if let Some(raw) = *slot {
                    unsafe {
                        CancelIoEx(raw as *mut c_void, std::ptr::null_mut());
                    }
                }
            }
            Err(format!("IPC named pipe request timed out after {}ms", timeout_ms))
        }
    }
}
