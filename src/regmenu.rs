//! 资源管理器右键菜单：只在 HKCU 写，不需要管理员权限。
//!
//! 写三个位置：
//! - `*\shell\FileTags`                       任意文件的右键「用 FileTags 打标签」
//! - `Directory\shell\FileTags`               文件夹右键「用 FileTags 搜索此文件夹」
//! - `Directory\Background\shell\FileTags`    文件夹空白处右键「用 FileTags 搜索此文件夹」

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegOpenKeyExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ,
};

struct Entry {
    key: &'static str,
    label: &'static str,
    arg: &'static str,
}

fn entries() -> [Entry; 3] {
    [
        Entry {
            key: r"Software\Classes\*\shell\FileTags",
            label: "用 FileTags 打标签",
            arg: "\"%1\"",
        },
        Entry {
            key: r"Software\Classes\Directory\shell\FileTags",
            label: "用 FileTags 搜索此文件夹",
            arg: "\"%1\"",
        },
        Entry {
            key: r"Software\Classes\Directory\Background\shell\FileTags",
            label: "用 FileTags 搜索此文件夹",
            arg: "\"%V\"",
        },
    ]
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn set_value(key: HKEY, name: PCWSTR, value: &str) -> bool {
    let buf = wide(value);
    let bytes = unsafe {
        std::slice::from_raw_parts(buf.as_ptr() as *const u8, buf.len() * std::mem::size_of::<u16>())
    };
    unsafe { RegSetValueExW(key, name, None, REG_SZ, Some(bytes)) == ERROR_SUCCESS }
}

fn create_sub(hive: HKEY, sub: &str) -> Option<HKEY> {
    let mut h = HKEY::default();
    let sub_w = wide(sub);
    let r = unsafe {
        RegCreateKeyExW(
            hive,
            PCWSTR(sub_w.as_ptr()),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut h,
            None,
        )
    };
    if r == ERROR_SUCCESS {
        Some(h)
    } else {
        None
    }
}

/// 是否已安装（看第一条的命令键在不在）
pub fn installed() -> bool {
    let mut h = HKEY::default();
    let r = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!(r"Software\Classes\*\shell\FileTags\command"),
            None,
            KEY_READ,
            &mut h,
        )
    };
    if r == ERROR_SUCCESS {
        unsafe {
            let _ = RegCloseKey(h);
        }
        true
    } else {
        false
    }
}

/// 安装右键菜单，返回是否全部成功
pub fn install(exe: &str) -> bool {
    let mut ok = true;
    for e in entries() {
        let Some(key) = create_sub(HKEY_CURRENT_USER, e.key) else {
            ok = false;
            continue;
        };
        let good = set_value(key, PCWSTR::null(), e.label)
            && set_value(key, w!("Icon"), &format!("\"{exe}\",0"));
        unsafe {
            let _ = RegCloseKey(key);
        }
        let cmd_key = format!("{}\\command", e.key);
        let Some(ck) = create_sub(HKEY_CURRENT_USER, &cmd_key) else {
            ok = false;
            continue;
        };
        let good2 = set_value(ck, PCWSTR::null(), &format!("\"{exe}\" {}", e.arg));
        unsafe {
            let _ = RegCloseKey(ck);
        }
        ok = ok && good && good2;
    }
    ok
}

/// 卸载三条菜单
pub fn uninstall() -> bool {
    let mut ok = true;
    for e in entries() {
        let k = wide(e.key);
        let r: WIN32_ERROR = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr())) };
        // 本来就不存在也算成功
        if r != ERROR_SUCCESS && r.0 != 2 {
            ok = false;
        }
    }
    ok
}