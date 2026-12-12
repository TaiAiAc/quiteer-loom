//! 影子工作区路径解析模块，与 TypeScript 端 `src/workspace/shadow-workspace.ts` 保持字节级一致。

use crate::sha256::sha256_hex;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

// Resolve existing ancestors before creating anything, including when a cache symlink points into the host.
pub fn physical_destination(path: &Path) -> std::io::Result<PathBuf> {
    match fs::canonicalize(path) {
        Ok(p) => Ok(p),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !path.is_symlink() => {
            match (path.parent(), path.file_name()) {
                (Some(parent), Some(name)) => Ok(physical_destination(parent)?.join(name)),
                _ => Err(e),
            }
        }
        Err(e) => Err(e),
    }
}

#[derive(Debug, Clone)]
pub struct WorkspaceEndpoint {
    pub project_root: String,
    pub project_hash: String,
    pub socket_path: String,
}

pub fn resolve_canonical_path(target: &Path) -> String {
    let abs = if target.is_absolute() {
        target.to_path_buf()
    } else {
        env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(target)
    };

    let resolved = fs::canonicalize(&abs).unwrap_or(abs);
    let raw = resolved.to_string_lossy().to_string();

    // Windows 下 fs::canonicalize 会附带 `\\?\` 前缀，需剥离以与 Node.js fs.realpathSync 哈希对齐
    #[cfg(windows)]
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }

    raw
}

pub fn compute_project_hash(canonical_root: &str) -> String {
    sha256_hex(canonical_root.as_bytes())[..16].to_string()
}

/// Read the same workspace setting used by the daemon plugin registry.
pub fn plugin_is_enabled(home: &Path, canonical_root: &str, id: &str) -> bool {
    let file = home
        .join(".config/quiteer-loom/plugin-settings")
        .join(compute_project_hash(canonical_root))
        .join(format!("{id}.json"));
    match fs::read_to_string(file) {
        Ok(text) => crate::json::parse_json(&text).ok().is_some_and(|value| {
            value.get("enabled").and_then(crate::json::JsonValue::as_bool) == Some(true)
                && matches!(value.get("values"), Some(crate::json::JsonValue::Object(_)))
        }),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

/// Native consumers share the workspace toggle written by the plugin market.
pub fn workspace_plugin_enabled(project: &Path, id: &str) -> bool {
    let primary = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let alternate = if cfg!(windows) { "HOME" } else { "USERPROFILE" };
    let Some(home) = env::var_os(primary).or_else(|| env::var_os(alternate)) else { return false; };
    plugin_is_enabled(Path::new(&home), &resolve_canonical_path(project), id)
}

pub fn resolve_cache_base_dir(explicit: Option<&str>) -> PathBuf {
    if let Some(dir) = explicit {
        return PathBuf::from(dir);
    }
    if let Ok(env_dir) = env::var("SHADOW_TOOLCHAIN_CACHE_DIR") {
        if !env_dir.is_empty() {
            return PathBuf::from(env_dir);
        }
    }
    if let Ok(xdg) = env::var("XDG_CACHE_HOME") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("shadow-toolchain");
        }
    }
    let home = env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".cache").join("shadow-toolchain")
}

pub fn resolve_workspace_endpoint(project_root: &str, _cache_dir: Option<&str>) -> WorkspaceEndpoint {
    let canonical = resolve_canonical_path(Path::new(project_root));
    let project_hash = compute_project_hash(&canonical);

    #[cfg(windows)]
    let socket_path = format!(r"\\.\pipe\shadow-toolchain-{}", project_hash);

    #[cfg(not(windows))]
    let socket_path = resolve_cache_base_dir(_cache_dir)
        .join(&project_hash)
        .join("daemon.sock")
        .to_string_lossy()
        .to_string();

    WorkspaceEndpoint {
        project_root: canonical,
        project_hash,
        socket_path,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_length_is_16_hex_chars() {
        let h = compute_project_hash("/tmp/example-vue-project");
        assert_eq!(h.len(), 16);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }
}
