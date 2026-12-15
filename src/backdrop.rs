//! mini 形态的「毛玻璃底板」：把窗口背后的桌面采样成一张小图，交给页面当背景。
//!
//! 为什么不用系统亚克力：Windows 的 Mica/Acrylic 要求宿主渲染器输出**逐像素 alpha**
//! （WinUI3 用 Composition，Electron 用 Chromium 的 transparent surface）。
//! WebView2 在 windowed 宿主下 swapchain 恒为不透明，`DefaultBackgroundColor`
//! 设成 0 alpha 也只在页面内部生效，桌面永远透不出来——这一点已实测四轮。
//! 因此这里走「采样 + 页面内模糊」这条等价路线：除了移动瞬间会略滞后，观感
//! 和真亚克力一致，且重点是可以让控件保持 100% 实心。

use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tao::event_loop::EventLoopProxy;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HALFTONE,
    HGDIOBJ, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};

use crate::UserEvent;

/// 毛玻璃底图开关。目前**关闭**：采样是 1/6 缩放的静态快照 + 模糊，
/// 背后的正文彻底看不清，而「边看边打标签」才是这个窗口存在的理由。
/// 真正能读背后内容的是整窗 `LWA_ALPHA`（见 `glass.rs`）。
/// 想试毛玻璃观感时把这里改成 true 即可，其余链路是通的。
pub const ENABLED: bool = false;

/// 连续移动时的去抖代号，只有最后一次采样会真正下发。
static GEN: AtomicU64 = AtomicU64::new(0);

/// 采样缩小倍数：模糊之后看不出来，但数据量从几 MB 降到几十 KB。
const DIVISOR: i32 = 6;

/// 让本窗口对「屏幕采集」隐身。不清掉的话采到的会是它自己，形成无限套娃。
pub fn set_hidden_from_capture(hwnd: HWND, hidden: bool) {
    unsafe {
        let _ = SetWindowDisplayAffinity(
            hwnd,
            if hidden { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE },
        );
    }
}

/// 请求一次异步采样（去抖 + 后台线程，不阻塞事件循环）。
pub fn refresh(hwnd: HWND, proxy: EventLoopProxy<UserEvent>) {
    let raw = hwnd.0 as isize;
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        // 拖窗过程中位置一直在变，等它停下来再采
        std::thread::sleep(Duration::from_millis(140));
        if GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let hwnd = HWND(raw as *mut c_void);
        let shot = grab(hwnd);
        let _ = proxy.send_event(UserEvent::Frost(shot));
    });
}

/// 取消挂起的采样（退出 mini 时调用）。
pub fn cancel() {
    GEN.fetch_add(1, Ordering::SeqCst);
}

/// 抓窗口所在矩形，缩到 1/6，编码成 BMP data URL。
fn grab(hwnd: HWND) -> Option<String> {
    unsafe {
        let mut r = RECT::default();
        GetWindowRect(hwnd, &mut r).ok()?;
        let w = r.right - r.left;
        let h = r.bottom - r.top;
        if w <= 0 || h <= 0 {
            return None;
        }
        let dw = (w / DIVISOR).max(8);
        let dh = (h / DIVISOR).max(8);

        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: dw,
                // 负高度 = 自上而下存，省一次翻转
                biHeight: -dh,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: 0,
                biSizeImage: (dw * dh * 4) as u32,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(Some(mem), &bi, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
        if bits.is_null() {
            let _ = DeleteObject(HGDIOBJ(dib.0));
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);
            return None;
        }
        let old = SelectObject(mem, HGDIOBJ(dib.0));
        let _ = SetStretchBltMode(mem, HALFTONE);
        let _ = StretchBlt(
            mem,
            0,
            0,
            dw,
            dh,
            Some(screen),
            r.left,
            r.top,
            w,
            h,
            SRCCOPY,
        );

        let len = (dw * dh * 4) as usize;
        let pixels = std::slice::from_raw_parts(bits as *const u8, len);
        let bmp = encode_bmp(dw as u32, dh as u32, pixels);
        let url = format!("data:image/bmp;base64,{}", b64(&bmp));

        SelectObject(mem, old);
        let _ = DeleteObject(HGDIOBJ(dib.0));
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        Some(url)
    }
}

fn encode_bmp(w: u32, h: u32, pixels: &[u8]) -> Vec<u8> {
    let n = pixels.len() as u32;
    let mut out = Vec::with_capacity(54 + n as usize);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&(54 + n).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&54u32.to_le_bytes());
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(w as i32).to_le_bytes());
    out.extend_from_slice(&(-(h as i32)).to_le_bytes()); // 负高度 = top-down
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    out.extend_from_slice(&n.to_le_bytes());
    out.extend_from_slice(&[0u8; 16]);
    // BMP 32 位按 BGRA；GDI 给的就是 BGRA，alpha 位补满
    let mut body = pixels.to_vec();
    for px in body.chunks_exact_mut(4) {
        px[3] = 255;
    }
    out.extend_from_slice(&body);
    out
}

fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(data.len() / 3 * 4 + 4);
    for c in data.chunks(3) {
        let b0 = c[0] as u32;
        let b1 = *c.get(1).unwrap_or(&0) as u32;
        let b2 = *c.get(2).unwrap_or(&0) as u32;
        let v = (b0 << 16) | (b1 << 8) | b2;
        s.push(T[(v >> 18) as usize & 63] as char);
        s.push(T[(v >> 12) as usize & 63] as char);
        s.push(if c.len() > 1 {
            T[(v >> 6) as usize & 63] as char
        } else {
            '='
        });
        s.push(if c.len() > 2 {
            T[v as usize & 63] as char
        } else {
            '='
        });
    }
    s
}