//! 搜索结果所在目录的变化监听：外部改名 / 删除 / 新增后自动重搜。
//!
//! 用 `FindFirstChangeNotificationW`（非递归，只看这一层）+ `WaitForMultipleObjects`。
//! 主线程通过 channel 随时把「当前要盯的目录列表」推过来；换了列表就重建句柄。

use std::sync::mpsc::Receiver;
use std::time::Duration;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Storage::FileSystem::{
    FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification,
    FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
};
use windows::Win32::System::Threading::WaitForMultipleObjects;

/// 最多同时盯这么多个目录，防止一次搜索把句柄用光
const MAX_WATCH: usize = 12;

fn close(h: HANDLE) {
    unsafe {
        let _ = FindCloseChangeNotification(h);
    }
}

/// 启动监听线程。`on_change` 在任一被盯目录有变化时被调用（可能有抖动，调用方自己防抖）。
pub fn spawn(rx: Receiver<Vec<String>>, mut on_change: impl FnMut() + Send + 'static) {
    std::thread::spawn(move || {
        let filter =
            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE;
        let mut cur_dirs: Vec<String> = Vec::new();
        let mut handles: Vec<HANDLE> = Vec::new();

        loop {
            // 等待新的目录列表（最多等 400ms，没新列表就去检查句柄有没有信号）
            match rx.recv_timeout(Duration::from_millis(400)) {
                Ok(dirs) => {
                    if dirs != cur_dirs {
                        for h in handles.drain(..) {
                            close(h);
                        }
                        cur_dirs = dirs;
                        for d in cur_dirs.iter().take(MAX_WATCH) {
                            let wide: Vec<u16> = d.encode_utf16().chain(std::iter::once(0)).collect();
                            if let Ok(h) = unsafe {
                                FindFirstChangeNotificationW(PCWSTR(wide.as_ptr()), false, filter)
                            } {
                                if !h.0.is_null() {
                                    handles.push(h);
                                }
                            }
                        }
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                // 发送端没了（程序退出）：线程跟着收工
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
            }

            if handles.is_empty() {
                continue;
            }
            let arr: Vec<HANDLE> = handles.clone();
            let r = unsafe { WaitForMultipleObjects(&arr, false, 300) };
            if r == WAIT_TIMEOUT {
                continue;
            }
            let idx = r.0.wrapping_sub(WAIT_OBJECT_0.0) as usize;
            if idx < handles.len() {
                unsafe {
                    let _ = FindNextChangeNotification(handles[idx]);
                }
                on_change();
            }
        }
    });
}