use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

// 设置、连接和会话库共用 SQLite。角色素材和项目目录保持原位。
const DATABASE_FILES: [&str; 4] = [
    "phainon.sqlite3", "phainon.sqlite3-wal", "phainon.sqlite3-shm", "phainon.sqlite3-journal",
];

fn plain_file(path: &Path) -> io::Result<bool> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    #[cfg(windows)]
    let reparse_point = {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    };
    #[cfg(not(windows))]
    let reparse_point = metadata.file_type().is_symlink();
    if reparse_point || !metadata.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "应用数据项不是普通文件"));
    }
    Ok(true)
}

fn lease(data: &Path) -> io::Result<File> {
    let path = data.join(".sidecar.lock");
    plain_file(&path)?;
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
    fs2::FileExt::try_lock_exclusive(&file)?;
    Ok(file)
}

pub(crate) fn backup_database(data: &Path) -> io::Result<Option<PathBuf>> {
    let _lease = lease(data)?;
    let mut files = Vec::new();
    for name in DATABASE_FILES {
        if plain_file(&data.join(name))? {
            files.push(name);
        }
    }
    if files.is_empty() {
        return Ok(None);
    }
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(io::Error::other)?;
    let backup = data.join(format!("backup-{}", timestamp.as_millis()));
    fs::create_dir(&backup)?;
    for (index, name) in files.iter().enumerate() {
        if let Err(error) = fs::rename(data.join(name), backup.join(name)) {
            for moved in files[..index].iter().rev() {
                if let Err(rollback) = fs::rename(backup.join(moved), data.join(moved)) {
                    return Err(io::Error::other(format!("移动失败：{error}；恢复失败：{rollback}；请保留备份目录")));
                }
            }
            fs::remove_dir(&backup)?;
            return Err(error);
        }
    }
    Ok(Some(backup))
}
