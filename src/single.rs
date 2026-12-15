//! 单实例保护。
//!
//! 从资源管理器右键「打开」会每点一次起一个进程，WebView2 建窗要 1~2 秒，
//! 于是表现为「开了好几个、每个都很慢」。这里用命名互斥量占坑：
//! 抢不到坑的进程把已有窗口叫到前面，然后立刻退出（几毫秒）。

use std::ffi::c_void;

use windows::core::{w, BOOL};
use windows::Win32::Foundation::{
    GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND, LPARAM, WPARAM,
};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, PostMessageW, RegisterWindowMessageW,
};

/// 互斥量句柄必须活到进程结束，否则坑会被释放。
static mut MUTEX: Option<HANDLE> = None;

/// 唤起已有窗口的自定义消息（同一字符串在全系统是同一个消息号）。
pub fn activate_msg() -> u32 {
    unsafe { RegisterWindowMessageW(w!("FileTagsActivate")) }
}

/// true 表示已经有实例在跑。
pub fn already_running() -> bool {
    unsafe {
        match CreateMutexW(None, true, w!("Global\\FileTagsSingleInstance")) {
            Ok(h) => {
                MUTEX = Some(h);
                GetLastError() == ERROR_ALREADY_EXISTS
            }
            // 拿不到互斥量（权限异常之类）时放行，不要因为保护逻辑把用户挡在门外
            Err(_) => false,
        }
    }
}

/// 找到已有实例的托盘窗口，发消息让它把主窗口亮出来。
pub fn activate_existing() -> bool {
    unsafe {
        let mut target: isize = 0;
        let _ = EnumWindows(
            Some(find_tray),
            LPARAM(&mut target as *mut isize as isize),
        );
        if target == 0 {
            return false;
        }
        let msg = activate_msg();
        PostMessageW(
            Some(HWND(target as *mut c_void)),
            msg,
            WPARAM(0),
            LPARAM(0),
        )
        .is_ok()
    }
}

unsafe extern "system" fn find_tray(hwnd: HWND, lp: LPARAM) -> BOOL {
    let mut buf = [0u16; 64];
    let n = GetClassNameW(hwnd, &mut buf);
    if n > 0 && String::from_utf16_lossy(&buf[..n as usize]) == "FileTagsTrayWnd" {
        *(lp.0 as *mut isize) = hwnd.0 as isize;
        return BOOL(0); // 找到就停
    }
    BOOL(1)
}