use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::PathBuf;

pub(crate) struct Instance {
    pub data_dir: PathBuf,
    #[cfg(windows)]
    pub activation: windows::Activation,
    _lease: File,
}

impl Instance {
    pub fn enter() -> io::Result<Option<Self>> {
        let dir = std::env::var_os("PHAINON_APP_DATA")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("PhainonAgent"))
            })
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "未配置 Phainon 数据目录"))?;
        fs::create_dir_all(&dir)?;
        let data_dir = dir.canonicalize()?;
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(data_dir.join(".desktop.lock"))?;
        #[cfg(windows)]
        let activation = windows::Activation::new(&lease)?;
        match fs2::FileExt::try_lock_exclusive(&lease) {
            Ok(()) => {
                #[cfg(windows)]
                activation.register(&data_dir)?;
                Ok(Some(Self {
                    data_dir,
                    _lease: lease,
                    #[cfg(windows)]
                    activation,
                }))
            }
            Err(error) if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() => {
                #[cfg(windows)]
                activation.notify(&data_dir)?;
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::fs::{self, File};
    use std::io;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::ptr;
    use std::sync::Arc;
    use tauri::{AppHandle, Manager};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, INFINITE, SetEvent, WaitForMultipleObjects,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow;

    struct Event(HANDLE);
    // 事件句柄可以被多个线程通知或等待，最后一个引用负责关闭。
    unsafe impl Send for Event {}
    unsafe impl Sync for Event {}

    impl Event {
        fn create(name: *const u16) -> io::Result<Self> {
            let handle = unsafe { CreateEventW(ptr::null(), 0, 0, name) };
            if handle.is_null() {
                Err(io::Error::last_os_error())
            } else {
                Ok(Self(handle))
            }
        }

        fn signal(&self) -> io::Result<()> {
            if unsafe { SetEvent(self.0) } == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }
    }

    impl Drop for Event {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    pub(crate) struct Activation {
        signal: Arc<Event>,
        stop: Arc<Event>,
    }

    impl Activation {
        pub fn new(lease: &File) -> io::Result<Self> {
            let mut info = FILE_ID_INFO::default();
            if unsafe {
                GetFileInformationByHandleEx(
                    lease.as_raw_handle(),
                    FileIdInfo,
                    (&mut info as *mut FILE_ID_INFO).cast(),
                    size_of::<FILE_ID_INFO>() as u32,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            let (volume, id) = (
                info.VolumeSerialNumber,
                u128::from_le_bytes(info.FileId.Identifier),
            );
            let name: Vec<u16> = format!("Local\\Phainon.Desktop.{volume:x}.{id:x}")
                .encode_utf16()
                .chain([0])
                .collect();
            Ok(Self {
                signal: Arc::new(Event::create(name.as_ptr())?),
                stop: Arc::new(Event::create(ptr::null())?),
            })
        }

        pub fn register(&self, dir: &Path) -> io::Result<()> {
            fs::write(dir.join(".desktop-owner"), std::process::id().to_le_bytes())
        }

        pub fn notify(&self, dir: &Path) -> io::Result<()> {
            // 启动重叠时窗口可能尚未创建，已置位的事件会由首个窗口接收。
            if let Ok(bytes) = fs::read(dir.join(".desktop-owner")) {
                if let Ok(owner) = <[u8; 4]>::try_from(bytes.as_slice()) {
                    unsafe { AllowSetForegroundWindow(u32::from_le_bytes(owner)) };
                }
            }
            self.signal.signal()
        }

        pub fn listen(&self, app: AppHandle) {
            let (stop, signal) = (Arc::clone(&self.stop), Arc::clone(&self.signal));
            std::thread::spawn(move || {
                let events = [stop.0, signal.0];
                loop {
                    match unsafe {
                        WaitForMultipleObjects(events.len() as u32, events.as_ptr(), 0, INFINITE)
                    } {
                        WAIT_OBJECT_0 => return,
                        current if current == WAIT_OBJECT_0 + 1 => {
                            let ui = app.clone();
                            if app
                                .run_on_main_thread(move || {
                                    if let Some(window) = ui.get_webview_window("main")
                                        .or_else(|| ui.get_webview_window(crate::recovery::LABEL)) {
                                        let result = window
                                            .show()
                                            .and_then(|()| window.unminimize())
                                            .and_then(|()| window.set_focus());
                                        if let Err(error) = result {
                                            eprintln!("激活已有 Phainon 窗口失败：{error}");
                                        }
                                    }
                                })
                                .is_err()
                            {
                                return;
                            }
                        }
                        _ => {
                            eprintln!("等待 Phainon 激活请求失败：{}", io::Error::last_os_error());
                            return;
                        }
                    }
                }
            });
        }
    }

    impl Drop for Activation {
        fn drop(&mut self) {
            let _ = self.stop.signal();
        }
    }
}
