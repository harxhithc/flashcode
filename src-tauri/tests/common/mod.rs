use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[allow(dead_code)]
pub fn unique_temp_dir(prefix: &str) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("{prefix}_{}_{nonce}", std::process::id()));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[allow(dead_code)]
pub struct TempDirGuard {
    pub path: PathBuf,
}

#[allow(dead_code)]
impl TempDirGuard {
    pub fn new(prefix: &str) -> Self {
        Self {
            path: unique_temp_dir(prefix),
        }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[allow(dead_code)]
pub struct TempSketchDir {
    pub path: PathBuf,
}

#[allow(dead_code)]
impl TempSketchDir {
    pub fn new(prefix: &str, code: &str) -> (Self, PathBuf) {
        let dir = unique_temp_dir(prefix);
        let folder_name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("sketch");
        let file = dir.join(format!("{folder_name}.ino"));
        fs::write(&file, code).expect("write temp sketch source");
        (Self { path: dir }, file)
    }
}

impl Drop for TempSketchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}
