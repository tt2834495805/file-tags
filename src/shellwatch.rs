//! 资源管理器/文件选择变化的轻量监听。
//!
//! 原来 500ms 硬轮询一次 Shell COM，笔记本上一直有 CPU 尾巴。这里用
//! `SetWinEventHook` 订阅「获得焦点 / 选中项变化」两类无障碍事件：资源管理器
//! 换目录、点文件都会触发，收到就通过 channel 叫醒主监听线程立刻探一次；
//! 事件迟迟不来时主线程仍有 2s 的兜底轮询，保证不会卡住不更新。
//!
//! 事件的来源是全系统的，这里只做一件事：判断前台窗口是不是资源管理器，
//! 不是就直接丢弃，避免别家程序的选中变化把我们叫醒。

use std::sync::mpsc::Sender;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetClassNameW, GetForegroundWindow, GetMessageW, TranslateMessage, MSG,
    WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
};

const EVENT_OBJECT_FOCUS: u32 = 0x8005;
const EVENT_OBJECT_SELECTION: u32 = 0x8006;

static TX: OnceLock<Sender<()>> = OnceLock::new();

/// 起一个带消息泵的线程挂 hook。可重复调用，只生效一次。
pub fn start(tx: Sender<()>) {
    if TX.set(tx).is_err() {
        return;
    }
    std::thread::spawn(|| unsafe {
        let hook = SetWinEventHook(
            EVENT_OBJECT_FOCUS,
            EVENT_OBJECT_SELECTION,
            None,
            Some(callback),
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        if hook.0.is_null() {
            return; // 挂不上就靠兜底轮询，功能不受影响
        }
        // WINEVENT_OUTOFCONTEXT 的回调靠本线程的消息泵投递，必须自己泵
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let _ = hook;
    });
}

unsafe extern "system" fn callback(
    _hook: HWINEVENTHOOK,
    _event: u32,
    _hwnd: HWND,
    _id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    // 只看前台是不是资源管理器窗口；别家程序的选中事件与我们无关
    if !foreground_is_explorer() {
        return;
    }
    // 键盘连续移动选择时会刷一串事件，80ms 内只叫醒一次
    static LAST: OnceLock<std::sync::Mutex<Option<Instant>>> = OnceLock::new();
    let lock = LAST.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut g) = lock.lock() {
        let now = Instant::now();
        if let Some(prev) = *g {
            if now.duration_since(prev) < Duration::from_millis(80) {
                return;
            }
        }
        *g = Some(now);
    }
    if let Some(tx) = TX.get() {
        let _ = tx.send(());
    }
}

fn foreground_is_explorer() -> bool {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return false;
        }
        let mut buf = [0u16; 64];
        let n = GetClassNameW(hwnd, &mut buf);
        if n <= 0 {
            return false;
        }
        let class = String::from_utf16_lossy(&buf[..n as usize]);
        // CabinetWClass/WW_Class 是资源管理器主窗口，ExploreWClass 是老式单窗口
        class == "CabinetWClass" || class == "ExploreWClass" || class == "WW_Class"
    }
}