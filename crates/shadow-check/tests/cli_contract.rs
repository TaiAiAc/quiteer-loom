use shadow_core::json::parse_json;
use std::{
    fs,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

#[test]
fn version_help_offline_and_removed_commands_work_without_a_daemon() {
    let root = std::env::temp_dir().join(format!(
        "loom-cli-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let host = root.join("host");
    fs::create_dir_all(&host).unwrap();
    fs::write(host.join("source.ts"), "export const x=1").unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_shadow-check"))
            .args(args)
            .current_dir(&host)
            .env("HOME", &root)
            .env("USERPROFILE", &root)
            .env("SHADOW_TOOLCHAIN_CACHE_DIR", root.join("cache"))
            .output()
            .unwrap()
    };
    for command in [vec!["worktrees"], vec!["snapshot", "list"]] {
        let result = run(&command);
        assert!(!result.status.success());
        assert!(!result.stderr.is_empty());
        assert!(result.stdout.is_empty());
    }
    let blocked = root.join("not-a-directory");
    fs::write(&blocked, b"unchanged").unwrap();
    let selected = blocked.join("cache");
    let result = run(&["doctor", "--cache-dir", selected.to_str().unwrap(), "--json"]);
    let report = parse_json(std::str::from_utf8(&result.stdout).unwrap()).unwrap();
    assert_eq!(report.get("cacheWritable").unwrap().as_bool(), Some(false));
    assert_eq!(report.get("cacheDir").unwrap().as_str(), selected.to_str());
    let result = run(&["doctor", "--json"]);
    let report = parse_json(std::str::from_utf8(&result.stdout).unwrap()).unwrap();
    assert_eq!(report.get("cacheWritable").unwrap().as_bool(), Some(true));
    let result = Command::new(env!("CARGO_BIN_EXE_shadow-check")).args(["ports", "list", "--json"])
        .env("PATH", &blocked).output().unwrap();
    // Windows may find netstat in the Windows system directory independently of PATH.
    if !cfg!(windows) {
        assert!(!result.status.success());
        let error = parse_json(std::str::from_utf8(&result.stdout).unwrap()).unwrap();
        assert_eq!(error.get("ok").unwrap().as_bool(), Some(false));
        assert!(error.get("error").unwrap().as_str().unwrap().contains("lsof"));
    }
    for spelling in ["version", "-V", "--version"] {
        let result = run(&[spelling]);
        assert!(result.status.success());
        assert_eq!(
            String::from_utf8(result.stdout).unwrap().trim(),
            format!("shadow-check {}", env!("CARGO_PKG_VERSION"))
        );
    }
    let help = String::from_utf8(run(&["ports", "--help"]).stdout).unwrap();
    assert!(help.contains("ports [list|kill"));
    assert!(!help.contains("shadow-check setup"));
    assert_eq!(run(&["help", "ports"]).stdout, help.as_bytes());
    for cmd in ["foobarbaz", "logs"] {
        assert!(!run(&[cmd]).status.success());
    }
    for cmd in [
        vec!["fmt", "--check", "source.ts"],
        vec!["dev", "start"],
        vec!["dev", "logs"],
        vec!["build"],
    ] {
        let result = run(&cmd);
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains("removed"));
    }
    for args in [["add", "offline"], ["done", "T-01"], ["rm", "T-01"]] {
        let result = run(&["todo", args[0], args[1]]);
        assert_eq!(result.status.code(), Some(1));
        assert!(String::from_utf8_lossy(&result.stderr).contains("Todo write unconfirmed"));
        let json = run(&["todo", args[0], args[1], "--json"]);
        assert_eq!(json.status.code(), Some(1));
        let payload = parse_json(std::str::from_utf8(&json.stdout).unwrap()).unwrap();
        assert_eq!(payload.get("ok").unwrap().as_bool(), Some(false));
    }
    for args in [
        vec!["sources", "add", "api-doc", "api", "https://example.org/api", "--json"],
        vec!["sources", "rm", "api", "--json"],
        vec!["locks", "unlock", "source.ts", "--json"],
        vec!["snapshot", "offline", "--json"],
    ] {
        let result = run(&args);
        assert_eq!(result.status.code(), Some(1), "{args:?}");
        let payload = parse_json(std::str::from_utf8(&result.stdout).unwrap()).unwrap();
        assert_eq!(payload.get("ok").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(
            payload.get("error").and_then(|e| e.get("code")).and_then(|v| v.as_str()),
            Some("WRITE_UNCONFIRMED")
        );
    }
    let hook = run(&["source.ts", "--fresh"]);
    assert!(hook.status.success());
    assert!(String::from_utf8_lossy(&hook.stderr).contains("skipped diagnostics"));
    let text = run(&["impact", "source.ts"]);
    assert_eq!(text.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&text.stderr).contains("无法查询文件影响范围"));
    for args in [&["overlaps", "--json"][..], &["status", "--json"], &["impact", "source.ts", "--json"]] {
        let result = run(args);
        assert!(!result.status.success());
        let payload = parse_json(std::str::from_utf8(&result.stdout).unwrap()).unwrap();
        assert_eq!(payload.get("ok").unwrap().as_bool(), Some(false));
        assert_eq!(payload.get("error").unwrap().get("code").unwrap().as_str(), Some("OFFLINE"));
    }
    assert_eq!(
        fs::read_to_string(host.join("source.ts")).unwrap(),
        "export const x=1"
    );
    assert_eq!(fs::read_dir(&host).unwrap().count(), 1);
    fs::remove_dir_all(root).unwrap();
}
