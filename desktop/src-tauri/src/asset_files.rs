use std::ffi::OsStr;
use std::fs::File;
use std::io;
use std::os::windows::{
    ffi::OsStrExt,
    io::{AsRawHandle, FromRawHandle},
};
use std::path::{Component, Path, Prefix};
use std::ptr::{null, null_mut};

use windows_sys::Wdk::{
    Foundation::OBJECT_ATTRIBUTES,
    Storage::FileSystem::{
        FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT,
        FILE_SYNCHRONOUS_IO_NONALERT, NtOpenFile,
    },
};
use windows_sys::Win32::{Foundation::*, Storage::FileSystem::*, System::IO::IO_STATUS_BLOCK};

const DIRECTORY_ACCESS: u32 = FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
const DIRECTORY_SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;
const FILE_ACCESS: u32 = FILE_GENERIC_READ;

pub(crate) fn valid_name(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

fn forbidden() -> io::Error {
    io::Error::from_raw_os_error(ERROR_CANT_ACCESS_FILE as i32)
}

fn check_handle(file: File, directory: bool) -> io::Result<File> {
    let handle = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // 查询刚打开的对象本身，避免再次解析文件名。
    if unsafe { GetFileType(handle) } != FILE_TYPE_DISK {
        return Err(forbidden());
    }
    if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(forbidden());
    }
    Ok(file)
}

#[derive(Clone, Copy)]
enum OpenKind {
    Directory,
    Listing,
    File,
}

fn open_child(parent: &File, child: &OsStr, kind: OpenKind) -> io::Result<File> {
    let name = child
        .to_str()
        .filter(|s| valid_name(s))
        .ok_or_else(forbidden)?;
    let mut wide: Vec<u16> = OsStr::new(name).encode_wide().collect();
    let length = u16::try_from(wide.len() * 2).map_err(|_| forbidden())?;
    let mut name = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &mut name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        SecurityDescriptor: null(),
        SecurityQualityOfService: null(),
    };
    let mut handle = null_mut();
    let mut status = IO_STATUS_BLOCK::default();
    let (access, share, options) = match kind {
        OpenKind::Directory => (DIRECTORY_ACCESS, DIRECTORY_SHARE, FILE_DIRECTORY_FILE),
        OpenKind::Listing => (
            DIRECTORY_ACCESS | FILE_LIST_DIRECTORY,
            DIRECTORY_SHARE,
            FILE_DIRECTORY_FILE,
        ),
        OpenKind::File => (FILE_ACCESS, FILE_SHARE_READ, FILE_NON_DIRECTORY_FILE),
    };
    // 一次传一个名称，始终相对于已验证的目录句柄打开。
    let result = unsafe {
        NtOpenFile(
            &mut handle,
            access,
            &attributes,
            &mut status,
            share,
            options | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_REPARSE_POINT,
        )
    };
    if result < 0 {
        if result == STATUS_REPARSE_POINT_ENCOUNTERED {
            return Err(forbidden());
        }
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(result) } as i32,
        ));
    }
    check_handle(
        unsafe { File::from_raw_handle(handle) },
        !matches!(kind, OpenKind::File),
    )
}

pub(crate) struct Directory(Vec<File>);

impl Directory {
    pub(crate) fn open(path: &Path) -> io::Result<Self> {
        Self::open_dir(path, false)
    }

    pub(crate) fn for_listing(path: &Path) -> io::Result<Self> {
        Self::open_dir(path, true)
    }

    fn open_dir(path: &Path, list: bool) -> io::Result<Self> {
        let mut parts = path.components().peekable();
        let drive = match (parts.next(), parts.next()) {
            (Some(Component::Prefix(prefix)), Some(Component::RootDir)) => match prefix.kind() {
                Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => drive,
                _ => return Err(forbidden()),
            },
            _ => return Err(forbidden()),
        };
        let mount = [u16::from(drive), ':' as u16, '\\' as u16, 0];
        let mut root = [0u16; 64];
        // 由 Windows 解析本机卷标识，再固定打开卷。拒绝映射盘符或路径别名。
        if unsafe {
            GetVolumeNameForVolumeMountPointW(mount.as_ptr(), root.as_mut_ptr(), root.len() as u32)
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let root_access = DIRECTORY_ACCESS
            | if list && parts.peek().is_none() {
                FILE_LIST_DIRECTORY
            } else {
                0
            };
        let handle = unsafe {
            CreateFileW(
                root.as_ptr(),
                root_access,
                DIRECTORY_SHARE,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let mut handles = vec![check_handle(
            unsafe { File::from_raw_handle(handle) },
            true,
        )?];
        while let Some(part) = parts.next() {
            let Component::Normal(name) = part else {
                return Err(forbidden());
            };
            let kind = if list && parts.peek().is_none() {
                OpenKind::Listing
            } else {
                OpenKind::Directory
            };
            handles.push(open_child(handles.last().unwrap(), name, kind)?);
        }
        Ok(Self(handles))
    }

    pub(crate) fn names(&self) -> io::Result<Vec<String>> {
        let mut result = Vec::new();
        let handle = self.0.last().unwrap().as_raw_handle();
        let mut buffer = [0u64; 4096];
        let mut class = FileIdBothDirectoryRestartInfo;
        loop {
            let base = buffer.as_mut_ptr().cast::<u8>();
            let capacity = size_of_val(&buffer);
            // Windows 返回按 FILE_ID_BOTH_DIR_INFO 对齐的文件名记录。
            if unsafe { GetFileInformationByHandleEx(handle, class, base.cast(), capacity as u32) }
                == 0
            {
                let error = io::Error::last_os_error();
                return if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                    Ok(result)
                } else {
                    Err(error)
                };
            }
            class = FileIdBothDirectoryInfo;
            let mut offset = 0;
            loop {
                const NAME_OFFSET: usize = std::mem::offset_of!(FILE_ID_BOTH_DIR_INFO, FileName);
                if offset + size_of::<FILE_ID_BOTH_DIR_INFO>() > capacity {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                let entry = unsafe { &*base.add(offset).cast::<FILE_ID_BOTH_DIR_INFO>() };
                let bytes = entry.FileNameLength as usize;
                if bytes % 2 != 0 || offset + NAME_OFFSET + bytes > capacity {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                if entry.FileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)
                    == 0
                {
                    let wide = unsafe {
                        std::slice::from_raw_parts(
                            base.add(offset + NAME_OFFSET).cast::<u16>(),
                            bytes / 2,
                        )
                    };
                    if let Ok(name) = String::from_utf16(wide) {
                        result.push(name);
                    }
                }
                let next = entry.NextEntryOffset as usize;
                if next == 0 {
                    break;
                }
                if next < NAME_OFFSET + bytes || next % align_of::<FILE_ID_BOTH_DIR_INFO>() != 0 {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                offset += next;
            }
        }
    }

    pub(crate) fn file(&self, path: &[String]) -> io::Result<File> {
        let (leaf, folders) = path.split_last().ok_or_else(forbidden)?;
        let mut parent = self.0.last().unwrap();
        let mut handles = Vec::with_capacity(folders.len());
        for folder in folders {
            handles.push(open_child(parent, OsStr::new(folder), OpenKind::Directory)?);
            parent = handles.last().unwrap();
        }
        open_child(parent, OsStr::new(leaf), OpenKind::File)
    }
}
