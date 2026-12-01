//! Exclusive sibling backups for configuration writers.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn backup_existing(path: &Path) -> io::Result<Option<PathBuf>> {
    let mut src = match fs::File::open(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    let mut stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    loop {
        let mut name = path.as_os_str().to_owned();
        name.push(format!(".bak.{stamp}"));
        let bak = PathBuf::from(name);
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&bak) {
            Ok(mut dest) => {
                if let Err(e) = io::copy(&mut src, &mut dest).and_then(|_| dest.sync_all()) {
                    drop(dest);
                    let _ = fs::remove_file(&bak);
                    return Err(e);
                }
                return Ok(Some(bak));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => stamp += 1,
            Err(e) => return Err(e),
        }
    }
}
