use std::ffi::c_void;
use std::fs::File;
use std::os::windows::io::AsRawHandle;
use std::ptr::null_mut;
use std::sync::{Arc, Mutex};

use windows::{
    Win32::{Foundation::*, System::Com::*},
    core::{Error, HRESULT, Ref, Result, implement},
};
use windows_sys::Win32::Storage::FileSystem::{FILE_BEGIN, ReadFile, SetFilePointerEx};

// WebView2 可在后台线程读取；每个克隆拥有独立游标，底层共享已授权的句柄。
#[implement(IStream, IAgileObject)]
struct FileStream {
    file: Arc<Mutex<File>>,
    size: u64,
    position: Mutex<u64>,
}

pub(crate) fn stream(file: File, size: u64) -> IStream {
    FileStream {
        file: Arc::new(Mutex::new(file)),
        size,
        position: Mutex::new(0),
    }
    .into()
}

impl IAgileObject_Impl for FileStream_Impl {}

impl ISequentialStream_Impl for FileStream_Impl {
    fn Read(&self, buffer: *mut c_void, count: u32, read: *mut u32) -> HRESULT {
        if !read.is_null() {
            unsafe { *read = 0 };
        }
        if count == 0 {
            return S_OK;
        }
        if buffer.is_null() {
            return E_POINTER;
        }
        let Ok(mut position) = self.position.lock() else {
            return E_FAIL;
        };
        if *position >= self.size {
            return S_FALSE;
        }
        let Ok(file) = self.file.lock() else {
            return E_FAIL;
        };
        let handle = file.as_raw_handle();
        let count_at_eof = (self.size - *position).min(u64::from(count)) as u32;
        let mut actual = 0;
        // ReadFile 直接写入 WebView2 传来的内存，宿主不分配素材缓冲区。
        unsafe {
            if SetFilePointerEx(handle, *position as i64, null_mut(), FILE_BEGIN) == 0
                || ReadFile(handle, buffer.cast(), count_at_eof, &mut actual, null_mut()) == 0
            {
                return Error::from_thread().code();
            }
            if !read.is_null() {
                *read = actual;
            }
        }
        *position += u64::from(actual);
        if actual == count { S_OK } else { S_FALSE }
    }

    fn Write(&self, _: *const c_void, _: u32, written: *mut u32) -> HRESULT {
        if !written.is_null() {
            unsafe { *written = 0 };
        }
        STG_E_ACCESSDENIED
    }
}

impl IStream_Impl for FileStream_Impl {
    fn Seek(&self, offset: i64, origin: STREAM_SEEK, out: *mut u64) -> Result<()> {
        let mut position = self
            .position
            .lock()
            .map_err(|_| Error::from_hresult(E_FAIL))?;
        let base = match origin {
            STREAM_SEEK_SET => 0,
            STREAM_SEEK_CUR => *position,
            STREAM_SEEK_END => self.size,
            _ => return Err(Error::from_hresult(STG_E_INVALIDFUNCTION)),
        };
        *position = base
            .checked_add_signed(offset)
            .filter(|p| *p <= i64::MAX as u64)
            .ok_or_else(|| Error::from_hresult(STG_E_INVALIDFUNCTION))?;
        if !out.is_null() {
            unsafe { *out = *position };
        }
        Ok(())
    }

    fn Stat(&self, out: *mut STATSTG, _: &STATFLAG) -> Result<()> {
        if out.is_null() {
            return Err(Error::from_hresult(E_POINTER));
        }
        unsafe {
            out.write(STATSTG {
                r#type: STGTY_STREAM.0 as u32,
                cbSize: self.size,
                grfMode: STGM_READ,
                ..Default::default()
            });
        }
        Ok(())
    }

    fn Clone(&self) -> Result<IStream> {
        let position = *self
            .position
            .lock()
            .map_err(|_| Error::from_hresult(E_FAIL))?;
        Ok(FileStream {
            file: Arc::clone(&self.file),
            size: self.size,
            position: Mutex::new(position),
        }
        .into())
    }

    fn SetSize(&self, _: u64) -> Result<()> {
        Err(Error::from_hresult(STG_E_ACCESSDENIED))
    }
    fn CopyTo(&self, _: Ref<'_, IStream>, _: u64, read: *mut u64, written: *mut u64) -> Result<()> {
        if !read.is_null() {
            unsafe { *read = 0 };
        }
        if !written.is_null() {
            unsafe { *written = 0 };
        }
        Err(Error::from_hresult(E_NOTIMPL))
    }
    fn Commit(&self, _: &STGC) -> Result<()> {
        Ok(())
    }
    fn Revert(&self) -> Result<()> {
        Err(Error::from_hresult(STG_E_INVALIDFUNCTION))
    }
    fn LockRegion(&self, _: u64, _: u64, _: &LOCKTYPE) -> Result<()> {
        Err(Error::from_hresult(STG_E_INVALIDFUNCTION))
    }
    fn UnlockRegion(&self, _: u64, _: u64, _: u32) -> Result<()> {
        Err(Error::from_hresult(STG_E_INVALIDFUNCTION))
    }
}
