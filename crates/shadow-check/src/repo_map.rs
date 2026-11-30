use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    "out",
    "target",
    ".nuxt",
    ".next",
    ".output",
    ".vite",
    ".cache",
    "coverage",
    "release",
    ".turbo",
    ".idea",
    ".vscode",
];

const SOURCE_EXTS: &[&str] = &[
    "ts", "tsx", "vue", "js", "jsx", "mjs", "cjs", "rs", "json", "toml", "css", "scss",
];

struct FileEntry {
    rel_path: String,
    score: i32,
    line_count: usize,
    symbols: Vec<String>,
}

fn load_gitignore_tokens(project_root: &Path) -> HashSet<String> {
    let mut ignored = HashSet::new();
    for d in IGNORED_DIRS {
        ignored.insert((*d).to_string());
    }
    if let Ok(raw) = fs::read_to_string(project_root.join(".gitignore")) {
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
                continue;
            }
            let cleaned = trimmed.trim_start_matches('/').trim_end_matches('/');
            if !cleaned.is_empty() && !cleaned.contains('*') {
                ignored.insert(cleaned.to_string());
            }
        }
    }
    ignored
}

fn extract_compact_symbols(rel_path: &str, content: &str) -> Vec<String> {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let mut symbols: Vec<String> = Vec::new();
    let mut seen = HashSet::new();

    let push_sym = |s: String, list: &mut Vec<String>, seen: &mut HashSet<String>| {
        if !s.is_empty() && seen.insert(s.clone()) && list.len() < 10 {
            list.push(s);
        }
    };

    for line in content.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("//") || t.starts_with('*') || t.starts_with("/*") {
            continue;
        }
        match ext {
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "vue" => {
                for prefix in [
                    "export async function ",
                    "export function ",
                    "export interface ",
                    "export type ",
                    "export class ",
                    "export enum ",
                    "export const ",
                ] {
                    if let Some(rest) = t.strip_prefix(prefix) {
                        let ident: String = rest
                            .chars()
                            .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$')
                            .collect();
                        if !ident.is_empty() {
                            let tag = if prefix.contains("function") {
                                format!("fn {}", ident)
                            } else if prefix.contains("interface") || prefix.contains("type") {
                                format!("type {}", ident)
                            } else if prefix.contains("class") {
                                format!("class {}", ident)
                            } else {
                                ident
                            };
                            push_sym(tag, &mut symbols, &mut seen);
                        }
                    }
                }
                if ext == "vue" {
                    if t.contains("defineProps") {
                        push_sym("defineProps".to_string(), &mut symbols, &mut seen);
                    }
                    if t.contains("defineEmits") {
                        push_sym("defineEmits".to_string(), &mut symbols, &mut seen);
                    }
                }
                if let Some(idx) = t.find("ipcMain.handle(") {
                    let after = &t[idx + "ipcMain.handle(".len()..];
                    if let Some(ch) = extract_first_quoted(after) {
                        push_sym(format!("ipc:{}", ch), &mut symbols, &mut seen);
                    }
                }
            }
            "rs" => {
                if t.starts_with("#[tauri::command]") {
                    push_sym("#[tauri::command]".to_string(), &mut symbols, &mut seen);
                }
                for prefix in [
                    "pub async fn ",
                    "pub fn ",
                    "pub struct ",
                    "pub enum ",
                    "pub trait ",
                ] {
                    if let Some(rest) = t.strip_prefix(prefix) {
                        let ident: String = rest
                            .chars()
                            .take_while(|c| c.is_alphanumeric() || *c == '_')
                            .collect();
                        if !ident.is_empty() {
                            let tag = if prefix.contains("fn") {
                                format!("fn {}", ident)
                            } else if prefix.contains("struct") {
                                format!("struct {}", ident)
                            } else if prefix.contains("enum") {
                                format!("enum {}", ident)
                            } else {
                                format!("trait {}", ident)
                            };
                            push_sym(tag, &mut symbols, &mut seen);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    symbols
}

fn extract_first_quoted(s: &str) -> Option<String> {
    let quote = s.chars().find(|c| *c == '\'' || *c == '"')?;
    let start = s.find(quote)? + 1;
    let rest = &s[start..];
    let end = rest.find(quote)?;
    Some(rest[..end].to_string())
}

fn score_file(rel_path: &str, focus_paths: &[String]) -> i32 {
    let lower = rel_path.to_lowercase();
    let mut score: i32 = 10;

    for f in focus_paths {
        let nf = f.trim().trim_start_matches("./").replace('\\', "/").to_lowercase();
        if !nf.is_empty() && (lower == nf || lower.starts_with(&format!("{}/", nf)) || lower.contains(&nf)) {
            score += 200;
        }
    }

    if lower.ends_with("package.json") || lower.ends_with("cargo.toml") {
        score += 40;
    }
    if lower.ends_with("app.vue")
        || lower.ends_with("main.ts")
        || lower.ends_with("main.rs")
        || lower.ends_with("lib.rs")
        || lower.ends_with("index.ts")
    {
        score += 35;
    }
    if lower.contains("/router") || lower.contains("/store") || lower.contains("/ipc") || lower.contains("/api") {
        score += 25;
    }
    let depth = rel_path.matches('/').count() as i32;
    score -= depth * 2;
    score
}

fn walk_collect(
    root: &Path,
    current: &Path,
    depth: usize,
    max_depth: usize,
    ignored: &HashSet<String>,
    focus_paths: &[String],
    out: &mut Vec<FileEntry>,
) {
    if depth > max_depth || out.len() >= 1200 {
        return;
    }
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|x| x.path())).collect();
    paths.sort();

    for path in paths {
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if ignored.contains(name) || (name.starts_with('.') && name != ".env.example") {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if ignored.contains(&rel) {
            continue;
        }

        if path.is_dir() {
            walk_collect(root, &path, depth + 1, max_depth, ignored, focus_paths, out);
        } else if path.is_file() {
            let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
            if !SOURCE_EXTS.contains(&ext) {
                continue;
            }
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            if meta.len() > 512 * 1024 {
                continue;
            }
            let content = fs::read_to_string(&path).unwrap_or_default();
            let line_count = content.lines().count();
            let symbols = extract_compact_symbols(&rel, &content);
            let score = score_file(&rel, focus_paths);
            out.push(FileEntry {
                rel_path: rel,
                score,
                line_count,
                symbols,
            });
        }
    }
}


fn collect_via_git_ls_files(
    root: &Path,
    max_depth: usize,
    focus_paths: &[String],
    out: &mut Vec<FileEntry>,
) -> bool {
    let output = match Command::new("git")
        .args([
            "-C",
            &root.to_string_lossy(),
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
        ])
        .output()
    {
        Ok(o) if o.status.success() => o,
        _ => return false,
    };

    let mut rel_paths: Vec<String> = output
        .stdout
        .split(|&b| b == 0)
        .filter(|slice| !slice.is_empty())
        .map(|slice| String::from_utf8_lossy(slice).replace('\\', "/"))
        .collect();
    rel_paths.sort();

    for rel in rel_paths {
        if out.len() >= 1200 {
            break;
        }
        let depth = rel.matches('/').count();
        if depth > max_depth {
            continue;
        }
        if rel.split('/').any(|seg| IGNORED_DIRS.contains(&seg)) {
            continue;
        }
        let full_path = root.join(&rel);
        let ext = full_path.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !SOURCE_EXTS.contains(&ext) {
            continue;
        }
        let Ok(meta) = fs::metadata(&full_path) else {
            continue;
        };
        if !meta.is_file() || meta.len() > 512 * 1024 {
            continue;
        }
        let content = fs::read_to_string(&full_path).unwrap_or_default();
        let line_count = content.lines().count();
        let symbols = extract_compact_symbols(&rel, &content);
        let score = score_file(&rel, focus_paths);
        out.push(FileEntry {
            rel_path: rel,
            score,
            line_count,
            symbols,
        });
    }
    true
}

/// 生成 Token 预算受控的仓库结构与符号地图（吸收 atlas 的焦点排序与目录压缩思想）
pub fn generate_repo_map(
    project_root: &str,
    focus_paths: &[String],
    token_budget: usize,
    max_depth: usize,
) -> String {
    let root = Path::new(project_root);
    if !root.exists() {
        return format!("[Repo Map Error] Project root not found: {}", project_root);
    }
    let mut entries: Vec<FileEntry> = Vec::new();
    if !collect_via_git_ls_files(root, max_depth, focus_paths, &mut entries) {
        let ignored = load_gitignore_tokens(root);
        walk_collect(root, root, 0, max_depth, &ignored, focus_paths, &mut entries);
    }

    let total_files = entries.len();
    entries.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.rel_path.cmp(&b.rel_path)));

    let char_budget = token_budget.max(200) * 4;
    let mut lines: Vec<String> = Vec::new();
    let mut used_chars: usize = 0;
    let mut shown: usize = 0;

    for entry in &entries {
        let line = if entry.symbols.is_empty() {
            format!("{} ({}L)", entry.rel_path, entry.line_count)
        } else {
            format!("{} ({}L) :: {}", entry.rel_path, entry.line_count, entry.symbols.join(", "))
        };
        if used_chars + line.len() + 1 > char_budget && shown > 0 {
            break;
        }
        used_chars += line.len() + 1;
        lines.push(line);
        shown += 1;
    }

    lines.sort();
    let est_tokens = (used_chars + 3) / 4;
    let focus_label = if focus_paths.is_empty() {
        "none".to_string()
    } else {
        focus_paths.join(",")
    };
    let mut header = format!(
        "[Repo Map: {}/{} files, ~{} tokens, focus={}]",
        shown, total_files, est_tokens, focus_label
    );
    if shown < total_files {
        header.push_str(&format!(
            "\n(Truncated to budget; pass --focus <dir> or --budget <n> to drill down)"
        ));
    }
    if lines.is_empty() {
        format!("{}\n(No source files matched)", header)
    } else {
        format!("{}\n{}", header, lines.join("\n"))
    }
}

/// 剥离函数实现体、仅保留导入/类型/签名/Vue 骨架（吸收 rskim 的极简读代码思想）
pub fn skim_file_skeleton(project_root: &str, file_arg: &str) -> Result<String, String> {
    let target = {
        let p = PathBuf::from(file_arg);
        if p.is_absolute() {
            p
        } else {
            Path::new(project_root).join(p)
        }
    };
    let raw = fs::read_to_string(&target)
        .map_err(|e| format!("Failed to read {}: {}", target.display(), e))?;
    let ext = target.extension().and_then(|s| s.to_str()).unwrap_or("");
    let total_lines = raw.lines().count();
    let mut out: Vec<String> = Vec::new();

    if ext == "vue" {
        let mut in_template = false;
        let mut in_style = false;
        let mut template_lines = 0usize;
        let mut style_lines = 0usize;
        let mut brace_depth: i32 = 0;

        for (idx, line) in raw.lines().enumerate() {
            let ln = idx + 1;
            let trimmed = line.trim();
            if trimmed.starts_with("<template") {
                in_template = true;
                template_lines = 1;
                out.push(format!("{:>4} | {}", ln, line));
                continue;
            }
            if in_template {
                template_lines += 1;
                if trimmed.starts_with("</template>") {
                    in_template = false;
                    out.push(format!("     |   /* ... template ({} lines omitted) ... */", template_lines));
                    out.push(format!("{:>4} | {}", ln, line));
                }
                continue;
            }
            if trimmed.starts_with("<style") {
                in_style = true;
                style_lines = 1;
                continue;
            }
            if in_style {
                style_lines += 1;
                if trimmed.starts_with("</style>") {
                    in_style = false;
                    out.push(format!("     | /* <style> ({} lines omitted) */", style_lines));
                }
                continue;
            }

            let opens = line.chars().filter(|c| *c == '{').count() as i32;
            let closes = line.chars().filter(|c| *c == '}').count() as i32;
            if brace_depth == 0 || trimmed.starts_with("<script") || trimmed.starts_with("</script") {
                if opens > closes && (trimmed.contains("function ") || trimmed.contains("=> {")) {
                    out.push(format!("{:>4} | {} /* ... */ }}", ln, line.trim_end()));
                } else {
                    out.push(format!("{:>4} | {}", ln, line));
                }
            }
            brace_depth = (brace_depth + opens - closes).max(0);
        }
    } else {
        let mut brace_depth: i32 = 0;
        let mut omitted_block = false;
        for (idx, line) in raw.lines().enumerate() {
            let ln = idx + 1;
            let trimmed = line.trim();
            let opens = line.chars().filter(|c| *c == '{').count() as i32;
            let closes = line.chars().filter(|c| *c == '}').count() as i32;

            let is_top_decl = brace_depth == 0
                || (brace_depth == 1
                    && (trimmed.starts_with("pub ")
                        || trimmed.starts_with("fn ")
                        || trimmed.starts_with("async fn ")
                        || trimmed.starts_with("export ")
                        || trimmed.starts_with("interface ")
                        || trimmed.starts_with("type ")
                        || trimmed.starts_with("struct ")
                        || trimmed.starts_with("enum ")
                        || trimmed.starts_with("#[")));

            if is_top_decl {
                omitted_block = false;
                out.push(format!("{:>4} | {}", ln, line));
            } else if !omitted_block && brace_depth >= 1 {
                omitted_block = true;
                out.push(format!("{:>4} |   /* ... body omitted ... */", ln));
            }
            brace_depth = (brace_depth + opens - closes).max(0);
        }
    }

    let kept_lines = out.len();
    let ratio = if total_lines > 0 {
        100usize.saturating_sub((kept_lines * 100) / total_lines)
    } else {
        0
    };
    Ok(format!(
        "[Skim: {} ({} -> {} lines, ~{}% smaller)]\n{}",
        file_arg,
        total_lines,
        kept_lines,
        ratio,
        out.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_map_excludes_ignored_generated_typescript() {
        let root = crate::test_workspace::TempDir::new("map");
        let dir = &root.0;
        assert!(std::process::Command::new("git").args(["init", "--quiet"])
            .current_dir(dir).status().unwrap().success());
        fs::write(dir.join(".gitignore"), "*.generated.ts\n").unwrap();
        fs::write(dir.join("api.generated.ts"), "export const generated = 1;").unwrap();
        fs::write(dir.join("api.ts"), "export const keep = 1;").unwrap();

        let map = generate_repo_map(dir.to_str().unwrap(), &[], 1000, 5);
        assert!(map.contains("api.ts"), "{map}");
        assert!(!map.contains("api.generated.ts"), "{map}");
    }
}
