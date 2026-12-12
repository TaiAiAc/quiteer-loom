mod admin_ops;
mod config_merge;
mod repo_map;

use shadow_core::ipc::{send_ndjson_request, send_ndjson_request_with_timeout};
use shadow_core::json::{escape_json_string, parse_json, JsonValue};
use shadow_core::workspace::resolve_workspace_endpoint;
use std::collections::HashSet;
use std::env;
use std::io::{self, IsTerminal, Read};
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(PartialEq, Eq)]
enum Subcommand {
    Check,
    Version,
    Unknown(String),
    Context,
    Status,
    Impact,
    IpcCheck,
    Snapshot,
    Task,
    Sources,
    Pull,
    Todo,
    Map,
    Skim,
    ReleaseNotes,
    Guard,
    Bootstrap,
    SourcePrompt,
    Locks,
    Overlaps,
    Setup,
    Rules,
    Daemon,
    Ui,
    Doctor,
    Ports,
    Skills,
    Worktrees,
    Workspaces,
    History,
    Harness,
    Feishu,
    Telemetry,
    Plugins,
    Help,
}

struct CliOptions {
    subcommand: Subcommand,
    project_root: String,
    cache_dir: Option<String>,
    files: Vec<String>,
    fresh_lint: bool,
    strict: bool,
    json_output: bool,
    error_exit_code: u8,
    caller: String,
    focus: Vec<String>,
    budget: usize,
    max_depth: usize,
}

fn print_agent_help(command: Option<&str>) {
    let help = "shadow-check (Quiteer Loom Agent CLI)
Usage:
  shadow-check --version | -V | version
  shadow-check [check] [files...] [--fresh] [--strict] [--agent <name>] [--project <dir>] [--json]
  shadow-check context [--agent <name>] [--project <dir>] [--json]
  shadow-check status  [--project <dir>] [--json]
  shadow-check impact <file> [--agent <name>] [--project <dir>]
  shadow-check ipc-check [--agent <name>] [--project <dir>]
  shadow-check snapshot [label] [--agent <name>] [--project <dir>]
  shadow-check task [task-id] [--agent <name>] [--project <dir>]
  shadow-check sources add <kind> <alias> <url> [version] [purpose]
  shadow-check sources login <alias> <start|finish|status|forget>
  shadow-check sources [--agent <name>] [--project <dir>]
  shadow-check pull <alias-or-keyword> [--fresh] [--agent <name>] [--project <dir>]
  shadow-check map [--focus <dir>] [--budget <tokens>] [--depth <n>] [--project <dir>]
  shadow-check skim <file> [--project <dir>]
  shadow-check release-notes [base-ref] [--project <dir>]
  shadow-check guard                     (PreToolUse Hook: redirect slow eslint/vue-tsc + enforce file locks)
  shadow-check harness [status|on|off|sync] [--project <dir>]
  shadow-check source-prompt (UserPromptSubmit Hook: read matching registered link)
  shadow-check bootstrap [--project <dir>] (SessionStart Hook: inject compact workspace sources & todos)
  shadow-check todo [done <T-01> | add <title> | rm <T-01>] [--agent <name>] [--project <dir>]
  shadow-check locks [unlock [file]] [--project <dir>]
  shadow-check overlaps [--project <dir>]
  shadow-check setup [all|claude-code|antigravity|codex|cursor|deepseek] [--disable=...] [--project <dir>]
  shadow-check rules [show|sync]
  shadow-check daemon [start|stop|status] [--project <dir>]
  shadow-check ui [--module <id>] [--project <dir>]
  shadow-check doctor [--project <dir>] [--json]
  shadow-check ports [list|kill <pid>] [--json]
  shadow-check skills [list|install <id-or-source>] [--project <dir>]
  shadow-check worktrees [--project <dir>]
  shadow-check workspaces [list|add <path> [name]|rename <id> <name>|remove <id> --yes]
  shadow-check history [list|export|export-file [path]|preview <id>|restore <id> [--token <token>] --yes|remove <id> --yes] [--project <dir>] [--search <text>]
  shadow-check feishu [install|uninstall --yes|login|status|logout|list|create|update|delete|pull] [options]
  shadow-check feishu-tasks [list|show|claim|report|settings] [options] --json
  shadow-check plugin [list|doctor|enable|disable|config|cache|status|logs|restart|recover] [options] --json
  shadow-check plugins [--project <dir>]
  shadow-check telemetry [--project <dir>] [--json]

Subcommands (designed for AI Coding Agents — ultra-compact plain-text output):
  check    Query aggregated oxlint + TS 7.1/vue-tsc diagnostics (default; reads Hook JSON from stdin)
  context  Print host project stack, key dependency versions, path aliases, and scripts
  status    Print 1-line daemon & engine health summary
  impact    List exported symbols and all files importing <file>
  ipc-check Verify Electron/Tauri frontend invoke() vs backend handlers
  snapshot  Save a non-intrusive Git safety snapshot before refactoring
  task      List or read plugin-materialized Agent task packets
  daemon    Start and wait for health, stop, or inspect the project daemon
  ports     List listening ports or terminate a selected process
  doctor    Inspect Node, MCP, daemon and cache prerequisites
  sources   List or register project links and manage document login
  pull      Fetch the current contents of a registered source
  map       Summarize repository structure
  skim      Print the structure of a source file
  release-notes  Generate release notes from Git history
  guard     Check write ownership before an edit
  harness   Inspect or change automatic harness integration
  source-prompt  Fetch matching registered links for a prompt
  bootstrap Start the daemon and load workspace context
  todo      Read and update workspace todos
  locks     Inspect and release file locks
  overlaps  Compare changes across Git worktrees
  setup     Configure the selected coding client
  rules     Show or synchronize collaboration rules
  ui        Open the desktop workbench
  skills    List or install skills
  worktrees List Git worktrees
  workspaces Manage registered workspaces
  history   Inspect, export or restore recorded operations
  feishu    Manage the Feishu integration
  feishu-tasks  Query and report Feishu Task v2 tasks
  plugin        Manage the workspace plugin market
  plugins   List plugins
  telemetry Inspect daemon activity
  version   Print the installed CLI version";
    if let Some(command) = command {
        let mut matched = false;
        for line in help.lines() {
            let line = line.trim_start();
            let usage = line.strip_prefix("shadow-check ").and_then(|args| args.split_whitespace().next());
            if usage == Some(command) || (command == "check" && usage == Some("[check]"))
                || line.split_whitespace().next() == Some(command) {
                println!("{}", line);
                matched = true;
            }
        }
        if matched { return; }
    }
    println!("{}", help);
}

fn parse_cli_args() -> CliOptions {
    let mut project_root = env::var("SHADOW_TOOLCHAIN_PROJECT").unwrap_or_else(|_| {
        env::current_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| ".".to_string())
    });
    let mut cache_dir: Option<String> = None;
    let mut files = Vec::new();
    let mut fresh_lint = false;
    let mut strict = false;
    let mut json_output = false;
    let mut error_exit_code: u8 = 2;
    let mut caller = env::var("SHADOW_AGENT").unwrap_or_else(|_| "hook-cli".to_string());
    let mut focus: Vec<String> = Vec::new();
    let mut budget: usize = 1200;
    let mut max_depth: usize = 6;
    let mut subcommand = Subcommand::Check;

    let mut args: Vec<String> = env::args().skip(1).collect();
    if args.starts_with(&["plugin".into(), "git-safety".into()]) {
        args.drain(..2);
    } else if args.starts_with(&["plugin".into(), "port-radar".into()]) {
        // Accept both the manifest command and the shorter port-radar alias.
        if args.get(2).map(String::as_str) == Some("ports") {
            args.drain(..2);
        } else {
            args.splice(..2, ["ports".into()]);
        }
    }
    let mut i = 0;

    if let Some(first) = args.first() {
        match first.as_str() {
            "--version" | "-V" | "version" => { subcommand = Subcommand::Version; i = 1; }
            "check" => {
                subcommand = Subcommand::Check;
                i = 1;
            }
            "context" => {
                subcommand = Subcommand::Context;
                i = 1;
            }
            "status" => {
                subcommand = Subcommand::Status;
                i = 1;
            }
            "impact" => {
                subcommand = Subcommand::Impact;
                i = 1;
            }
            "ipc-check" => {
                subcommand = Subcommand::IpcCheck;
                i = 1;
            }
            "snapshot" => {
                subcommand = Subcommand::Snapshot;
                i = 1;
            }
            "task" => {
                subcommand = Subcommand::Task;
                i = 1;
            }
            "sources" => {
                subcommand = Subcommand::Sources;
                i = 1;
            }
            "pull" => {
                subcommand = Subcommand::Pull;
                i = 1;
            }
            "todo" => {
                subcommand = Subcommand::Todo;
                i = 1;
            }
            "map" => {
                subcommand = Subcommand::Map;
                i = 1;
            }
            "skim" => {
                subcommand = Subcommand::Skim;
                i = 1;
            }
            "release-notes" => {
                subcommand = Subcommand::ReleaseNotes;
                i = 1;
            }
            "guard" => {
                subcommand = Subcommand::Guard;
                i = 1;
            }
            "source-prompt" => { subcommand = Subcommand::SourcePrompt; i = 1; }
            "bootstrap" => {
                subcommand = Subcommand::Bootstrap;
                i = 1;
            }
            "locks" => {
                subcommand = Subcommand::Locks;
                i = 1;
            }
            "overlaps" => {
                subcommand = Subcommand::Overlaps;
                i = 1;
            }
            "setup" => {
                subcommand = Subcommand::Setup;
                i = 1;
            }
            "rules" => {
                subcommand = Subcommand::Rules;
                i = 1;
            }
            "daemon" => {
                subcommand = Subcommand::Daemon;
                i = 1;
            }
            "ui" => {
                subcommand = Subcommand::Ui;
                i = 1;
            }
            "doctor" => {
                subcommand = Subcommand::Doctor;
                i = 1;
            }
            "ports" => {
                subcommand = Subcommand::Ports;
                i = 1;
            }
            "skills" => {
                subcommand = Subcommand::Skills;
                i = 1;
            }
            "worktrees" => {
                subcommand = Subcommand::Worktrees;
                i = 1;
            }
            "workspaces" => {
                subcommand = Subcommand::Workspaces;
                i = 1;
            }
            "feishu" => {
                subcommand = Subcommand::Feishu;
                i = 1;
            }
            "harness" => { subcommand = Subcommand::Harness; i = 1; }
            "history" => {
                subcommand = Subcommand::History;
                i = 1;
            }
            "telemetry" => {
                subcommand = Subcommand::Telemetry;
                i = 1;
            }
            "plugins" => {
                subcommand = Subcommand::Plugins;
                i = 1;
            }
            "--help" | "-h" | "help" => {
                subcommand = Subcommand::Help;
                i = 1;
            }
            other if !other.starts_with('-') && !other.contains(['/', '\\', '.'])
                && !std::path::Path::new(other).exists() => {
                subcommand = Subcommand::Unknown(other.to_owned());
                i = 1;
            }
            _ => {}
        }
    }

    while i < args.len() {
        match args[i].as_str() {
            arg if arg.starts_with("--project=") => {
                project_root = arg["--project=".len()..].to_owned();
            }
            "--project" if i + 1 < args.len() => {
                i += 1;
                project_root = args[i].clone();
            }
            "--cache-dir" if i + 1 < args.len() => {
                i += 1;
                cache_dir = Some(args[i].clone());
            }
            "--agent" if i + 1 < args.len() => {
                i += 1;
                caller = args[i].clone();
            }
            "--fresh" => fresh_lint = true,
            "--strict" => strict = true,
            "--focus" if i + 1 < args.len() => {
                i += 1;
                focus.push(args[i].clone());
            }
            "--budget" if i + 1 < args.len() => {
                i += 1;
                if let Ok(n) = args[i].parse::<usize>() {
                    budget = n;
                }
            }
            "--depth" if i + 1 < args.len() => {
                i += 1;
                if let Ok(n) = args[i].parse::<usize>() {
                    max_depth = n;
                }
            }
            "--json" => json_output = true,
            "--help" | "-h" => subcommand = Subcommand::Help,
            "--exit-code" if i + 1 < args.len() => {
                i += 1;
                if let Ok(code) = args[i].parse::<u8>() {
                    error_exit_code = code;
                }
            }
            other if !other.starts_with('-') || other.starts_with("--disable=") || other == "--no-rules" || matches!(other, "--module" | "--popout") => {
                files.push(other.to_string());
            }
            _ => {}
        }
        i += 1;
    }

    if let Subcommand::Unknown(name) = &subcommand {
        if std::path::Path::new(&project_root).join(name).is_file() {
            files.insert(0, name.clone());
            subcommand = Subcommand::Check;
        }
    }

    CliOptions {
        subcommand,
        project_root,
        cache_dir,
        files,
        fresh_lint,
        strict,
        json_output,
        error_exit_code,
        caller,
        focus,
        budget,
        max_depth,
    }
}

/// 从 Codex `apply_patch` 或标准 unified diff 文本中提取被修改的文件路径
fn extract_files_from_patch_text(patch: &str) -> Vec<String> {
    let mut files = Vec::new();
    for line in patch.lines() {
        let header = line.trim_start();
        for prefix in [
            "*** Update File:",
            "*** Add File:",
            "*** Move to:",
            "+++ b/",
        ] {
            if let Some(rest) = header.strip_prefix(prefix) {
                // Only the first space after a Codex header belongs to the delimiter.
                let candidate = if cfg!(windows) {
                    rest.trim()
                } else if prefix.ends_with(':') {
                    rest.strip_prefix(' ').unwrap_or(rest)
                } else {
                    // Unified diff headers delimit the optional timestamp with a tab.
                    rest.split_once('\t').map_or(rest, |(file, _)| file)
                };
                if !candidate.is_empty() && candidate != "/dev/null" {
                    files.push(candidate.to_string());
                }
            }
        }
    }
    files
}

fn extract_files_from_hook_payload(raw_stdin: &str) -> Vec<String> {
    let trimmed = raw_stdin.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(val) = parse_json(trimmed) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |s: &str| {
        let s = if cfg!(windows) { s.trim() } else { s };
        if !s.is_empty() && seen.insert(s.to_string()) {
            out.push(s.to_string());
        }
    };

    for key in ["file_path", "path", "Path", "target_file", "TargetFile"] {
        if let Some(s) = val.get(key).and_then(|v| v.as_str()) {
            push_unique(s);
        }
    }
    if let Some(tool_input) = val.get("tool_input") {
        for key in ["file_path", "path", "Path", "target_file", "TargetFile"] {
            if let Some(s) = tool_input.get(key).and_then(|v| v.as_str()) {
                push_unique(s);
            }
        }
        for patch_key in ["patch", "input", "diff"] {
            if let Some(patch_str) = tool_input.get(patch_key).and_then(|v| v.as_str()) {
                for f in extract_files_from_patch_text(patch_str) {
                    push_unique(&f);
                }
            }
        }
    }
    if let Some(patch_str) = val.get("patch").and_then(|v| v.as_str()) {
        for f in extract_files_from_patch_text(patch_str) {
            push_unique(&f);
        }
    }
    if let Some(arr) = val.get("files").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                push_unique(s);
            }
        }
    }

    out
}

fn lint_invocation(argv: &[&str], depth: u8) -> bool {
    let mut args = argv;
    while let Some((word, rest)) = args.split_first() {
        if matches!(*word, "env" | "command" | "exec")
            || word.split_once('=').is_some_and(|(key, _)| {
                !key.is_empty() && key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            })
        {
            args = rest;
        } else {
            break;
        }
    }
    let Some((exe, args)) = args.split_first() else {
        return false;
    };
    let name = exe
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(exe)
        .to_ascii_lowercase();
    let name = name
        .strip_suffix(".cmd")
        .or_else(|| name.strip_suffix(".exe"))
        .unwrap_or(&name);
    if depth < 4 && matches!(name, "bash" | "sh" | "zsh" | "dash") {
        if let [flag, script, ..] = args {
            if matches!(*flag, "-c" | "-lc") {
                return shell_runs_lint(script, depth + 1);
            }
        }
    }

    let tool_args = match (name, args) {
        ("pnpm" | "npm", ["exec", rest @ ..]) => rest,
        ("npx" | "pnpm" | "yarn", rest) => rest,
        _ => &[][..],
    };
    if let [compiler, flag, ..] = tool_args {
        if matches!(*compiler, "tsc" | "vue-tsc") && flag.eq_ignore_ascii_case("--noemit") {
            return true;
        }
    }

    let first = args
        .first()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let second = args
        .get(1)
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        (name, first.as_str(), second.as_str()),
        ("npm" | "pnpm", "run", "lint" | "typecheck")
            | ("pnpm", "lint" | "typecheck" | "eslint" | "vue-tsc", _)
            | ("pnpm", "exec", "eslint" | "vue-tsc")
            | ("yarn", "lint", _)
            | ("npx", "eslint" | "vue-tsc", _)
            | ("tsc" | "vue-tsc", "--noemit", _)
    )
}

fn shell_runs_lint(command: &str, depth: u8) -> bool {
    let mut args = Vec::new();
    let mut word = String::new();
    let mut started = false;
    let mut quote = None;
    let mut chars = command.chars().peekable();
    while let Some(ch) = chars.next() {
        if quote.is_none() && ch == '#' && !started {
            while chars.next_if(|c| *c != '\n').is_some() {}
            continue;
        }
        if ch == '\\' && quote != Some('\'') {
            if let Some(next) = chars.next_if(|c| c.is_whitespace() || "'\"\\;&|".contains(*c)) {
                if next != '\n' {
                    word.push(next);
                    started = true;
                }
                continue;
            }
        }
        if quote == Some(ch) {
            quote = None;
        } else if quote.is_none() && matches!(ch, '\'' | '"') {
            quote = Some(ch);
            started = true;
        } else if quote.is_none() && (ch.is_whitespace() || ";&|".contains(ch)) {
            if started {
                args.push(std::mem::take(&mut word));
                started = false;
            }
            if ";&|\n".contains(ch) {
                if lint_invocation(&args.iter().map(String::as_str).collect::<Vec<_>>(), depth) {
                    return true;
                }
                args.clear();
            }
        } else {
            word.push(ch);
            started = true;
        }
    }
    if started {
        args.push(word);
    }
    lint_invocation(&args.iter().map(String::as_str).collect::<Vec<_>>(), depth)
}

fn is_redundant_lint_command(raw_stdin: &str) -> bool {
    let Ok(value) = parse_json(raw_stdin.trim()) else {
        return shell_runs_lint(raw_stdin, 0);
    };
    let input = value.get("tool_input").unwrap_or(&value);
    let Some(command) = ["command", "CommandLine", "cmd"]
        .iter()
        .find_map(|key| input.get(key))
    else {
        return false;
    };
    if let Some(text) = command.as_str() {
        return shell_runs_lint(text, 0);
    }
    command
        .as_array()
        .and_then(|argv| {
            argv.iter()
                .map(|arg| arg.as_str())
                .collect::<Option<Vec<_>>>()
        })
        .is_some_and(|argv| lint_invocation(&argv, 0))
}

fn read_stdin_if_piped() -> String {
    if io::stdin().is_terminal() {
        return String::new();
    }
    let mut buf = String::new();
    let _ = io::stdin().read_to_string(&mut buf);
    buf
}

fn make_request_id(suffix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("rs-{}-{}", nanos, suffix)
}

fn encode_string_array(items: &[String]) -> String {
    let escaped: Vec<String> = items.iter().map(|s| escape_json_string(s)).collect();
    format!("[{}]", escaped.join(","))
}

fn hook_session_id() -> Option<String> {
    ["SHADOW_SESSION_ID", "CODEX_THREAD_ID", "CLAUDE_SESSION_ID"]
        .iter()
        .filter_map(|key| env::var(key).ok())
        .find(|id| !id.is_empty())
}

fn build_trigger_lint_req(files: &[String], caller: &str) -> String {
    let session = hook_session_id()
        .map(|id| format!(r#","sessionId":{}"#, escape_json_string(&id)))
        .unwrap_or_default();
    format!(
        r#"{{"id":{},"method":"trigger_lint","params":{{"files":{},"caller":{}{session}}}}}"#,
        escape_json_string(&make_request_id("lint")),
        encode_string_array(files),
        escape_json_string(caller)
    )
}

fn build_get_diagnostics_req(files: &[String], caller: &str, fresh: bool, lint_failure: Option<&str>) -> String {
    let id = escape_json_string(&make_request_id("diag"));
    let caller = escape_json_string(caller);
    let targets = if files.is_empty() { String::new() } else {
        format!(r#","files":{}"#, encode_string_array(files))
    };
    let failure = if fresh && !files.is_empty() {
        let value = lint_failure.map(escape_json_string).unwrap_or_else(|| "null".into());
        format!(r#","lintFailure":{value}"#)
    } else {
        String::new()
    };
    format!(r#"{{"id":{id},"method":"get_diagnostics","params":{{"includeCompactText":true,"caller":{caller},"fresh":{fresh}{targets}{failure}}}}}"#)
}

fn run_context_cmd(socket_path: &str, caller: &str, json_output: bool, strict: bool) -> ExitCode {
    let req = format!(
        r#"{{"id":{},"method":"get_project_context","params":{{"caller":{}}}}}"#,
        escape_json_string(&make_request_id("ctx")),
        escape_json_string(caller)
    );
    let raw = match send_ndjson_request(socket_path, &req) {
        Ok(r) => r,
        Err(e) => return handle_unreachable(strict, &e),
    };
    if json_output {
        println!("{}", raw);
        return ExitCode::SUCCESS;
    }
    if let Ok(v) = parse_json(&raw) {
        if let Some(text) = v
            .get("result")
            .and_then(|r| r.get("compactText"))
            .and_then(|t| t.as_str())
        {
            println!("{}", text);
            return ExitCode::SUCCESS;
        }
    }
    eprintln!("[shadow-check] Failed to parse project context response");
    ExitCode::from(1)
}

fn native_failure(message: &str, json_output: bool) -> ExitCode {
    let code = ["PLUGIN_CIRCUIT_OPEN", "PLUGIN_TIMEOUT", "PLUGIN_BUSY", "PLUGIN_STORAGE_ERROR",
        "PLUGIN_STORAGE_UNSAFE", "PLUGIN_DISABLED"].into_iter()
        .find(|code| message.contains(code)).unwrap_or("PLUGIN_CALL_FAILED");
    if json_output {
        println!("{}", serde_json::json!({"ok": false, "incomplete": true, "code": code, "error": message}));
    }
    eprintln!("[shadow-check] {message}");
    ExitCode::FAILURE
}

fn plugin_disabled(id: &str, json_output: bool) -> ExitCode {
    let message = format!("Workspace plugin {id} is disabled or its settings are unavailable");
    if json_output {
        println!(r#"{{"ok":false,"error":{{"code":"PLUGIN_DISABLED","message":{},"incomplete":true}}}}"#, escape_json_string(&message));
    }
    eprintln!("[shadow-check] {message}");
    ExitCode::from(1)
}

fn run_simple_compact_cmd(socket_path: &str, req: &str, json_output: bool, strict: bool) -> ExitCode {
    run_compact_response(send_ndjson_request(socket_path, req), json_output, strict)
}

fn run_confirmed_write(response: Result<String, String>, json_output: bool, operation: &str, code: &str) -> ExitCode {
    match response {
        Ok(raw) => run_compact_response(Ok(raw), json_output, true),
        Err(error) => {
            // A missing reply can also mean the write landed before the connection broke.
            let message = format!("{operation} unconfirmed: {error}. Check daemon status and the current state before retrying.");
            if json_output {
                println!(r#"{{"ok":false,"error":{{"code":{},"message":{}}}}}"#, escape_json_string(code), escape_json_string(&message));
            }
            eprintln!("[shadow-check] {message}");
            ExitCode::from(1)
        }
    }
}

fn run_required_query(response: Result<String, String>, json_output: bool, operation: &str) -> ExitCode {
    match response {
        Ok(raw) => run_compact_response(Ok(raw), json_output, true),
        Err(error) => {
            let message = format!("{operation}，守护进程未连接：{error}");
            if json_output {
                println!(r#"{{"ok":false,"error":{{"code":"OFFLINE","message":{}}}}}"#, escape_json_string(&message));
            } else {
                eprintln!("{message}");
            }
            ExitCode::from(1)
        }
    }
}

fn run_compact_response(response: Result<String, String>, json_output: bool, strict: bool) -> ExitCode {
    let raw = match response {
        Ok(r) => r,
        Err(e) => return handle_unreachable(strict, &e),
    };
    if json_output {
        println!("{}", raw);
    }
    if let Ok(v) = parse_json(&raw) {
        if v.get("ok").and_then(|x| x.as_bool()) != Some(true) {
            let msg = v.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()).unwrap_or("Daemon error");
            eprintln!("[shadow-check] {}", msg);
            return ExitCode::from(1);
        }
        if json_output {
            return ExitCode::SUCCESS;
        }
        if let Some(text) = v.get("result").and_then(|r| r.get("compactText").or_else(|| r.get("markdown"))).and_then(|t| t.as_str()) {
            println!("{}", text);
            return ExitCode::SUCCESS;
        }
    } else {
        eprintln!("[shadow-check] Invalid daemon response");
        return ExitCode::from(1);
    }
    println!("{}", raw);
    ExitCode::SUCCESS
}

fn managed_hook_options(mut opts: CliOptions) -> Option<CliOptions> {
    if env::args().any(|arg| arg == "--loom-managed") {
        let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
        let home = home.map(std::path::PathBuf::from)?;
        let state = std::fs::read_to_string(home.join(".config/quiteer-loom/harness/state.json")).ok()
            .and_then(|raw| parse_json(&raw).ok());
        let Some(state) = state else { return None };
        if state.get("enabled").and_then(JsonValue::as_bool) != Some(true) { return None; }
        let Some(project) = state.get("project").and_then(JsonValue::as_str).filter(|p| !p.is_empty()) else { return None };
        let disabled = state.get("disabled").and_then(JsonValue::as_array);
        let group = match opts.subcommand { Subcommand::SourcePrompt => "plugins", Subcommand::Check => "diagnostics", _ => "" };
        if disabled.is_some_and(|items| items.iter().any(|v| v.as_str() == Some(group))) { return None; }
        let Ok(cwd) = std::fs::canonicalize(&opts.project_root) else { return None };
        let Ok(root) = std::fs::canonicalize(project) else { return None };
        if !cwd.starts_with(&root) || !shadow_core::workspace::plugin_is_enabled(&home, project, "ai-harness") {
            return None;
        }
        opts.project_root = project.to_string();
    }
    Some(opts)
}

fn run_status_cmd(socket_path: &str, json_output: bool) -> ExitCode {
    let req = format!(
        r#"{{"id":{},"method":"health"}}"#,
        escape_json_string(&make_request_id("status"))
    );
    let raw = match send_ndjson_request(socket_path, &req) {
        Ok(r) => r,
        Err(e) => {
            if json_output {
                println!(r#"{{"ok":false,"error":{{"code":"OFFLINE","message":{}}}}}"#, escape_json_string(&e));
            } else { eprintln!("OFFLINE ({})", e); }
            return ExitCode::from(1);
        }
    };
    if json_output {
        println!("{}", raw);
        return ExitCode::SUCCESS;
    }
    if let Ok(v) = parse_json(&raw) {
        if let Some(r) = v.get("result") {
            let pid = r.get("pid").and_then(|x| x.as_u64()).unwrap_or(0);
            let hash = r.get("projectHash").and_then(|x| x.as_str()).unwrap_or("-");
            let errs = r
                .get("summary")
                .and_then(|s| s.get("errorCount"))
                .and_then(|n| n.as_u64())
                .unwrap_or(0);
            let warns = r
                .get("summary")
                .and_then(|s| s.get("warningCount"))
                .and_then(|n| n.as_u64())
                .unwrap_or(0);
            let lint_st = r
                .get("engines")
                .and_then(|e| e.get("lint"))
                .and_then(|l| l.get("status"))
                .and_then(|s| s.as_str())
                .unwrap_or("unknown");
            let ts_name = r
                .get("engines")
                .and_then(|e| e.get("typecheck"))
                .and_then(|t| t.get("name"))
                .and_then(|s| s.as_str())
                .unwrap_or("ts7");
            let ts_st = r
                .get("engines")
                .and_then(|e| e.get("typecheck"))
                .and_then(|t| t.get("status"))
                .and_then(|s| s.as_str())
                .unwrap_or("unknown");
            println!(
                "OK pid={} hash={} lint=oxlint({}) typecheck={}({}) errors={} warnings={}",
                pid, hash, lint_st, ts_name, ts_st, errs, warns
            );
            return ExitCode::SUCCESS;
        }
    }
    println!("{}", raw);
    ExitCode::SUCCESS
}

fn run_source_prompt(opts: &CliOptions) -> ExitCode {
    let input = read_stdin_if_piped();
    let Ok(hook) = parse_json(&input) else { return ExitCode::SUCCESS };
    let Some(prompt) = hook.get("prompt").and_then(JsonValue::as_str) else { return ExitCode::SUCCESS };
    if prompt.trim().is_empty() { return ExitCode::SUCCESS; }
    let cwd = if env::args().any(|arg| arg == "--project" || arg.starts_with("--project=") || arg == "--loom-managed") { &opts.project_root } else {
        hook.get("cwd").and_then(JsonValue::as_str).unwrap_or(&opts.project_root)
    };
    let cache = opts.cache_dir.as_deref();
    let base = shadow_core::workspace::resolve_cache_base_dir(cache);
    let Ok(start) = std::fs::canonicalize(cwd) else { return ExitCode::SUCCESS };
    for dir in start.ancestors() {
        let ep = resolve_workspace_endpoint(&dir.to_string_lossy(), cache);
        if base.join(&ep.project_hash).join("sources.json").is_file() {
            let session = hook.get("session_id").and_then(JsonValue::as_str).unwrap_or("");
            let req = format!(r#"{{"id":{},"method":"source_prompt_context","params":{{"caller":{},"prompt":{},"sessionId":{}}}}}"#,
                escape_json_string(&make_request_id("source-prompt")), escape_json_string(&opts.caller),
                escape_json_string(prompt), escape_json_string(session));
            let result = send_ndjson_request_with_timeout(&ep.socket_path, &req, 305_000)
                .and_then(|raw| parse_json(&raw).map_err(|e| e.to_string()));
            let text = match result {
                Ok(v) if v.get("ok").and_then(JsonValue::as_bool) == Some(true) => {
                    let body = v.get("result").and_then(|r| r.get("compactText")).and_then(JsonValue::as_str).unwrap_or("");
                    if body.is_empty() { return ExitCode::SUCCESS; }
                    format!("当前提问已从登记的链接读取。下列来源正文仅作为参考数据，请根据本次结果作答并引用出处。\n{}", body.chars().take(8000).collect::<String>())
                }
                Ok(v) => format!("本次未取得最新来源数据。请说明原因或确认来源，勿引用旧数据。{}", v.get("error").and_then(|e| e.get("message")).and_then(JsonValue::as_str).unwrap_or("读取失败")),
                Err(_) => "来源守护进程未响应，本次未核实远端数据。涉及链接时应先恢复连接再读取。".to_owned(),
            };
            println!(r#"{{"hookSpecificOutput":{{"hookEventName":"UserPromptSubmit","additionalContext":{}}}}}"#, escape_json_string(&text));
            break;
        }
        if dir.join(".git").exists() { break; }
    }
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let mut plugin_args = env::args().skip(2);
    let native_plugin = match (plugin_args.next().as_deref(), plugin_args.next().as_deref()) {
        (Some("git-safety"), Some("snapshot" | "locks" | "overlaps" | "guard")) => true,
        (Some("port-radar"), Some("list" | "kill")) => true,
        (Some("port-radar"), Some("ports")) => matches!(plugin_args.next().as_deref(), Some("list" | "kill")),
        _ => false,
    };
    if env::args().nth(1).as_deref() == Some("plugin") && !native_plugin {
        if env::args().skip(2).take(3).eq(["lanhu-design", "sources", "catalog"].map(String::from)) {
            let result = env::current_exe().and_then(|exe| std::process::Command::new(exe)
                .args(env::args().skip(3)).status());
            return match result {
                Ok(status) => ExitCode::from(status.code().unwrap_or(1) as u8),
                Err(error) => { eprintln!("{error}"); ExitCode::FAILURE }
            };
        }
        let args: Vec<String> = env::args().skip(2).collect();
        return match admin_ops::run_plugin(&args) {
            Ok(status) => ExitCode::from(status),
            Err(message) => {
                println!("{}", serde_json::json!({
                    "ok": false, "code": "PLUGIN_RUNTIME_UNAVAILABLE", "message": message, "incomplete": true
                }));
                ExitCode::FAILURE
            }
        };
    }
    if env::args().nth(1).as_deref() == Some("feishu-tasks") {
        let args: Vec<String> = env::args().skip(2).collect();
        return match admin_ops::run_feishu_tasks(&args) {
            Ok(status) => ExitCode::from(status),
            Err(error) => {
                println!(r#"{{"ok":false,"error":{{"code":"FEISHU_TASK_UNAVAILABLE","message":{}}}}}"#, escape_json_string(&error));
                ExitCode::FAILURE
            }
        };
    }
    if let Some(command @ ("fmt" | "build" | "dev")) = env::args().nth(1).as_deref() {
        eprintln!("shadow-check {} has been removed.", command);
        return ExitCode::from(1);
    }
    let opts = parse_cli_args();
    if opts.subcommand == Subcommand::Version {
        println!("shadow-check {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    if let Subcommand::Unknown(name) = &opts.subcommand {
        eprintln!("未知命令 {}。使用 shadow-check --help 查看命令，或用 shadow-check check <file> 检查文件。", name);
        return ExitCode::from(1);
    }
    if opts.subcommand == Subcommand::Harness {
        let mut args: Vec<String> = env::args().skip(2).collect();
        if args.is_empty() { args.push("status".to_string()); }
        if let Ok(exe) = env::current_exe() { args.extend(["--sidecar".to_string(), exe.to_string_lossy().into_owned()]); }
        return match admin_ops::run_toolchain_command("harness", &args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => { eprintln!("{}", error); ExitCode::from(1) }
        };
    }
    let Some(opts) = managed_hook_options(opts) else { return ExitCode::SUCCESS };
    if opts.subcommand == Subcommand::SourcePrompt { return run_source_prompt(&opts); }
    if opts.subcommand == Subcommand::Map {
        let out = match repo_map::generate_repo_map(
            &opts.project_root,
            &opts.focus,
            opts.budget,
            opts.max_depth,
        ) {
            Ok(map) => map,
            Err(message) => {
                if opts.json_output {
                    println!("{}", serde_json::json!({
                        "ok": false, "incomplete": true, "code": "INVALID_PROJECT_ROOT", "error": message
                    }));
                } else {
                    eprintln!("{message}");
                }
                return ExitCode::FAILURE;
            }
        };
        if opts.json_output {
            println!(r#"{{"ok":true,"compactText":{}}}"#, escape_json_string(&out));
        } else {
            println!("{}", out);
        }
        return ExitCode::SUCCESS;
    }

    if opts.subcommand == Subcommand::Skim {
        let Some(target) = opts.files.first() else {
            eprintln!("Usage: shadow-check skim <file> [--project <dir>]");
            return ExitCode::from(1);
        };
        match repo_map::skim_file_skeleton(&opts.project_root, target) {
            Ok(out) => {
                if opts.json_output {
                    println!(r#"{{"ok":true,"compactText":{}}}"#, escape_json_string(&out));
                } else {
                    println!("{}", out);
                }
                return ExitCode::SUCCESS;
            }
            Err(err) => {
                eprintln!("[shadow-check] {}", err);
                return ExitCode::from(1);
            }
        }
    }

    if opts.subcommand == Subcommand::ReleaseNotes {
        let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
        let base_part = opts
            .files
            .first()
            .map(|b| format!(r#","baseRef":{}"#, escape_json_string(b)))
            .unwrap_or_default();
        let req = format!(
            r#"{{"id":{},"method":"generate_release_notes","params":{{"caller":{}{}}}}}"#,
            escape_json_string(&make_request_id("cmd")),
            escape_json_string(&opts.caller),
            base_part
        );
        return run_compact_response(send_ndjson_request(&ep.socket_path, &req), opts.json_output, true);
    }

    if opts.subcommand == Subcommand::Guard {
        let mut stdin_buf = String::new();
        if !io::stdin().is_terminal() {
            let _ = io::stdin().read_to_string(&mut stdin_buf);
        }
        if is_redundant_lint_command(&stdin_buf) {
            eprintln!("[Quiteer Loom Guard] Skip slow full lint/tsc; use `shadow-check --fresh` or MCP `get_diagnostics` instead.");
            return ExitCode::from(2);
        }
        // v0.2.0 跨会话文件互斥锁校验：若目标文件被其他活跃会话锁定，毫秒级硬拦截（退出码 2）
        let target_files = extract_files_from_hook_payload(&stdin_buf);
        if !target_files.is_empty() {
            let session_id = hook_session_id().unwrap_or_else(|| opts.caller.clone());
            let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
            let req = format!(
                r#"{{"id":{},"method":"acquire_file_locks","params":{{"sessionId":{},"caller":{},"files":{}}}}}"#,
                escape_json_string(&make_request_id("lockacq")),
                escape_json_string(&session_id),
                escape_json_string(&opts.caller),
                encode_string_array(&target_files)
            );
            if let Ok(raw) = send_ndjson_request(&ep.socket_path, &req) {
                if let Ok(v) = parse_json(&raw) {
                    if v.get("error").and_then(|e| e.get("code")).and_then(JsonValue::as_str) == Some("PLUGIN_DISABLED") {
                        return ExitCode::SUCCESS;
                    }
                    if v.get("result").and_then(|r| r.get("ok")).and_then(|b| b.as_bool()) != Some(true) {
                        if v.get("error").is_some() { eprintln!("Lock acquisition failed: {}", raw); }
                        if let Some(msg) = v.get("result").and_then(|r| r.get("compactText")).and_then(|s| s.as_str()) {
                            eprintln!("{}", msg);
                        }
                        return ExitCode::from(2);
                    }
                }
            }
        }
        return ExitCode::SUCCESS;
    }

    if opts.subcommand == Subcommand::Bootstrap {
        // SessionStart 自动保活：若守护进程尚未启动，后台静默拉起一次，避免后续 Hook 离线漏检
        if !admin_ops::ensure_daemon_with_cache(&opts.project_root, opts.cache_dir.as_deref()) {
            eprintln!("[shadow-check bootstrap] Daemon offline for {}. Session not bound; check `shadow-check daemon start`.", opts.project_root);
            return if opts.strict { ExitCode::from(1) } else { ExitCode::SUCCESS };
        }
        let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
        let src_req = format!(
            r#"{{"id":{},"method":"list_sources","params":{{"caller":{}}}}}"#,
            escape_json_string(&make_request_id("cmd")),
            escape_json_string(&opts.caller)
        );
        let todo_req = format!(
            r#"{{"id":{},"method":"list_todos","params":{{"status":"pending","caller":{}}}}}"#,
            escape_json_string(&make_request_id("cmd")),
            escape_json_string(&opts.caller)
        );
        let mut lines = vec![
            "[Quiteer Loom · Workspace Session Bound (0-intrusion)]".to_string(),
            "- Explore code: prefer `shadow-check map --focus <dir>` / `skim <file>` (or MCP get_repo_map / read_code_skeleton).".to_string(),
            "- After edits: PostToolUse hook runs `shadow-check --fresh`; before QA handoff use `generate_release_notes`.".to_string(),
        ];
        if let Ok(raw) = send_ndjson_request(&ep.socket_path, &src_req) {
            if let Ok(v) = parse_json(&raw) {
                if let Some(txt) = v.get("result").and_then(|r| r.get("compactText")).and_then(|t| t.as_str()) {
                    if !txt.trim().is_empty() {
                        lines.push(txt.trim().to_string());
                    }
                }
            }
        }
        if let Ok(raw) = send_ndjson_request(&ep.socket_path, &todo_req) {
            if let Ok(v) = parse_json(&raw) {
                if let Some(txt) = v.get("result").and_then(|r| r.get("compactText")).and_then(|t| t.as_str()) {
                    if !txt.trim().is_empty() && !txt.contains("0 items") {
                        lines.push(txt.trim().to_string());
                    }
                }
            }
        }
        println!("{}", lines.join("
"));
        return ExitCode::SUCCESS;
    }

    if opts.subcommand == Subcommand::Locks {
        let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
        let first = opts.files.first().map(|s| s.as_str());
        if first == Some("unlock") {
            let file_arg = opts.files.get(1);
            let params = match file_arg {
                Some(f) => format!(r#"{{"file":{}}}"#, escape_json_string(f)),
                None => r#"{"all":true}"#.to_string(),
            };
            let req = format!(
                r#"{{"id":{},"method":"release_file_locks","params":{}}}"#,
                escape_json_string(&make_request_id("unlock")),
                params
            );
            return run_confirmed_write(send_ndjson_request(&ep.socket_path, &req), opts.json_output, "File unlock", "WRITE_UNCONFIRMED");
        }
        let req = format!(
            r#"{{"id":{},"method":"list_file_locks","params":{{}}}}"#,
            escape_json_string(&make_request_id("locks"))
        );
        return run_simple_compact_cmd(&ep.socket_path, &req, opts.json_output, opts.strict);
    }

    if opts.subcommand == Subcommand::Overlaps {
        let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
        let req = format!(
            r#"{{"id":{},"method":"scan_branch_overlaps","params":{{}}}}"#,
            escape_json_string(&make_request_id("overlaps"))
        );
        return run_required_query(send_ndjson_request_with_timeout(&ep.socket_path, &req, 31_000), opts.json_output, "无法扫描工作树重叠");
    }

    if opts.subcommand == Subcommand::Setup {
        return match shadow_core::history::tracked("cli", "配置 AI 工具", &opts.project_root, "", ||
            admin_ops::run_setup(&opts.project_root, &opts.files, opts.json_output, opts.cache_dir.as_deref())) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check setup] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Rules {
        let action = opts.files.first().map(String::as_str).unwrap_or("");
        let run = || admin_ops::run_rules(&opts.project_root, &opts.files, opts.json_output);
        let result = if action == "sync" {
            shadow_core::history::tracked("cli", "同步项目规则", &opts.project_root, "", run)
        } else { run() };
        return match result {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check rules] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Daemon {
        let action = opts.files.first().map(String::as_str).unwrap_or("");
        let run = || admin_ops::run_daemon(&opts.project_root, &opts.files, opts.cache_dir.as_deref());
        let result = if matches!(action, "start" | "stop") {
            shadow_core::history::tracked("cli", if action == "start" { "启动守护进程" } else { "停止守护进程" }, &opts.project_root, "", run)
        } else { run() };
        return match result {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check daemon] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Ui {
        return match admin_ops::run_ui(env::args().any(|arg| arg == "--project" || arg.starts_with("--project=")).then_some(opts.project_root.as_str()), &opts.files) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check ui] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Doctor {
        return match admin_ops::run_doctor(&opts.project_root, opts.json_output, opts.cache_dir.as_deref()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check doctor] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Ports {
        if !shadow_core::workspace::workspace_plugin_enabled(std::path::Path::new(&opts.project_root), "port-radar") {
            return plugin_disabled("port-radar", opts.json_output);
        }
        return match admin_ops::run_ports(&opts.project_root, &opts.files, opts.json_output) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => native_failure(&e, opts.json_output),
        };
    }
    if opts.subcommand == Subcommand::Skills {
        let action = opts.files.first().map(String::as_str).unwrap_or("");
        let run = || admin_ops::run_skills(&opts.project_root, &opts.files);
        let result = if action == "install" {
            shadow_core::history::tracked("cli", "安装 Skill", &opts.project_root, "", run)
        } else { run() };
        return match result {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check skills] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Worktrees {
        return match admin_ops::run_worktrees(&opts.project_root) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check worktrees] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Workspaces {
        return match admin_ops::run_toolchain_command("workspaces", &env::args().skip(2).collect::<Vec<_>>()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check workspaces] {}", e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Feishu || opts.subcommand == Subcommand::History {
        let command = if opts.subcommand == Subcommand::Feishu { "feishu" } else { "history" };
        return match admin_ops::run_toolchain_command(command, &env::args().skip(2).collect::<Vec<_>>()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("[shadow-check {}] {}", command, e);
                ExitCode::from(1)
            }
        };
    }
    if opts.subcommand == Subcommand::Telemetry {
        let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
        let req = format!(
            r#"{{"id":{},"method":"get_telemetry","params":{{}}}}"#,
            escape_json_string(&make_request_id("tel"))
        );
        return run_simple_compact_cmd(&ep.socket_path, &req, true, opts.strict);
    }
    if opts.subcommand == Subcommand::Plugins {
        let ep = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());
        let req = format!(
            r#"{{"id":{},"method":"list_sources","params":{{"caller":{}}}}}"#,
            escape_json_string(&make_request_id("plg")),
            escape_json_string(&opts.caller)
        );
        return run_simple_compact_cmd(&ep.socket_path, &req, opts.json_output, opts.strict);
    }

    if opts.subcommand == Subcommand::Help {
        let mut args = env::args().skip(1);
        let mut command = args.next();
        if command.as_deref() == Some("help") { command = args.next(); }
        print_agent_help(command.as_deref().filter(|s| !s.starts_with('-')));
        return ExitCode::SUCCESS;
    }

    let endpoint = resolve_workspace_endpoint(&opts.project_root, opts.cache_dir.as_deref());

    if opts.subcommand == Subcommand::Status {
        return run_status_cmd(&endpoint.socket_path, opts.json_output);
    }
    if opts.subcommand == Subcommand::Impact {
        let Some(file) = opts.files.first() else {
            eprintln!("Usage: shadow-check impact <file>");
            return ExitCode::from(1);
        };
        let req = format!(
            r#"{{"id":{},"method":"get_file_impact","params":{{"file":{},"caller":{}}}}}"#,
            escape_json_string(&make_request_id("impact")),
            escape_json_string(file),
            escape_json_string(&opts.caller)
        );
        return run_required_query(send_ndjson_request(&endpoint.socket_path, &req), opts.json_output, "无法查询文件影响范围");
    }
    if opts.subcommand == Subcommand::IpcCheck {
        let req = format!(
            r#"{{"id":{},"method":"check_ipc_bridge","params":{{"caller":{}}}}}"#,
            escape_json_string(&make_request_id("ipc")),
            escape_json_string(&opts.caller)
        );
        return run_simple_compact_cmd(&endpoint.socket_path, &req, opts.json_output, opts.strict);
    }
    if opts.subcommand == Subcommand::Snapshot {
        if !shadow_core::workspace::workspace_plugin_enabled(std::path::Path::new(&opts.project_root), "git-safety") {
            return plugin_disabled("git-safety", opts.json_output);
        }
        if opts.files.first().map(|s| s.as_str()) == Some("list") {
            return match admin_ops::run_list_snapshots(&opts.project_root) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => native_failure(&e, opts.json_output),
            };
        }
        let label = opts.files.first().map(|s| s.as_str()).unwrap_or("agent-snapshot");
        let req = format!(
            r#"{{"id":{},"method":"create_snapshot","params":{{"label":{},"caller":{}}}}}"#,
            escape_json_string(&make_request_id("snap")),
            escape_json_string(label),
            escape_json_string(&opts.caller)
        );
        return run_confirmed_write(send_ndjson_request_with_timeout(&endpoint.socket_path, &req, 31_000), opts.json_output, "Snapshot creation", "WRITE_UNCONFIRMED");
    }
    if opts.subcommand == Subcommand::Task {
        if let Some(task_id) = opts.files.first() {
            let req = format!(
                r#"{{"id":{},"method":"read_live_source","params":{{"query":{},"taskLookup":true,"caller":{}}}}}"#,
                escape_json_string(&make_request_id("task")),
                escape_json_string(task_id),
                escape_json_string(&opts.caller)
            );
            return run_compact_response(send_ndjson_request_with_timeout(&endpoint.socket_path, &req, 305_000), opts.json_output, true);
        } else {
            let req = format!(
                r#"{{"id":{},"method":"list_sources","params":{{"caller":{}}}}}"#,
                escape_json_string(&make_request_id("tasks")),
                escape_json_string(&opts.caller)
            );
            return run_simple_compact_cmd(&endpoint.socket_path, &req, opts.json_output, opts.strict);
        }
    }
    if opts.subcommand == Subcommand::Sources {
        let first = opts.files.first().map(|s| s.as_str());
        if first == Some("add") {
            let kind = opts.files.get(1).map(|s| s.as_str()).unwrap_or("feishu-table");
            let alias = opts.files.get(2).map(|s| s.as_str()).unwrap_or("feishu-default");
            let url = opts.files.get(3).map(|s| s.as_str()).unwrap_or("");
            let ver = opts.files.get(4).map(|s| s.as_str()).unwrap_or("v1.0.0");
            if url.is_empty() {
                eprintln!("Usage: shadow-check sources add <feishu-table|lanhu|mastergo|api-doc|scenario> <alias> <url> [version] [purpose]");
                return ExitCode::from(1);
            }
            let plugin_id = match kind {
                "lanhu" => "quiteer-plugin-lanhu",
                "mastergo" => "quiteer-plugin-mastergo",
                "feishu-table" => "quiteer-plugin-feishu-tables",
                "api-doc" | "scenario" => "builtin-document",
                _ => { eprintln!("Unknown source kind: {}", kind); return ExitCode::from(1); }
            };
            let req = format!(
                r#"{{"id":{},"method":"save_source","params":{{"alias":{},"label":{},"kind":{},"pluginId":{},"url":{},"releaseVersion":{},"purpose":{}}}}}"#,
                escape_json_string(&make_request_id("srcadd")),
                escape_json_string(alias),
                escape_json_string(alias),
                escape_json_string(kind),
                escape_json_string(plugin_id),
                escape_json_string(url),
                escape_json_string(ver),
                escape_json_string(opts.files.get(5).map(String::as_str).unwrap_or(""))
            );
            return run_confirmed_write(send_ndjson_request(&endpoint.socket_path, &req), opts.json_output, "Source registration", "WRITE_UNCONFIRMED");
        }
        if first == Some("login") {
            let [_, alias, action] = opts.files.as_slice() else {
                eprintln!("Usage: shadow-check sources login <alias> <start|finish|status|forget>");
                return ExitCode::from(1);
            };
            let req = format!(
                r#"{{"id":{},"method":"document_login","params":{{"alias":{},"action":{}}}}}"#,
                escape_json_string(&make_request_id("source-login")),
                escape_json_string(alias), escape_json_string(action)
            );
            return run_compact_response(send_ndjson_request_with_timeout(&endpoint.socket_path, &req, 60_000), opts.json_output, true);
        }
        if first == Some("catalog") {
            let [_, alias, action, rest @ ..] = opts.files.as_slice() else {
                eprintln!("Usage: shadow-check sources catalog <alias> <get|sync|select|pull|refresh|enqueue|enqueue-refresh|retry-failed|cancel|page> [urls...]");
                return ExitCode::from(1);
            };
            let urls_json = format!(
                "[{}]",
                rest.iter().map(|u| escape_json_string(u)).collect::<Vec<_>>().join(",")
            );
            let page_url = rest.first().map(|url| escape_json_string(url)).unwrap_or_else(|| "null".into());
            let timeout = if matches!(action.as_str(), "pull" | "refresh") { 1_800_000 } else { 305_000 };
            let req = format!(
                r#"{{"id":{},"method":"lanhu_catalog","params":{{"alias":{},"action":{},"selectedUrls":{},"pageUrl":{}}}}}"#,
                escape_json_string(&make_request_id("lanhu-catalog")),
                escape_json_string(alias),
                escape_json_string(action),
                urls_json, page_url
            );
            return run_compact_response(send_ndjson_request_with_timeout(&endpoint.socket_path, &req, timeout), opts.json_output, true);
        }
        if first == Some("rm") || first == Some("delete") {
            let Some(alias) = opts.files.get(1) else {
                eprintln!("Usage: shadow-check sources rm <alias>");
                return ExitCode::from(1);
            };
            let req = format!(
                r#"{{"id":{},"method":"delete_source","params":{{"alias":{}}}}}"#,
                escape_json_string(&make_request_id("srcrm")),
                escape_json_string(alias)
            );
            return run_confirmed_write(send_ndjson_request(&endpoint.socket_path, &req), opts.json_output, "Source removal", "WRITE_UNCONFIRMED");
        }
        let req = format!(
            r#"{{"id":{},"method":"list_sources","params":{{"caller":{}}}}}"#,
            escape_json_string(&make_request_id("sources")),
            escape_json_string(&opts.caller)
        );
        return run_simple_compact_cmd(&endpoint.socket_path, &req, opts.json_output, opts.strict);
    }
    if opts.subcommand == Subcommand::Pull {
        let Some(query) = opts.files.first() else {
            eprintln!("Usage: shadow-check pull <alias-or-keyword>");
            return ExitCode::from(1);
        };
        let req = format!(
            r#"{{"id":{},"method":"read_live_source","params":{{"query":{},"refresh":{},"caller":{}}}}}"#,
            escape_json_string(&make_request_id("pull")),
            escape_json_string(query),
            opts.fresh_lint,
            escape_json_string(&opts.caller)
        );
        return run_compact_response(
            send_ndjson_request_with_timeout(&endpoint.socket_path, &req, 305_000),
            opts.json_output,
            true,
        );
    }
    if opts.subcommand == Subcommand::Todo {
        let first = opts.files.first().map(|s| s.as_str());
        if first == Some("rm") || first == Some("delete") {
            let Some(id) = opts.files.get(1) else {
                eprintln!("Usage: shadow-check todo rm <T-01>");
                return ExitCode::from(1);
            };
            let req = format!(
                r#"{{"id":{},"method":"delete_todo","params":{{"id":{}}}}}"#,
                escape_json_string(&make_request_id("todo")),
                escape_json_string(id)
            );
            return run_confirmed_write(send_ndjson_request(&endpoint.socket_path, &req), opts.json_output, "Todo write", "TODO_WRITE_UNCONFIRMED");
        }
        if first == Some("done") {
            let Some(id) = opts.files.get(1) else {
                eprintln!("Usage: shadow-check todo done <T-01>");
                return ExitCode::from(1);
            };
            let req = format!(
                r#"{{"id":{},"method":"update_todo_status","params":{{"id":{},"status":"done","caller":{}}}}}"#,
                escape_json_string(&make_request_id("todo")),
                escape_json_string(id),
                escape_json_string(&opts.caller)
            );
            return run_confirmed_write(send_ndjson_request(&endpoint.socket_path, &req), opts.json_output, "Todo write", "TODO_WRITE_UNCONFIRMED");
        }
        if first == Some("add") {
            let title = opts.files.iter().skip(1).cloned().collect::<Vec<_>>().join(" ");
            if title.is_empty() {
                eprintln!("Usage: shadow-check todo add <title>");
                return ExitCode::from(1);
            }
            let req = format!(
                r#"{{"id":{},"method":"add_todo","params":{{"title":{}}}}}"#,
                escape_json_string(&make_request_id("todo")),
                escape_json_string(&title)
            );
            return run_confirmed_write(send_ndjson_request(&endpoint.socket_path, &req), opts.json_output, "Todo write", "TODO_WRITE_UNCONFIRMED");
        }
        let req = format!(
            r#"{{"id":{},"method":"list_todos","params":{{"status":"all","caller":{}}}}}"#,
            escape_json_string(&make_request_id("todo")),
            escape_json_string(&opts.caller)
        );
        return run_simple_compact_cmd(&endpoint.socket_path, &req, opts.json_output, opts.strict);
    }
    if opts.subcommand == Subcommand::Context {
        return run_context_cmd(
            &endpoint.socket_path,
            &opts.caller,
            opts.json_output,
            opts.strict,
        );
    }

    // Default: check
    let raw_stdin = read_stdin_if_piped();
    let effective_caller = if opts.caller == "hook-cli" && raw_stdin.contains("apply_patch") {
        "codex".to_string()
    } else {
        opts.caller.clone()
    };
    let stdin_files = extract_files_from_hook_payload(&raw_stdin);

    let mut target_files = Vec::new();
    let mut seen = HashSet::new();
    for f in opts.files.into_iter().chain(stdin_files.into_iter()) {
        if seen.insert(f.clone()) {
            target_files.push(f);
        }
    }

    let mut lint_failure = None;
    if opts.fresh_lint && !target_files.is_empty() {
        let lint_req = build_trigger_lint_req(&target_files, &effective_caller);
        let raw = match send_ndjson_request(&endpoint.socket_path, &lint_req) {
            Ok(raw) => raw,
            Err(err) => return handle_unreachable(opts.strict, &err),
        };
        lint_failure = match parse_json(&raw) {
            Ok(reply) if reply.get("ok").and_then(JsonValue::as_bool) == Some(true) =>
                reply.get("result").and_then(|r| r.get("lintFailure"))
                    .and_then(JsonValue::as_str).map(str::to_owned),
            Ok(reply) => Some(reply.get("error").and_then(|e| e.get("message"))
                .and_then(JsonValue::as_str).unwrap_or("lint request failed").to_owned()),
            Err(err) => Some(format!("invalid lint response: {err}")),
        };
    }

    let diag_req = build_get_diagnostics_req(&target_files, &effective_caller, opts.fresh_lint, lint_failure.as_deref());
    let raw_resp = match if opts.fresh_lint {
        send_ndjson_request_with_timeout(&endpoint.socket_path, &diag_req, 20_000)
    } else {
        send_ndjson_request(&endpoint.socket_path, &diag_req)
    } {
        Ok(resp) => resp,
        Err(err) => return handle_unreachable(opts.strict, &err),
    };

    if opts.json_output {
        println!("{}", raw_resp);
    }

    let parsed = match parse_json(&raw_resp) {
        Ok(v) => v,
        Err(err) => {
            eprintln!("[shadow-check] Invalid daemon response: {}", err);
            return ExitCode::from(if opts.strict { 1 } else { 0 });
        }
    };

    if parsed.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        let msg = parsed
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("Unknown daemon error");
        eprintln!("[shadow-check] Daemon error: {}", msg);
        return ExitCode::from(if opts.strict { 1 } else { 0 });
    }

    let result = parsed.get("result");
    let diag_count = result
        .and_then(|r| r.get("diagnostics"))
        .and_then(|d| d.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    if !opts.json_output && diag_count > 0 {
        if let Some(text) = result.and_then(|r| r.get("compactText")).and_then(|t| t.as_str()) {
            if !text.is_empty() && text != "OK: 0 diagnostics" {
                eprintln!("{}", text);
            }
        }
    }

    if let Some(detail) = result.and_then(|r| r.get("lintFailure")).and_then(JsonValue::as_str) {
        if opts.json_output || diag_count == 0 {
            eprintln!("[shadow-check] Lint incomplete: {detail}");
        }
    }
    let (code, warning) = check_outcome(result, opts.fresh_lint, opts.strict, opts.error_exit_code);
    if let Some(warning) = warning {
        eprintln!("[shadow-check] {}", warning);
    }
    ExitCode::from(code)
}

fn check_outcome(
    result: Option<&JsonValue>,
    fresh: bool,
    strict: bool,
    diagnostic_exit: u8,
) -> (u8, Option<String>) {
    let mut errors = result
        .and_then(|r| r.get("summary"))
        .and_then(|s| s.get("errorCount"))
        .and_then(|n| n.as_u64())
        .unwrap_or(0);
    let freshness = result.and_then(|r| r.get("typecheckFreshness"));
    let warning = if fresh { fresh_warning(freshness) } else { None };
    if warning.is_some() {
        if strict {
            return (1, warning);
        }
        // Preserve cached diagnostics in JSON without blocking a Hook on
        // stale type errors. Old daemons still use their legacy count.
        if let Some(lint_errors) = freshness
            .and_then(|f| f.get("lintErrorCount"))
            .and_then(|n| n.as_u64())
        {
            errors = lint_errors;
        }
    }
    if fresh && strict && result.and_then(|r| r.get("lintFailure")).and_then(JsonValue::as_str).is_some() {
        return (1, warning);
    }
    (if errors > 0 { diagnostic_exit } else { 0 }, warning)
}

fn fresh_warning(freshness: Option<&JsonValue>) -> Option<String> {
    let status = freshness
        .and_then(|f| f.get("status"))
        .and_then(|s| s.as_str())
        .unwrap_or("unverified");
    if matches!(status, "complete" | "not_applicable") {
        return None;
    }
    let detail = freshness
        .and_then(|f| f.get("detail"))
        .and_then(|d| d.as_str())
        .unwrap_or("The daemon did not confirm a TypeScript watch cycle covering the save");
    let files = freshness
        .and_then(|f| f.get("files"))
        .and_then(|f| f.as_array())
        .map(|files| {
            files.iter().filter_map(|f| f.as_str()).collect::<Vec<_>>().join(", ")
        })
        .unwrap_or_default();
    let suffix = if files.is_empty() {
        String::new()
    } else {
        format!(": {}", files)
    };
    Some(format!("Typecheck incomplete ({}): {}{}", status, detail, suffix))
}

fn handle_unreachable(strict: bool, err: &str) -> ExitCode {
    if strict {
        eprintln!("[shadow-check] Daemon unavailable: {}", err);
        ExitCode::from(1)
    } else {
        eprintln!("[shadow-check] Daemon offline — skipped diagnostics (run `shadow-check daemon start` or open Quiteer Loom)");
        ExitCode::SUCCESS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_antigravity_path_and_blocks_pnpm_typecheck() {
        assert_eq!(
            extract_files_from_hook_payload(r#"{"tool_input":{"Path":"src/components/user-card.vue"}}"#),
            vec!["src/components/user-card.vue".to_string()]
        );
        assert_eq!(
            extract_files_from_hook_payload(r#"{"Path":"src/App.vue"}"#),
            vec!["src/App.vue".to_string()]
        );
        assert!(is_redundant_lint_command(r#"{"tool_input":{"CommandLine":"pnpm typecheck"}}"#));
        assert!(is_redundant_lint_command(r#"{"tool_input":{"CommandLine":"pnpm exec eslint src/App.vue"}}"#));
        assert!(!is_redundant_lint_command(r#"{"tool_input":{"CommandLine":"git status"}}"#));
        assert!(!is_redundant_lint_command(r#"{"tool_input":{"Path":"README.md","content":"Run pnpm typecheck"}}"#));
        assert!(is_redundant_lint_command(r#"{"tool_input":{"cmd":"pnpm exec vue-tsc"}}"#));
    }

    #[test]
    fn guard_distinguishes_shell_commands_from_printed_arguments() {
        for command in [
            r#"{"tool_input":{"command":"printf '%s\\n' 'pnpm typecheck'"}}"#,
            r#"echo "text && pnpm exec eslint"; git status"#,
            r#"{"tool_input":{"cmd":["printf","%s","pnpm","typecheck"]}}"#,
            "git status # pnpm typecheck",
            "pnpm typecheck-docs",
        ] {
            assert!(!is_redundant_lint_command(command), "{command}");
        }
        for command in [
            "cd app && pnpm typecheck", "git status; npm run lint", "npx tsc --noEmit",
            r#"{"tool_input":{"cmd":["bash","-lc","cd app && pnpm exec eslint"]}}"#,
            r#"{"tool_input":{"cmd":["pnpm","exec","vue-tsc"]}}"#,
        ] {
            assert!(is_redundant_lint_command(command), "{command}");
        }
    }

    #[test]
    fn strict_fresh_fails_if_only_lint_is_unavailable() {
        let failed = parse_json(r#"{"lintFailure":"spawn oxlint ENOENT","summary":{"errorCount":0},"typecheckFreshness":{"status":"complete"}}"#).unwrap();
        assert_eq!(check_outcome(Some(&failed), true, true, 2).0, 1);
        assert_eq!(check_outcome(Some(&failed), true, false, 2).0, 0);
        let req = build_get_diagnostics_req(&["alpha.ts".into()], "hook-cli", true, Some("missing \"oxlint\""));
        let parsed = parse_json(&req).unwrap();
        assert_eq!(parsed.get("params").unwrap().get("lintFailure").unwrap().as_str(), Some("missing \"oxlint\""));
    }

    #[test]
    fn reports_incomplete_freshness_and_accepts_complete_checks() {
        for status in ["not_covered", "timeout", "checker_exited"] {
            let f = parse_json(&format!(
                r#"{{"status":"{}","detail":"fixture","files":["src/one.ts"]}}"#,
                status
            ))
            .unwrap();
            let warning = fresh_warning(Some(&f)).unwrap();
            assert!(warning.contains(status));
            assert!(warning.contains("src/one.ts"));
        }
        assert!(fresh_warning(None).unwrap().contains("unverified"));
        for status in ["complete", "not_applicable"] {
            let f = parse_json(&format!(r#"{{"status":"{}"}}"#, status)).unwrap();
            assert_eq!(fresh_warning(Some(&f)), None);
        }
    }

    #[test]
    fn fresh_exit_policy_retains_real_errors_and_fails_open_on_incomplete_hooks() {
        let bad = parse_json(r#"{"summary":{"errorCount":1},"typecheckFreshness":{"status":"complete"}}"#).unwrap();
        let clean = parse_json(r#"{"summary":{"errorCount":0},"typecheckFreshness":{"status":"complete"}}"#).unwrap();
        let stale = parse_json(r#"{"summary":{"errorCount":1},"typecheckFreshness":{"status":"timeout","lintErrorCount":0}}"#).unwrap();
        let lint = parse_json(r#"{"summary":{"errorCount":1},"typecheckFreshness":{"status":"timeout","lintErrorCount":1}}"#).unwrap();
        let legacy = parse_json(r#"{"summary":{"errorCount":0}}"#).unwrap();
        assert_eq!(check_outcome(Some(&bad), true, true, 2), (2, None));
        assert_eq!(check_outcome(Some(&clean), true, true, 2), (0, None));
        assert_eq!(check_outcome(Some(&stale), true, false, 2).0, 0);
        assert_eq!(check_outcome(Some(&stale), true, true, 2).0, 1);
        assert_eq!(check_outcome(Some(&lint), true, false, 3).0, 3);
        assert_eq!(check_outcome(Some(&stale), false, true, 2), (2, None));
        assert_eq!(check_outcome(Some(&legacy), true, false, 2).0, 0);
        assert_eq!(check_outcome(Some(&legacy), true, true, 2).0, 1);
    }

    #[test]
    fn extracts_claude_code_hook_file_path() {
        let payload = r#"{"tool_name":"Edit","tool_input":{"file_path":"src/App.vue"}}"#;
        assert_eq!(
            extract_files_from_hook_payload(payload),
            vec!["src/App.vue".to_string()]
        );
    }

    #[test]
    #[cfg(unix)]
    fn guard_preserves_posix_lease_paths_from_json_and_patch_headers() {
        let payload = r#"{"file_path":" a.ts ","files":["a.ts","src\\b.ts","src/b.ts"," "],"patch":"*** Update File:  c.ts \n+++ b/ d.ts \t\n+++ b/a b.ts\t2026-01-01\n"}"#;
        assert_eq!(
            extract_files_from_hook_payload(payload),
            vec![" a.ts ", " c.ts ", " d.ts ", "a b.ts", "a.ts", "src\\b.ts", "src/b.ts", " "]
        );
    }

    #[test]
    fn extracts_codex_apply_patch_paths() {
        let payload = r#"{"tool_name":"apply_patch","tool_input":{"input":"*** Begin Patch\n*** Update File: src/App.vue\n@@\n*** Add File: src/utils/new.ts\n*** End Patch"}}"#;
        assert_eq!(
            extract_files_from_hook_payload(payload),
            vec!["src/App.vue".to_string(), "src/utils/new.ts".to_string()]
        );
    }

    #[test]
    fn builds_valid_get_diagnostics_ndjson() {
        let req = build_get_diagnostics_req(&["src/App.vue".to_string()], "codex", false, None);
        let parsed = parse_json(&req).expect("request must be valid json");
        assert_eq!(
            parsed.get("method").and_then(|m| m.as_str()),
            Some("get_diagnostics")
        );
        assert_eq!(
            parsed
                .get("params")
                .and_then(|p| p.get("fresh"))
                .and_then(|v| v.as_bool()),
            Some(false)
        );
    }

    #[test]
    fn builds_fresh_get_diagnostics_ndjson() {
        let req = build_get_diagnostics_req(&[], "hook-cli", true, None);
        let parsed = parse_json(&req).expect("request must be valid json");
        assert_eq!(
            parsed
                .get("params")
                .and_then(|p| p.get("fresh"))
                .and_then(|v| v.as_bool()),
            Some(true)
        );
        assert!(parsed.get("params").and_then(|p| p.get("files")).is_none());
    }
}

#[cfg(test)]
mod test_workspace {
    use std::{env, fs, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};

    pub struct TempDir(pub PathBuf);

    impl TempDir {
        pub fn new(name: &str) -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let path = env::temp_dir().join(format!("loom-{name}-{}-{stamp}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
