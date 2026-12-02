use crate::daemon_manager::{stop_all_managed_daemons, ManagedDaemons};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct DesktopUpdate(tauri::async_runtime::Mutex<Option<Update>>);

fn cache(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("updates"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_desktop_update(
    app: AppHandle,
    state: State<'_, DesktopUpdate>,
) -> Result<Value, String> {
    let current = app.package_info().version.to_string();
    let Some(key) = option_env!("LOOM_UPDATER_PUBLIC_KEY").filter(|s| !s.trim().is_empty()) else {
        return Ok(json!({ "status":"unconfigured", "current":current }));
    };
    let mut slot = state.0.try_lock().map_err(|_| "更新操作正在进行")?;
    let on_exit = app.clone();
    let updater = app
        .updater_builder()
        .pubkey(key.trim())
        .timeout(Duration::from_secs(20))
        .on_before_exit(move || stop_all_managed_daemons(&on_exit.state::<ManagedDaemons>()))
        .build()
        .map_err(|e| e.to_string())?;
    let dir = cache(&app)?;
    let file = dir.join("package.bin");
    let (mut update, offline) = match updater.check().await {
        Ok(Some(update)) => (update, false),
        Ok(None) => {
            *slot = None;
            let _ = fs::remove_file(file);
            let _ = fs::remove_file(dir.join("release.json"));
            return Ok(json!({ "status":"current", "current":current }));
        }
        Err(error) => {
            let saved = fs::read(dir.join("release.json"))
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .and_then(|metadata| updater.restore_update(metadata).ok().flatten())
                .ok_or_else(|| format!("无法检查更新：{}", error))?;
            (saved, true)
        }
    };
    update.timeout = Some(Duration::from_secs(600));
    let verify = update.clone();
    let ready = tauri::async_runtime::spawn_blocking(move || {
        fs::read(file).is_ok_and(|bytes| verify.verify(&bytes).is_ok())
    })
    .await
    .map_err(|e| e.to_string())?;
    if offline && !ready {
        return Err("无法连接发布服务，缓存包也未通过签名校验。请联网后重试。".into());
    }
    let result = json!({ "status":if ready { "ready" } else { "available" }, "current":current,
        "version":update.version, "notes":if offline { "" } else { update.body.as_deref().unwrap_or("") } });
    *slot = Some(update);
    Ok(result)
}

fn save_atomic(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(dir.join(name))?;
    Ok(())
}

#[tauri::command]
pub async fn download_desktop_update(
    app: AppHandle,
    state: State<'_, DesktopUpdate>,
    version: String,
    progress: Channel<Value>,
) -> Result<(), String> {
    let slot = state.0.try_lock().map_err(|_| "更新操作正在进行")?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("请重新检查更新版本")?;
    let dir = cache(&app)?;
    let mut received = 0u64;
    let mut last = std::time::Instant::now();
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                if last.elapsed() >= Duration::from_millis(150) || Some(received) == total {
                    let _ = progress.send(json!({ "received":received, "total":total }));
                    last = std::time::Instant::now();
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("下载或签名校验失败：{}", e))?;
    let metadata = serde_json::to_vec(&update.raw_json).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> std::io::Result<()> {
        fs::create_dir_all(&dir)?;
        save_atomic(&dir, "package.bin", &bytes)?;
        save_atomic(&dir, "release.json", &metadata)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("保存更新包失败：{}", e))
}

#[tauri::command]
pub async fn restart_desktop_update(
    app: AppHandle,
    state: State<'_, DesktopUpdate>,
    version: String,
) -> Result<(), String> {
    let slot = state.0.try_lock().map_err(|_| "更新操作正在进行")?;
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("请重新检查更新版本")?
        .clone();
    let file = cache(&app)?.join("package.bin");
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let bytes = fs::read(&file).map_err(|_| "找不到已下载的包，请重新下载")?;
        update
            .install(bytes)
            .map_err(|e| format!("安装失败：{}", e))?;
        let _ = fs::remove_file(file);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    stop_all_managed_daemons(&app.state::<ManagedDaemons>());
    app.restart();
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    // Only the public half of a disposable test key and its version-bound signature.
    const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDIxQTg5MDBCNjJEQjA3QzMKUldUREI5dGlDNUNvSWJBd1BKYURaVHFkeUgyVnhiSTgrSTZpR3Rtbnhwc2ZYVHB1MXZZUEhMSjkK";
    const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVUREI5dGlDNUNvSWRTcWN3WHlWV2F3TWRscERsY2VzNEhkZEVRRGtsZjBiS29SVVlCSkJtaE0rZFhzMXN0NDhyM0E2OWdzd2MybUdwTUs1QXA3djM2S2dueTN3dzhQM3dzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk2MjM5NjI0CWZpbGU6Zml4dHVyZS5BcHBJbWFnZQl2ZXJzaW9uOjkuOC43CnN5OGl0UXJtK2NNSm16aHQyRVYzb0Q1U2FrWTVnRHgvdHBjNHFBbGFNMmdhMEFWaXdzbFJySXpWY3Z1NWFUcmVZZ2RnR3hmbG5na1RlOFVmQlNDbkR3PT0K";
    const PACKAGE: &[u8] =
        b"\x7fELFLoom test package for verifying isolated AppImage file replacement";

    #[test]
    fn verifies_cached_installers_and_rejects_wrong_version_or_damaged_bytes() {
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert("updater".into(), json!({
            "pubkey": KEY, "requireSignedVersion": true, "endpoints": ["https://example.invalid/latest.json"]
        }));
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("temporary.AppImage");
        fs::write(&binary, b"previous").unwrap();
        let updater = app
            .updater_builder()
            .target("test")
            .executable_path(&binary)
            .build()
            .unwrap();
        let manifest = |version: &str| {
            json!({
                "version": version,
                "platforms": {"test": {"url":"https://example.invalid/test.AppImage","signature": SIGNATURE}}
            })
        };
        let good = updater.restore_update(manifest("9.8.7")).unwrap().unwrap();
        let wrong = updater.restore_update(manifest("9.8.8")).unwrap().unwrap();
        assert!(wrong.verify(PACKAGE).is_err());
        assert!(good.install(b"damaged").is_err());
        assert_eq!(fs::read(&binary).unwrap(), b"previous");
        good.verify(PACKAGE).unwrap();
        // In cargo tests bundle type is unset and Tauri uses its AppImage installer.
        if tauri::utils::platform::bundle_type().is_none() {
            good.install(PACKAGE).unwrap();
            assert_eq!(fs::read(binary).unwrap(), PACKAGE);
        }
    }
}
