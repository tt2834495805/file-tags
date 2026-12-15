//! 窗口级半透明（仅 mini 形态使用）。
//!
//! WebView2 走自己的 DirectComposition 子窗口，逐像素透明（DWM 亚克力 /
//! layered color key / no-redirection-bitmap）都会被它的白底合成盖掉，
//! 这是之前四组实验验证过的死路。
//!
//! 但 `WS_EX_LAYERED + SetLayeredWindowAttributes(LWA_ALPHA)` 是 DWM 对
//! **整个顶层窗口最终合成结果**做 uniform alpha 混合，子窗口也包含在内，
//! 实测可以透出桌面（2026-12，alpha=160 截图可见背后窗口文字）。
//! 代价是窗口内所有内容一起变淡，所以只在小而紧凑的 mini 形态开启。

use windows::Win32::Foundation::{COLORREF, HWND};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongW, SetLayeredWindowAttributes, SetWindowLongW, GWL_EXSTYLE, LWA_ALPHA,
    WS_EX_LAYERED,
};

/// mini 形态的整窗不透明度（0 全透 ~ 255 不透明）。
/// 168 ≈ 66%：背后的正文看得清，才能边看边打标签；控件靠纯白底 + 描边撑住轮廓。
/// 注：LWA_ALPHA 是整窗统一混合，无法让控件单独 255，这是窗口合成层面的限制。
const MINI_ALPHA: u8 = 168;

/// 开启/关闭 mini 半透明。关闭时恢复完全不透明；保留 `WS_EX_LAYERED`
/// 样式本身不影响正常显示，避免反复增删样式引起重建。
pub fn set_mini(hwnd: HWND, on: bool) {
    unsafe {
        if on {
            // GWL_EXSTYLE 是 32 位值，用非 Ptr 版在 x86_64-gnu 上也最稳。
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            if (ex as u32 & WS_EX_LAYERED.0) == 0 {
                SetWindowLongW(hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED.0 as i32);
            }
            let r = SetLayeredWindowAttributes(hwnd, COLORREF(0), MINI_ALPHA, LWA_ALPHA);
            dlog(&format!("on alpha={MINI_ALPHA} ok={}", r.is_ok()));
        } else {
            let r = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
            dlog(&format!("off alpha=255 ok={}", r.is_ok()));
        }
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
            .open(std::path::Path::new(&dir).join("file-tags-glass.log"))
        {
            let _ = writeln!(f, "{msg}");
        }
    }
}
