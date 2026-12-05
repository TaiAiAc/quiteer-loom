use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde_json::Value;
use toml_edit::{DocumentMut, Item, Table};

pub fn codex_toml(old: &str, generated: &str) -> Result<String, String> {
    let mut doc: DocumentMut = old.parse().map_err(|e| format!("config.toml: {e}"))?;
    let desired: DocumentMut = generated.parse().map_err(|e| format!("MCP TOML: {e}"))?;
    let servers = doc.entry("mcp_servers").or_insert(Item::Table(Table::new()))
        .as_table_like_mut().ok_or("mcp_servers 应为表")?;
    let server = servers.entry("shadow-toolchain").or_insert(Item::Table(Table::new()))
        .as_table_like_mut().ok_or("shadow-toolchain 应为表")?;
    if ["url", "http_headers", "env_http_headers", "bearer_token_env_var"].iter().any(|key| server.contains_key(key)) {
        return Err("同名 shadow-toolchain 已配置为 HTTP MCP。请先重命名或移除该绑定，再接入本地 stdio。".into());
    }
    for key in ["command", "args"] {
        server.insert(key, desired["mcp_servers"]["shadow-toolchain"][key].clone());
    }
    Ok(doc.to_string())
}

pub fn codex_hooks(old: &str, generated: &str) -> Result<String, String> {
    let mut doc: Value = serde_json::from_str(if old.trim().is_empty() { "{}" } else { old })
        .map_err(|e| format!("hooks.json: {e}"))?;
    let root = doc.as_object_mut().ok_or("hooks.json 应为对象")?;
    let hooks = root.entry("hooks").or_insert_with(|| serde_json::json!({}))
        .as_object_mut().ok_or("hooks 应为对象")?;
    let desired: Value = serde_json::from_str(generated).map_err(|e| e.to_string())?;
    for (event, rows) in desired["hooks"].as_object().ok_or("缺少生成的 hooks")? {
        let list = hooks.entry(event).or_insert_with(|| serde_json::json!([]))
            .as_array_mut().ok_or_else(|| format!("hooks.{event} 应为数组"))?;
        for row in rows.as_array().ok_or("生成的 hooks 应为数组")? {
            if !list.contains(row) { list.push(row.clone()); }
        }
    }
    Ok(serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())? + "\n")
}

pub fn rules(old: &str, desired: &str) -> Result<String, String> {
    const START: &str = "<!-- quiteer-loom:begin -->";
    const END: &str = "<!-- quiteer-loom:end -->";
    let block = format!("{START}\n{}\n{END}", desired.trim_end());
    match (old.find(START), old.find(END)) {
        (None, None) if old.is_empty() || old.trim_end() == desired.trim_end() => Ok(block + "\n"),
        (None, None) => Ok(format!("{old}\n\n{block}\n")),
        (Some(a), Some(b)) if a < b && old.matches(START).count() == 1 && old.matches(END).count() == 1 => {
            Ok(format!("{}{}{}", &old[..a], block, &old[b + END.len()..]))
        }
        _ => Err("Loom 规则标记不完整或重复".into()),
    }
}

pub struct Plan { file: PathBuf, before: Option<String>, after: String }

fn read(file: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", file.display())),
    }
}

pub fn plan(file: &Path, merge: impl FnOnce(&str) -> Result<String, String>) -> Result<Plan, String> {
    if file.is_symlink() { return Err(format!("配置文件为符号链接: {}", file.display())); }
    let before = read(file)?;
    let after = merge(before.as_deref().unwrap_or("")).map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(Plan { file: file.into(), before, after })
}

fn replace(file: &Path, text: &str) -> std::io::Result<()> {
    let parent = file.parent().ok_or(ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    if let Ok(metadata) = fs::metadata(file) { temp.as_file().set_permissions(metadata.permissions())?; }
    temp.write_all(text.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist(file)?;
    Ok(())
}

pub fn publish(plans: &[Plan]) -> Result<(), String> {
    let mut written: Vec<&Plan> = Vec::new();
    for p in plans {
        let result = (|| {
            if read(&p.file)? != p.before { return Err("文件已在准备期间变更".to_string()); }
            if p.before.as_ref() == Some(&p.after) { return Ok(()); }
            shadow_core::backup::backup_existing(&p.file).map_err(|e| e.to_string())?;
            replace(&p.file, &p.after).map_err(|e| e.to_string())?;
            written.push(p);
            Ok(())
        })();
        if let Err(e) = result {
            let mut messages = vec![format!("写入 {} 失败: {e}", p.file.display())];
            for previous in written.into_iter().rev() {
                let path = &previous.file;
                let rollback = read(path).and_then(|current| {
                    if current.as_ref() != Some(&previous.after) { return Err("文件已被其他进程修改".to_string()); }
                    match &previous.before {
                        Some(old) => replace(path, old),
                        None => fs::remove_file(path),
                    }.map_err(|err| err.to_string())
                });
                messages.push(match rollback {
                    Ok(()) => format!("已回滚 {}", path.display()),
                    Err(err) => format!("回滚失败 {}: {err}", path.display()),
                });
            }
            return Err(messages.join("\n"));
        }
    }
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollback_preserves_existing_rules_and_concurrent_edits() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        fs::write(&first, "original").unwrap();
        let plans = [plan(&first, |old| rules(old, "new")).unwrap(),
                     plan(&second, |old| rules(old, "new")).unwrap()];
        fs::write(&second, "concurrent").unwrap();
        let error = publish(&plans).unwrap_err();
        assert!(error.contains("已回滚"));
        assert_eq!(fs::read_to_string(first).unwrap(), "original");
        assert_eq!(fs::read_to_string(second).unwrap(), "concurrent");
    }
}
