use serde_json::Value;

pub fn claude_profile(old: &str, generated: &str) -> Result<String, String> {
    let mut profile: Value = serde_json::from_str(if old.is_empty() { "{}" } else { old }).map_err(|e| e.to_string())?;
    let generated: Value = serde_json::from_str(generated).map_err(|e| e.to_string())?;
    let servers = profile.as_object_mut().ok_or("Claude 用户配置应为对象")?
        .entry("mcpServers").or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or("mcpServers 应为对象")?;
    let incoming = generated["mcpServers"].as_object().ok_or("缺少 mcpServers")?;
    for (name, desired) in incoming {
        if name != "shadow-toolchain" && servers.contains_key(name) { continue; }
        let server = servers.entry(name).or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or("同名 MCP 配置无效")?;
        if server.contains_key("url") || server.get("type").is_some_and(|v| v != "stdio") {
            return Err(format!("同名 MCP 配置冲突：{name}"));
        }
        let fields = desired.as_object().ok_or("生成的 MCP 配置应为对象")?;
        for (key, value) in fields { server.insert(key.clone(), value.clone()); }
    }
    Ok(serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())? + "\n")
}

pub fn merge_hooks(old: &str, generated: &str) -> Result<String, String> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_setup_preserves_user_permissions_hooks_and_servers() {
        let old = r#"{"model":"personal","permissions":{"deny":["Bash"]},"hooks":{"Stop":[{"handler":"user"}],"SessionStart":[{"handler":"first"}]}}"#;
        let generated = r#"{"hooks":{"SessionStart":[{"handler":"loom"}]}}"#;
        let once = merge_hooks(old, generated).unwrap();
        assert_eq!(merge_hooks(&once, generated).unwrap(), once);
        let doc: Value = serde_json::from_str(&once).unwrap();
        assert_eq!(doc["model"], "personal");
        assert_eq!(doc["permissions"]["deny"][0], "Bash");
        assert_eq!(doc["hooks"]["Stop"][0]["handler"], "user");
        assert_eq!(doc["hooks"]["SessionStart"][0]["handler"], "first");
        let mcp = r#"{"mcpServers":{"shadow-toolchain":{"command":"shadow-mcp","args":[]}}}"#;
        let profile = claude_profile(r#"{"mcpServers":{"mine":{"command":"other"}}}"#, mcp).unwrap();
        let active: Value = serde_json::from_str(&profile).unwrap();
        assert_eq!(active["mcpServers"]["mine"]["command"], "other");
        assert!(claude_profile(r#"{"mcpServers":{"shadow-toolchain":{"type":"http","url":"https://example.invalid"}}}"#, mcp).is_err());
        assert!(merge_hooks(r#"{"hooks":{"SessionStart":{}}}"#, generated).is_err());
    }
}
