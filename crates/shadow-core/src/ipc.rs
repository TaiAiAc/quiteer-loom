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
    _timeout_ms: u64,
) -> Result<String, String> {
    use std::fs::OpenOptions;

    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .open(socket_path)
        .map_err(|e| format!("Failed to open named pipe {}: {}", socket_path, e))?;

    pipe.write_all(request_json.as_bytes())
        .and_then(|_| pipe.write_all(b"\n"))
        .and_then(|_| pipe.flush())
        .map_err(|e| format!("IPC pipe write failed: {}", e))?;

    let mut reader = BufReader::new(pipe);
    let mut response_line = String::new();
    let n = reader
        .read_line(&mut response_line)
        .map_err(|e| format!("IPC pipe read failed: {}", e))?;

    if n == 0 {
        return Err("Daemon closed named pipe without response".to_string());
    }
    Ok(response_line.trim().to_string())
}
