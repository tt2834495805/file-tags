//! 系统托盘：关闭窗口时程序留在后台继续监听，点托盘图标恢复。
//!
//! 不引第三方托盘 crate，直接用 `Shell_NotifyIconW` + 一个常驻隐藏窗口。
//! 托盘窗口跑在独立线程上自己泵消息；要操作主窗口 / 退出时通过
//! `EventLoopProxy` 发回 tao 事件循环。

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::OnceLock;

use tao::event_loop::EventLoopProxy;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    Shell_NotifyIconW, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW, NIF_ICON, NIF_INFO,
    NIF_MESSAGE, NIF_TIP, NIIF_INFO,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu,
    DispatchMessageW, GetCursorPos, GetMessageW, LoadIconW, PostMessageW, PostQuitMessage,
    RegisterClassW, SetForegroundWindow, TrackPopupMenu, TranslateMessage, IDI_APPLICATION,
    MF_SEPARATOR, MF_STRING, MSG, TPM_RIGHTBUTTON, WM_COMMAND, WM_CONTEXTMENU, WM_COPYDATA,
    WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_NULL, WM_RBUTTONUP, WM_USER, WINDOW_EX_STYLE,
    WNDCLASS_STYLES, WNDCLASSW, WS_POPUP,
};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;

use crate::UserEvent;

const TRAY_UID: u32 = 1;
const WM_TRAY: u32 = WM_USER + 1;
/// 通知托盘线程弹一次「已缩到后台」气泡。
const WM_HINT: u32 = WM_USER + 2;
/// 通知托盘线程删除图标并结束消息循环（真正退出时）。
const WM_CLOSE_TRAY: u32 = WM_USER + 3;

const ID_SHOW: usize = 1001;
const ID_EXIT: usize = 1002;

const TRAY_CLASS: PCWSTR = w!("FileTagsTrayWnd");

static PROXY: OnceLock<EventLoopProxy<UserEvent>> = OnceLock::new();
static TRAY_HWND: AtomicIsize = AtomicIsize::new(0);
/// 「仍在后台运行」气泡每次进程只弹一次，避免反复关窗时打扰。
static HINT_SHOWN: AtomicBool = AtomicBool::new(false);
/// 另一个进程（重复启动）请求唤起主窗口的消息号。
static SHOW_MSG: AtomicU32 = AtomicU32::new(0);

/// 在后台线程创建托盘图标。可重复调用，实际只生效一次。
pub fn spawn(proxy: EventLoopProxy<UserEvent>) {
    if PROXY.set(proxy).is_err() {
        return;
    }
    dlog("spawn");
    // 先把唤起消息号准备好，wndproc 才能匹配到别的实例发来的请求
    SHOW_MSG.store(crate::single::activate_msg(), Ordering::SeqCst);
    std::thread::spawn(|| unsafe { pump() });
}

/// 窗口被关闭（隐藏）时调用：首次弹个气泡告诉用户程序还在托盘里。
pub fn notify_hidden() {
    post(WM_HINT);
}

/// 程序真正退出前删除托盘图标、结束托盘线程。
pub fn shutdown() {
    post(WM_CLOSE_TRAY);
}

fn post(msg: u32) {
    let h = TRAY_HWND.load(Ordering::Acquire);
    if h != 0 {
        unsafe {
            let _ = PostMessageW(
                Some(HWND(h as *mut core::ffi::c_void)),
                msg,
                WPARAM(0),
                LPARAM(0),
            );
        }
    }
}

fn send(ev: UserEvent) {
    dlog(&format!("send event {}", event_name(&ev)));
    if let Some(proxy) = PROXY.get() {
        let _ = proxy.send_event(ev);
    }
}

fn event_name(ev: &UserEvent) -> &'static str {
    match ev {
        UserEvent::ShowWindow => "show",
        UserEvent::Exit => "exit",
        _ => "other",
    }
}

fn dlog(msg: &str) {
    if std::env::var("FT_DEBUG").is_err() {
        return;
    }
    use std::io::Write;
    if let Ok(dir) = std::env::var("TEMP") {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::path::Path::new(&dir).join("file-tags-tray.log"))
        {
            let _ = writeln!(f, "{msg}");
        }
    }
}

fn copy_wide(dst: &mut [u16], text: &str) {
    let mut n = 0;
    for c in text.encode_utf16() {
        if n + 1 >= dst.len() {
            break;
        }
        dst[n] = c;
        n += 1;
    }
    if n < dst.len() {
        dst[n] = 0;
    }
}

unsafe fn make_nid(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut nid = NOTIFYICONDATAW::default();
    nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = TRAY_UID;
    nid
}

unsafe fn add_icon(hwnd: HWND, hinst: HINSTANCE) {
    // 图标资源组 ID = 1（见 build.rs / app.rc）；加载失败就退回系统默认图标。
    let icon = LoadIconW(Some(hinst), windows::core::PCWSTR(1usize as *const u16))
        .or_else(|_| LoadIconW(None, IDI_APPLICATION))
        .ok();

    let mut nid = make_nid(hwnd);
    nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
    nid.uCallbackMessage = WM_TRAY;
    if let Some(hicon) = icon {
        nid.hIcon = hicon;
    }
    copy_wide(&mut nid.szTip, "FileTags 标签管理器（后台运行中）");
    let ok = Shell_NotifyIconW(NIM_ADD, &nid);
    dlog(&format!("NIM_ADD -> {}", ok.as_bool()));
}

unsafe fn remove_icon(hwnd: HWND) {
    let nid = make_nid(hwnd);
    let _ = Shell_NotifyIconW(NIM_DELETE, &nid);
}

unsafe fn show_hint(hwnd: HWND) {
    if HINT_SHOWN.swap(true, Ordering::AcqRel) {
        return;
    }
    let mut nid = make_nid(hwnd);
    nid.uFlags = NIF_INFO;
    copy_wide(&mut nid.szInfoTitle, "FileTags 仍在后台运行");
    copy_wide(&mut nid.szInfo, "单击托盘图标恢复窗口；右键可退出程序。");
    nid.dwInfoFlags = NIIF_INFO;
    let _ = Shell_NotifyIconW(NIM_MODIFY, &nid);
}

unsafe fn show_menu(hwnd: HWND) {
    let Ok(menu) = CreatePopupMenu() else {
        return;
    };
    let _ = AppendMenuW(menu, MF_STRING, ID_SHOW, w!("显示 FileTags"));
    let _ = AppendMenuW(menu, MF_SEPARATOR, 0, PCWSTR::null());
    let _ = AppendMenuW(menu, MF_STRING, ID_EXIT, w!("退出"));

    let mut pt = POINT::default();
    let _ = GetCursorPos(&mut pt);
    // 托盘菜单的标准写法：必须先 SetForegroundWindow，否则菜单可能不消失。
    let _ = SetForegroundWindow(hwnd);
    let _ = TrackPopupMenu(
        menu,
        TPM_RIGHTBUTTON,
        pt.x,
        pt.y,
        Some(0),
        hwnd,
        None,
    );
    let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
    let _ = DestroyMenu(menu);
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    // 另一个实例被启动（资源管理器右键再次打开）：把主窗口亮出来
    let show = SHOW_MSG.load(Ordering::SeqCst);
    if show != 0 && msg == show {
        send(UserEvent::ShowWindow);
        return LRESULT(0);
    }
    // 带路径启动时，路径通过 WM_COPYDATA 传过来
    if msg == WM_COPYDATA {
        let cds = &*(lp.0 as *const COPYDATASTRUCT);
        if cds.dwData == 0x4654_4147 && !cds.lpData.is_null() && cds.cbData > 1 {
            let bytes =
                std::slice::from_raw_parts(cds.lpData as *const u8, cds.cbData as usize);
            let wide: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            let path = String::from_utf16_lossy(&wide);
            if !path.trim().is_empty() {
                send(UserEvent::ShowWindow);
                send(UserEvent::Detected(path, "打开方式".to_string()));
            }
        }
        return LRESULT(1);
    }
    match msg {
        WM_TRAY => {
            let mouse = (lp.0 as u32) & 0xFFFF;
            match mouse {
                WM_LBUTTONUP | WM_LBUTTONDBLCLK => send(UserEvent::ShowWindow),
                WM_RBUTTONUP | WM_CONTEXTMENU => show_menu(hwnd),
                _ => {}
            }
            LRESULT(0)
        }
        WM_COMMAND => {
            match (wp.0 & 0xFFFF) as usize {
                ID_SHOW => send(UserEvent::ShowWindow),
                ID_EXIT => send(UserEvent::Exit),
                _ => {}
            }
            LRESULT(0)
        }
        WM_HINT => {
            show_hint(hwnd);
            LRESULT(0)
        }
        WM_CLOSE_TRAY => {
            remove_icon(hwnd);
            PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

unsafe fn pump() {
    let Ok(hm) = GetModuleHandleW(PCWSTR::null()) else {
        return;
    };
    let hinst = HINSTANCE(hm.0);

    let mut wc = WNDCLASSW {
        style: WNDCLASS_STYLES(0),
        lpfnWndProc: Some(wndproc),
        hInstance: hinst,
        ..Default::default()
    };
    wc.lpszClassName = TRAY_CLASS;
    // 类可能已被注册（理论上只 spawn 一次），失败也继续建窗。
    let atom = RegisterClassW(&wc);
    dlog(&format!("RegisterClass atom={atom}"));

    let hwnd = match CreateWindowExW(
        WINDOW_EX_STYLE(0),
        TRAY_CLASS,
        w!("FileTagsTray"),
        WS_POPUP,
        0,
        0,
        0,
        0,
        None,
        None,
        Some(hinst),
        None,
    ) {
        Ok(h) => h,
        Err(e) => {
            dlog(&format!("CreateWindowEx: {e}"));
            return;
        }
    };
    dlog(&format!("tray window {:?}", hwnd));
    TRAY_HWND.store(hwnd.0 as isize, Ordering::Release);
    add_icon(hwnd, hinst);

    let mut msg = MSG::default();
    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}
