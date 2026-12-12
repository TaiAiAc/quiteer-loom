use std::process::Command;

const SNAPSHOT_REFS: &str = "refs/quiteer-snapshots";

pub fn list_snapshot_refs(
    project_root: &str,
    by_ref: bool,
    deadline: std::time::Instant,
) -> Result<String, String> {
    let (sort, format) = if by_ref {
        (
            "--sort=-version:refname",
            "--format=%(objectname:short)  %(refname:short)",
        )
    } else {
        (
            "--sort=-committerdate",
            "--format=%(refname) %(objectname:short)",
        )
    };
    let output = shadow_core::plugin::output(
        Command::new("git").args([
            "-C",
            project_root,
            "for-each-ref",
            sort,
            format,
            SNAPSHOT_REFS,
        ]),
        deadline,
    )
    .map_err(|e| format!("列出快照失败: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "列出快照失败: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}
