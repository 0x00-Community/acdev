use std::path::Path;

use objc2::runtime::AnyObject;
use objc2_foundation::{NSDictionary, NSString, NSURL, NSURLQuarantinePropertiesKey};

const AGENT: &str = "LSQuarantineAgentName";
const KIND: &str = "LSQuarantineType";
const WEB_DOWNLOAD: &str = "LSQuarantineTypeWebDownload";

pub(crate) fn mark(path: &Path) {
    if let Err(e) = mark_one(path) {
        log::warn!("host window: {} is not marked as downloaded: {e}", path.display());
    }
    let Ok(info) = std::fs::symlink_metadata(path) else { return };
    if !info.is_dir() {
        return;
    }
    for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
        mark(&entry.path());
    }
}

fn mark_one(path: &Path) -> Result<(), String> {
    let url = NSURL::from_file_path(path).ok_or("not a file path")?;
    let keys = [NSString::from_str(AGENT), NSString::from_str(KIND)];
    let values = [NSString::from_str("Dopame"), NSString::from_str(WEB_DOWNLOAD)];
    let properties = NSDictionary::<NSString, AnyObject>::from_slices(&[&*keys[0], &*keys[1]], &[values[0].as_ref(), values[1].as_ref()]);
    unsafe { url.setResourceValue_forKey_error(Some(&properties), NSURLQuarantinePropertiesKey) }.map_err(|e| e.localizedDescription().to_string())
}

#[cfg(test)]
pub(crate) fn quarantined(path: &Path) -> Option<String> {
    let out = std::process::Command::new("xattr").args(["-p", "com.apple.quarantine"]).arg(path).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_and_everything_in_a_folder_get_the_download_mark() {
        let dir = std::env::temp_dir().join(format!("acde-quarantine-{}", std::process::id()));
        _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("app/inner")).unwrap();
        std::fs::write(dir.join("app/inner/run.command"), b"echo").unwrap();
        std::fs::write(dir.join("one.webloc"), b"x").unwrap();
        mark(&dir.join("one.webloc"));
        mark(&dir.join("app"));
        for path in ["one.webloc", "app", "app/inner", "app/inner/run.command"] {
            assert!(quarantined(&dir.join(path)).is_some(), "{path} is not quarantined");
        }
        _ = std::fs::remove_dir_all(&dir);
    }
}
