use serde_json::Value;
use std::path::{Path, PathBuf};

// Resolve only content-addressed files inside this project's own cache. Paths in
// old todos.json files may point to a previous cache location.
fn cached_image(pool: &Path, attachment: &Value) -> Option<PathBuf> {
    let sha = attachment.get("sha256")?.as_str()?;
    if sha.len() != 64 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let stored = attachment.get("path")?.as_str()?;
    let ext = Path::new(stored).extension()?.to_str()?;
    if !matches!(ext, "png" | "jpg" | "webp" | "gif" | "svg") {
        return None;
    }
    let file = pool.join(format!("{}.{}", &sha[..16], ext));
    let resolved = file.canonicalize().ok()?;
    (resolved == file && resolved.is_file()).then_some(resolved)
}

pub fn with_preview_paths(
    reply: &str,
    cache: &Path,
    project_hash: &str,
    mut allow: impl FnMut(&Path) -> bool,
) -> Result<String, String> {
    let mut data: Value = serde_json::from_str(reply).map_err(|e| e.to_string())?;
    let hash = data.pointer("/result/todoProjectHash").and_then(Value::as_str)
        .filter(|h| h.len() == 16 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .unwrap_or(project_hash).to_owned();
    let Some(todos) = data.pointer_mut("/result/todos").and_then(Value::as_array_mut) else {
        return Ok(reply.to_owned());
    };
    let pool = cache.canonicalize().ok()
        .map(|p| p.join(hash).join("assets-pool"));
    for todo in todos {
        if let Some(attachments) = todo.get_mut("attachments").and_then(Value::as_array_mut) {
            for att in attachments {
                if let Some(obj) = att.as_object_mut() {
                    obj.remove("previewPath");
                }
                if let Some(file) = pool.as_ref().and_then(|p| cached_image(p, att)) {
                    if allow(&file) {
                        att["previewPath"] = Value::from(file.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    Ok(data.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn only_existing_project_cache_images_get_a_preview_path() {
        let root = std::env::temp_dir().join(super::super::next_id("loom-thumbnail"));
        let pool = root.join("project/assets-pool");
        fs::create_dir_all(&pool).unwrap();
        let sha = "ab".repeat(32);
        let image = pool.join(format!("{}.png", &sha[..16]));
        fs::write(&image, b"fixture").unwrap();
        let outside = root.join("other.png");
        fs::write(&outside, b"other").unwrap();
        let reply = json!({"ok": true, "result": {"todos": [{"attachments": [
            {"path": "/old-cache/picture.png", "sha256": sha},
            {"path": outside, "sha256": "cd".repeat(32), "previewPath": outside}
        ]}]}});
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, pool.join("cdcdcdcdcdcdcdcd.png")).unwrap();
        let mut granted = Vec::new();
        let result = with_preview_paths(&reply.to_string(), &root, "project", |p| {
            granted.push(p.to_owned());
            true
        }).unwrap();
        let expected = image.canonicalize().unwrap();
        assert_eq!(granted, vec![expected.clone()]);
        let value: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(value.pointer("/result/todos/0/attachments/0/previewPath").unwrap(), &json!(expected));
        assert!(value.pointer("/result/todos/0/attachments/1/previewPath").is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
