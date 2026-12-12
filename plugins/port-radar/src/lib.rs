use shadow_core::json::escape_json_string;
use shadow_core::plugin::output;
use std::process::{Command, Output};
use std::time::Instant;

/// 1. 端口与僵尸进程雷达：扫描当前监听的开发端口
pub fn scan_listening_ports(deadline: Instant) -> Result<String, String> {
    let mut entries = Vec::new();

    #[cfg(not(windows))]
    {
        let output = listening_ports(deadline)?;
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 9 {
                continue;
            }
            let command = cols[0];
            let Ok(pid) = cols[1].parse::<u32>() else {
                continue;
            };
            let addr = cols[cols.len() - 2];
            if let Some(port) = addr.rsplit(':').next().and_then(|p| p.parse::<u16>().ok()) {
                entries.push(format!(
                    r#"{{"command":{},"pid":{},"port":{},"address":{}}}"#,
                    escape_json_string(command),
                    pid,
                    port,
                    escape_json_string(addr)
                ));
            }
        }
    }

    #[cfg(windows)]
    {
        use std::collections::{HashMap, HashSet};
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let mut pid_names: HashMap<u32, String> = HashMap::new();
        if let Ok(tl) = output(
            Command::new("tasklist")
                .args(["/FO", "CSV", "/NH"])
                .creation_flags(CREATE_NO_WINDOW),
            deadline,
        ) {
            let tl_text = String::from_utf8_lossy(&tl.stdout);
            for line in tl_text.lines() {
                // CSV format: "image.exe","1234","Console","1","12,345 K"
                let parts: Vec<&str> = line.split("\",\"").collect();
                if parts.len() >= 2 {
                    let name = parts[0].trim_start_matches('"').trim();
                    let pid_str = parts[1].trim_matches('"').trim();
                    if let Ok(pid_num) = pid_str.parse::<u32>() {
                        if !name.is_empty() {
                            pid_names.insert(pid_num, name.to_string());
                        }
                    }
                }
            }
        }

        let output = listening_ports(deadline)?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut seen: HashSet<(&str, u32)> = HashSet::new();
        let mut parsed_rows: Vec<(u32, u32, String, String)> = Vec::new();

        for line in text.lines() {
            if !line.contains("LISTENING") {
                continue;
            }
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 5 {
                continue;
            }
            let addr = cols[1];
            let pid_num = match cols[4].parse::<u32>() {
                Ok(n) => n,
                Err(_) => continue,
            };
            let port_num = match addr.rsplit(':').next().and_then(|p| p.parse::<u32>().ok()) {
                Some(n) => n,
                None => continue,
            };
            if !seen.insert((addr, pid_num)) {
                continue;
            }
            let cmd_name = pid_names.get(&pid_num).cloned().unwrap_or_else(|| {
                if pid_num == 4 {
                    "System".to_string()
                } else {
                    "unknown".to_string()
                }
            });
            parsed_rows.push((port_num, pid_num, cmd_name, addr.to_string()));
        }

        parsed_rows.sort_by_key(|(port, pid, _, _)| (*port, *pid));
        for (port_num, pid_num, cmd_name, addr) in parsed_rows {
            entries.push(format!(
                r#"{{"command":{},"pid":{},"port":{},"address":{}}}"#,
                escape_json_string(&cmd_name),
                pid_num,
                port_num,
                escape_json_string(&addr)
            ));
        }
    }

    Ok(format!("[{}]", entries.join(",")))
}

pub fn kill_process_by_pid(pid: u32, deadline: Instant) -> Result<(), String> {
    if pid <= 1
        || pid == std::process::id()
        || (!cfg!(windows) && pid > i32::MAX as u32)
        || (cfg!(windows) && pid == 4)
    {
        return Err(format!("PID {pid} 受保护或无效"));
    }
    #[cfg(not(windows))]
    let status = output(
        Command::new("kill").args(["-TERM", &pid.to_string()]),
        deadline,
    )
    .map(|out| out.status)
    .map_err(|e| format!("终止进程失败: {}", e))?;

    #[cfg(windows)]
    let status = output(
        Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]),
        deadline,
    )
    .map(|out| out.status)
    .map_err(|e| format!("终止进程失败: {}", e))?;

    if status.success() {
        Ok(())
    } else {
        Err(format!("未能终止 PID {}（可能权限不足或进程已退出）", pid))
    }
}

pub fn raw_listening_ports(deadline: Instant) -> Result<String, String> {
    listening_ports(deadline).map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn listening_ports(deadline: Instant) -> Result<Output, String> {
    #[cfg(not(windows))]
    let (tool, result) = (
        "lsof",
        output(
            Command::new("lsof").args(["-nP", "-iTCP", "-sTCP:LISTEN"]),
            deadline,
        ),
    );
    #[cfg(windows)]
    let (tool, result) = {
        use std::os::windows::process::CommandExt;
        (
            "netstat",
            output(
                Command::new("netstat")
                    .args(["-ano", "-p", "TCP"])
                    .creation_flags(0x08000000),
                deadline,
            ),
        )
    };
    let output = result.map_err(|err| format!("{tool} 端口查询失败: {err}"))?;
    let empty = !cfg!(windows)
        && output.status.code() == Some(1)
        && output.stdout.is_empty()
        && output.stderr.is_empty();
    if !output.status.success() && !empty {
        return Err(format!(
            "{tool} 端口查询失败 ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_process_and_own_ids_without_signaling() {
        for pid in [0, 1, std::process::id()] {
            assert!(kill_process_by_pid(pid, Instant::now())
                .unwrap_err()
                .contains("受保护或无效"));
        }
    }
}
