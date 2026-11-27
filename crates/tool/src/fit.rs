use std::process::ExitCode;

use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GW_OWNER, GetClientRect, GetWindow, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
    SetWindowPos,
};
use windows_sys::core::BOOL;

struct Search {
    pid: u32,
    found: Option<(HWND, i64)>,
}

pub fn main(args: &[String]) -> ExitCode {
    let parsed = match args {
        [pid, size] => pid.parse::<u32>().ok().zip(size.split_once('x').and_then(|(w, h)| Some((w.parse::<i32>().ok()?, h.parse::<i32>().ok()?)))),
        _ => None,
    };
    let Some((pid, (width, height))) = parsed else {
        eprintln!("usage: acdevtool fit PID WIDTHxHEIGHT");
        return ExitCode::from(2);
    };
    let Some(window) = window_of(pid) else {
        eprintln!("acdevtool fit: process {pid} has no visible window");
        return ExitCode::from(1);
    };
    let (client, outer) = (rect(window, GetClientRect), rect(window, GetWindowRect));
    let (cw, ch) = (client.right - client.left, client.bottom - client.top);
    let (frame_w, frame_h) = (outer.right - outer.left - cw, outer.bottom - outer.top - ch);
    let (w, h) = if cw < width && ch < height { (width, height) } else { (cw, ch) };
    resize(window, w + frame_w + 1, h + frame_h);
    resize(window, w + frame_w, h + frame_h);
    println!("{w}x{h}");
    ExitCode::SUCCESS
}

fn window_of(pid: u32) -> Option<HWND> {
    let mut search = Search { pid, found: None };
    unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
    search.found.map(|(window, _)| window)
}

unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> BOOL {
    let search = unsafe { &mut *(data as *mut Search) };
    let mut owner = 0u32;
    unsafe { GetWindowThreadProcessId(window, &mut owner) };
    if owner == search.pid && unsafe { IsWindowVisible(window) } != 0 && unsafe { GetWindow(window, GW_OWNER) }.is_null() {
        let r = rect(window, GetClientRect);
        let area = i64::from(r.right - r.left) * i64::from(r.bottom - r.top);
        if search.found.is_none_or(|(_, best)| area > best) {
            search.found = Some((window, area));
        }
    }
    1
}

fn rect(window: HWND, read: unsafe extern "system" fn(HWND, *mut RECT) -> BOOL) -> RECT {
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    unsafe { read(window, &mut r) };
    r
}

fn resize(window: HWND, width: i32, height: i32) {
    unsafe { SetWindowPos(window, std::ptr::null_mut(), 0, 0, width, height, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE) };
}
