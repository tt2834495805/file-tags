//! 读 Arke（第三方文件管理器）的当前目录与选中项。
//!
//! 走 Arke 官方的集成接口（`docs/integration.md`，版本 1）：
//! 给类名 `ArkeWindow` 的窗口发 `WM_COPYDATA`（`dwData = "ARKE"`），
//! 请求与回复都是 UTF-8 JSON。`{"v":1,"cmd":"state"}` 会广播所有窗口的目录与选中项，
//! 选中项直接是全路径，不用再拼地址栏、也不用 Everything 反查。
//!
//! 收回复需要一个属于本进程的窗口：这里在独立线程上建一个永不显示的窗口专门泵消息，
//! 请求方用 `SendMessageTimeoutW` 阻塞发送。两者必须不同线程，否则会在互相等待里卡死。

use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowW, GetMessageW, RegisterClassW,
    SendMessageTimeoutW, TranslateMessage, MSG, SMTO_ABORTIFHUNG, SMTO_BLOCK, WINDOW_EX_STYLE,
    WM_COPYDATA, WNDCLASS_STYLES, WNDCLASSW, WS_POPUP,
};

/// `dwData` 的取值，等于 ASCII "ARKE"（0x454B5241），接口文档里写死的。
const ARKE_TAG: usize = 0x454B_5241;

/// 窗口类名：Arke 每个主窗口都用这个，浮层用 `ArkeWindow.Popup`，所以不会误中菜单。
const ARKE_CLASS: PCWSTR = w!("ArkeWindow");

const RECV_CLASS: PCWSTR = w!("FileTagsArkeRecv");

/// 发一次请求最多等多久（毫秒）。Arke 在它自己的窗口线程上算 state，卡住时不要拖死监听循环。
const TIMEOUT_MS: u32 = 600;

#[repr(C)]
struct CopyData {
    dw_data: usize,
    cb_data: u32,
    lp_data: *mut core::ffi::c_void,
}

static REPLY: Mutex<Option<String>> = Mutex::new(None);
static RECV: AtomicIsize = AtomicIsize::new(0);
static ASK_LOCK: Mutex<()> = Mutex::new(());

/// Arke 当前活动窗格里选中的文件（完整路径）。
pub struct Pick {
    /// 选中的完整路径，按列表里的顺序
    pub paths: Vec<String>,
}

/// 读一次 Arke 的选中项。没有运行、没选中、或超时都返回 None。
pub fn pick() -> Option<Pick> {
    let t0 = std::time::Instant::now();
    let raw = match ask(r#"{"v":1,"cmd":"state"}"#) {
        Some(r) => r,
        None => return None,
    };
    let v: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(e) => {
            dlog(&format!("bad json: {e}"));
            return None;
        }
    };
    let out = pick_from(&v);
    dlog(&format!(
        "state {} bytes, {} ms, pick={}",
        raw.len(),
        t0.elapsed().as_millis(),
        out.as_ref().map(|p| p.paths.len()).unwrap_or(0)
    ));
    out
}

/// 从 `state` 的回复里挑出「最近用的那个窗口 → 活动标签 → 活动窗格」的选中项。
///
/// 只在活动窗口的活动标签的活动窗格里找，绝不翻别的标签/窗格：改名等操作会让当前
/// 窗格短暂没有选中项，若退而取别的标签里的旧选中项，小窗就会莫名跳到别的文件。
fn pick_from(v: &serde_json::Value) -> Option<Pick> {
    let wins = v.get("windows")?.as_array()?;
    let win = active_or_single(wins)?;

    let tabs = win.get("tabs")?.as_array()?;
    let tab = active_or_single(tabs)?;

    let panes = tab.get("panes")?.as_array()?;
    let pane = active_or_single(panes)?;

    let paths: Vec<String> = pane
        .get("selection")
        .and_then(|s| s.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();
    if paths.is_empty() {
        return None;
    }
    Some(Pick { paths })
}

/// 取 `active: true` 的那一项；旧版本/未知状态没有标记时，仅当数组里只有一项才退回用它。
fn active_or_single(items: &[serde_json::Value]) -> Option<&serde_json::Value> {
    if let Some(x) = items.iter().find(|x| flag(x, "active")) {
        return Some(x);
    }
    if items.len() == 1 {
        return items.first();
    }
    None
}

fn flag(v: &serde_json::Value, key: &str) -> bool {
    v.get(key).and_then(|x| x.as_bool()).unwrap_or(false)
}

/* ------------------------------- 通信 ------------------------------- */

fn ask(json: &str) -> Option<String> {
    let _guard = ASK_LOCK.lock().ok()?;
    let recv = recv_hwnd()?;
    let arke = match unsafe { FindWindowW(ARKE_CLASS, PCWSTR::null()) } {
        Ok(h) => h,
        Err(_) => {
            dlog("no ArkeWindow");
            return None;
        }
    };
    if let Ok(mut slot) = REPLY.lock() {
        *slot = None;
    }

    let mut buf: Vec<u8> = json.as_bytes().to_vec();
    buf.push(0);
    let cds = CopyData {
        dw_data: ARKE_TAG,
        cb_data: buf.len() as u32,
        lp_data: buf.as_mut_ptr() as *mut core::ffi::c_void,
    };
    let mut result: usize = 0;
    unsafe {
        let _ = SendMessageTimeoutW(
            arke,
            WM_COPYDATA,
            WPARAM(recv.0 as usize),
            LPARAM(&cds as *const _ as isize),
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            TIMEOUT_MS,
            Some(&mut result),
        );
    }

    // 回包由泵线程投递：Arke 是「处理中先回信再返回」，所以通常此刻已经到了。
    for _ in 0..60 {
        if let Ok(mut slot) = REPLY.lock() {
            if let Some(text) = slot.take() {
                return Some(text);
            }
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    dlog("no reply");
    None
}

/// 本进程的收信窗口，第一次用时在后台线程上建出来并常驻泵消息。
fn recv_hwnd() -> Option<HWND> {
    let mut h = RECV.load(Ordering::Acquire);
    if h != 0 {
        return Some(HWND(h as *mut core::ffi::c_void));
    }
    std::thread::spawn(|| unsafe { pump() });
    for _ in 0..200 {
        h = RECV.load(Ordering::Acquire);
        if h != 0 {
            return Some(HWND(h as *mut core::ffi::c_void));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    dlog("recv window not ready");
    None
}

unsafe fn pump() {
    let hinst = match GetModuleHandleW(PCWSTR::null()) {
        Ok(h) => h,
        Err(e) => {
            dlog(&format!("GetModuleHandle failed: {e}"));
            return;
        }
    };
    let inst = HINSTANCE(hinst.0);
    let mut wc = WNDCLASSW {
        style: WNDCLASS_STYLES(0),
        lpfnWndProc: Some(wndproc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: inst,
        ..Default::default()
    };
    wc.lpszClassName = RECV_CLASS;
    // 同一个进程里可能被多个线程抢先注册，已存在就接着建窗
    let _ = RegisterClassW(&wc);

    let hwnd = match CreateWindowExW(
        WINDOW_EX_STYLE(0),
        RECV_CLASS,
        w!(""),
        WS_POPUP,
        0,
        0,
        0,
        0,
        None,
        None,
        Some(inst),
        None,
    ) {
        Ok(h) => h,
        Err(e) => {
            dlog(&format!("CreateWindowEx failed: {e}"));
            return;
        }
    };
    RECV.store(hwnd.0 as isize, Ordering::Release);
    dlog(&format!("recv window {:?}", hwnd));

    let mut msg = MSG::default();
    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_COPYDATA {
        let cds = &*(lp.0 as *const CopyData);
        if cds.dw_data == ARKE_TAG && !cds.lp_data.is_null() && cds.cb_data > 0 {
            let bytes = std::slice::from_raw_parts(cds.lp_data as *const u8, cds.cb_data as usize);
            let text = String::from_utf8_lossy(bytes).trim_end_matches('\0').to_string();
            if let Ok(mut slot) = REPLY.lock() {
                *slot = Some(text);
            }
            return LRESULT(1);
        }
    }
    DefWindowProcW(hwnd, msg, wp, lp)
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
            .open(std::path::Path::new(&dir).join("file-tags-arke.log"))
        {
            let _ = writeln!(f, "{msg}");
        }
    }
}
