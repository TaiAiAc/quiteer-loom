pub mod skills;
pub mod backup;
pub mod ipc;
pub mod json;
pub mod sha256;
pub mod workspace;
pub mod plugin;

/// Desktop distributions place the Node executable next to the toolchain's dist directory.
pub fn bundled_node(script: &std::path::Path) -> Option<std::path::PathBuf> {
    let root = script.ancestors().nth(3)?;
    let bin = root.join("bin").join(format!("node{}", std::env::consts::EXE_SUFFIX));
    bin.is_file().then_some(bin)
}
pub mod history;
