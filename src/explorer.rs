//! 通过 Shell COM 读取「资源管理器当前选中的文件」，替代旧版的 getfile.exe。
//!
//! 旧方案是用 WSH(ActiveX) 枚举 Shell.Application 窗口，这里直接用 IShellWindows
//! 接口，思路一致但不需要外部脚本宿主。

use windows::core::{Interface, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::{VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_I4};
use windows::Win32::UI::Shell::{
    IShellFolderViewDual, IShellWindows, IWebBrowser2, ShellWindows, BIF_NEWDIALOGSTYLE,
    BIF_RETURNONLYFSDIRS, BROWSEINFOW, SHBrowseForFolderW, SHGetPathFromIDListW,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

/// 每个用到 COM 的线程都要初始化一次。
pub fn init_com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
}

fn var_i4(index: i32) -> VARIANT {
    VARIANT {
        Anonymous: VARIANT_0 {
            Anonymous: std::mem::ManuallyDrop::new(VARIANT_0_0 {
                vt: VT_I4,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: VARIANT_0_0_0 { lVal: index },
            }),
        },
    }
}

/// 返回资源管理器里选中的最后一个文件（优先取前台窗口）。
pub fn selected_path() -> Option<String> {
    unsafe {
        let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL).ok()?;
        let foreground = GetForegroundWindow();
        let count = shell.Count().ok()?;
        let mut fallback: Option<String> = None;

        for i in 0..count {
            let disp = match shell.Item(&var_i4(i)) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let browser: IWebBrowser2 = match disp.cast() {
                Ok(b) => b,
                Err(_) => continue,
            };
            let hwnd = browser.HWND().unwrap_or_default();
            let document = match browser.Document() {
                Ok(d) => d,
                Err(_) => continue,
            };
            let view: IShellFolderViewDual = match document.cast() {
                Ok(v) => v,
                Err(_) => continue,
            };
            let items = match view.SelectedItems() {
                Ok(s) => s,
                Err(_) => continue,
            };
            let n = items.Count().unwrap_or(0);
            if n <= 0 {
                continue;
            }
            let path = items
                .Item(&var_i4(n - 1))
                .ok()
                .and_then(|item| item.Path().ok())
                .map(|b| String::try_from(b).unwrap_or_default());
            let path = match path {
                Some(p) if !p.is_empty() => p,
                _ => continue,
            };
            if hwnd.0 == foreground.0 as isize {
                return Some(path);
            }
            if fallback.is_none() {
                fallback = Some(path);
            }
        }
        fallback
    }
}

/// 弹出系统目录选择框（收藏路径用）。
pub fn pick_folder(owner: HWND) -> Option<String> {
    pick_folder_title(owner, "选择要收藏的目录")
}

/// 弹目录选择框，标题可自定义（导出备份等场景）。
pub fn pick_folder_title(owner: HWND, title: &str) -> Option<String> {
    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let mut display = [0u16; 260];
        let info = BROWSEINFOW {
            hwndOwner: owner,
            pidlRoot: std::ptr::null_mut(),
            pszDisplayName: PWSTR(display.as_mut_ptr()),
            lpszTitle: PCWSTR(title_w.as_ptr()),
            ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
            lpfn: None,
            lParam: Default::default(),
            iImage: 0,
        };
        let pidl = SHBrowseForFolderW(&info);
        if pidl.is_null() {
            return None;
        }
        let mut buf = [0u16; 260];
        let ok = SHGetPathFromIDListW(pidl, &mut buf).as_bool();
        CoTaskMemFree(Some(pidl as *const _));
        if !ok {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
        let path = String::from_utf16_lossy(&buf[..len]);
        if path.is_empty() {
            None
        } else {
            Some(path)
        }
    }
}

/// 弹「打开文件」对话框选一个 JSON 备份（导入恢复用）。
pub fn pick_json_file(owner: HWND, title: &str) -> Option<String> {
    use windows::Win32::UI::Controls::Dialogs::{
        GetOpenFileNameW, OPENFILENAMEW, OPEN_FILENAME_FLAGS, OFN_EXPLORER, OFN_FILEMUSTEXIST,
        OFN_PATHMUSTEXIST,
    };
    let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    let filter_w: Vec<u16> = "FileTags 备份 (*.json)\0*.json\0所有文件 (*.*)\0*.*\0\0"
        .encode_utf16()
        .collect();
    let mut file = vec![0u16; 1024];
    let mut ofn = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: owner,
        lpstrFilter: PCWSTR(filter_w.as_ptr()),
        nFilterIndex: 1,
        lpstrFile: PWSTR(file.as_mut_ptr()),
        nMaxFile: file.len() as u32,
        lpstrTitle: PCWSTR(title_w.as_ptr()),
        Flags: OPEN_FILENAME_FLAGS(
            OFN_EXPLORER.0 | OFN_FILEMUSTEXIST.0 | OFN_PATHMUSTEXIST.0,
        ),
        ..Default::default()
    };
    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if !ok.as_bool() {
        return None;
    }
    let len = file.iter().position(|&c| c == 0).unwrap_or(0);
    let path = String::from_utf16_lossy(&file[..len]);
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

#[allow(dead_code)]
fn unused_title(_: PCWSTR) {}

/* ===================== 第三方文件管理器（Arke 等，UI Automation） ===================== */

/// 前台窗口属于哪类程序：explorer / arke / self / other
pub fn foreground_group() -> &'static str {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return "other";
        }
        match exe_of_window(fg) {
            Some(p) => group_of(&p),
            None => "other",
        }
    }
}

fn group_of(exe_path: &str) -> &'static str {
    let name = exe_path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match name.as_str() {
        "explorer.exe" => "explorer",
        "arke.exe" | "files.exe" => "arke",
        "file-tags.exe" => "self",
        _ => "other",
    }
}

fn exe_of_window(hwnd: HWND) -> Option<String> {
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return None;
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size)
            .is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..size as usize]))
    }
}
