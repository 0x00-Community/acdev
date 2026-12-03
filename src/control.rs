use std::fs::File;
use std::io::Write;

pub struct Control(File);

impl Control {
    #[cfg(unix)]
    pub fn take(fd: i32) -> Result<Control, String> {
        use rustix::io::{FdFlags, fcntl_getfd, fcntl_setfd};
        use std::os::fd::{BorrowedFd, FromRawFd, OwnedFd};

        let borrowed = unsafe { BorrowedFd::borrow_raw(fd) };
        let flags = fcntl_getfd(borrowed).map_err(|e| format!("--control-fd {fd}: {e}"))?;
        fcntl_setfd(borrowed, flags | FdFlags::CLOEXEC).map_err(|e| format!("--control-fd {fd}: {e}"))?;
        Ok(Control(File::from(unsafe { OwnedFd::from_raw_fd(fd) })))
    }

    #[cfg(windows)]
    pub fn take(fd: i32) -> Result<Control, String> {
        use std::os::windows::io::{FromRawHandle, RawHandle};
        use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation};

        unsafe extern "C" {
            fn _get_osfhandle(fd: i32) -> isize;
        }
        let handle = unsafe { _get_osfhandle(fd) };
        if handle == -1 || handle == -2 || handle as RawHandle == INVALID_HANDLE_VALUE {
            return Err(format!("--control-fd {fd}: not an open descriptor"));
        }
        if unsafe { SetHandleInformation(handle as RawHandle, HANDLE_FLAG_INHERIT, 0) } == 0 {
            return Err(format!("--control-fd {fd}: {}", std::io::Error::last_os_error()));
        }
        Ok(Control(unsafe { File::from_raw_handle(handle as RawHandle) }))
    }

    pub fn say(mut self, line: &serde_json::Value) {
        if let Err(e) = writeln!(self.0, "{line}").and_then(|()| self.0.flush()) {
            log::warn!("control descriptor: {e}");
        }
    }
}
