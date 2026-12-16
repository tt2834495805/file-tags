//! FileTags · Rust 版主程序
//!
//! Electron 版本里由 Node 做的事情（标签重命名、Everything 检索、资源管理器选中
//! 监测、预览流服务）全部搬到 Rust 侧，前端只做渲染和交互。

#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

mod arke;
mod assets;
mod backdrop;
mod dirwatch;
mod everything;
mod explorer;
mod glass;
mod media;
mod regmenu;
mod shellwatch;
mod single;
mod store;
mod tagcore;
mod tagops;
mod tray;
mod video;

use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Icon, WindowBuilder};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, SetForegroundWindow, ShowWindow, SW_HIDE, SW_RESTORE, SW_SHOWMAXIMIZED,
    SW_SHOWNOACTIVATE, SW_SHOWNORMAL,
};
use wry::{http::Request, WebViewBuilder};

const DEFAULT_WIDTH: f64 = 1240.0;
const DEFAULT_HEIGHT: f64 = 960.0;
/// 简洁模式小窗尺寸（贴边打标签用）
const SIMPLE_WIDTH: f64 = 392.0;
const SIMPLE_HEIGHT: f64 = 720.0;

enum UserEvent {
    /// 往页面里执行一段 JS
    Eval(String),
    /// 后台采样完成：Some(data URL) 是窗口背后的毛玻璃底图，None 表示采样失败
    Frost(Option<String>),
    /// 请求重新采样一次（窗口移动 / 尺寸变化 / 页面刚加载完）
    FrostRefresh,
    /// 文件管理器（资源管理器 / Arke）里选中项变了：路径 + 来源
    Detected(String, String),
    /// 窗口动作：min / max / close / drag
    Window_(String),
    /// 切换简洁模式
    Simple(bool),
    /// 悬浮跟随模式：隐藏主界面，选中文件时在鼠标旁弹出简洁窗，失焦隐藏
    Float(bool),
    /// 前端量好第一个历史标签的位置，后端据此把窗口摆到鼠标下面
    FloatAnchor {
        path: String,
        x: f64,
        y: f64,
        vw: f64,
        vh: f64,
    },
    /// 简洁模式的 mini 形态：窗口高度贴着内容走
    SimpleSize(f64),
    /// mini 形态开关：开启时整窗半透明
    Mini(bool),
    /// 从托盘恢复主窗口
    ShowWindow,

    Exit,
}

pub(crate) struct AppState {
    pub(crate) store: store::Store,
    pub(crate) es: Option<PathBuf>,
    pub(crate) es_ready: bool,
    pub(crate) watching: bool,
    pub(crate) port: u16,
    /// 最近几次改名的 (原路径, 新路径)，供「撤销」按反序改回去
    pub(crate) undo: Vec<Vec<(String, String)>>,
    /// 最近一次搜索的参数：目录变化后自动重搜时复用
    pub(crate) last_search: Option<(String, bool, bool, String)>,
    /// 搜索结果所在目录的监听通道，do_search 结束时把目录列表发过去
    pub(crate) watch_tx: Option<std::sync::mpsc::Sender<Vec<String>>>,
}

impl AppState {
    fn new() -> Self {
        let es = everything::locate();
        let port = media::start(10010);
        Self {
            store: store::Store::load(),
            es_ready: es.is_some(),
            es,
            watching: false,
            port,
            undo: Vec::new(),
            last_search: None,
            watch_tx: None,
        }
    }
}

/// 应用图标：构建时由 docs\icon.svg 生成（见 docs\make-icon.ps1）
fn window_icon() -> Option<Icon> {
    const RGBA: &[u8] = include_bytes!("icon.rgba");
    Icon::from_rgba(RGBA.to_vec(), 256, 256).ok()
}

/// 启动分段时间戳：`FT_DEBUG` 打开时打到 stderr，用来判断哪一段拖慢了打开速度。
static BOOT: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

fn boot_mark(what: &str) {
    if std::env::var("FT_DEBUG").is_err() {
        return;
    }
    let t0 = BOOT.get_or_init(std::time::Instant::now);
    let line = format!("boot {what}: {} ms", t0.elapsed().as_millis());
    // 落文件：GUI 程序没有控制台，stderr 在双击启动时看不到
    if let Ok(dir) = std::env::var("TEMP") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::path::Path::new(&dir).join("file-tags-boot.log"))
        {
            let _ = writeln!(f, "{line}");
        }
    }
}

/// 给窗口类挂一张白色底刷：WebView2 还在初始化时先把白面板画出来。
fn paint_placeholder(window: &tao::window::Window) {
    use tao::platform::windows::WindowExtWindows;
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::Graphics::Gdi::{CreateSolidBrush, InvalidateRect};
    use windows::Win32::UI::WindowsAndMessaging::{SetClassLongPtrW, GCLP_HBRBACKGROUND};
    unsafe {
        let brush = CreateSolidBrush(COLORREF(0x00FF_FFFF));
        let hwnd = HWND(window.hwnd() as *mut core::ffi::c_void);
        SetClassLongPtrW(hwnd, GCLP_HBRBACKGROUND, brush.0 as isize);
        let _ = InvalidateRect(Some(hwnd), None, true);
    }
}

/// tao 窗口句柄转 windows-rs HWND。
/// 存档里的普通模式窗口几何是否还在当前虚拟屏幕内（换显示器 / 拔副屏后别把窗口还原到屏幕外）。
/// 尺寸不合理（过小 / 过大）也当作无效。
fn geom_on_screen(x: i32, y: i32, w: u32, h: u32) -> bool {
    if !(480..=16000).contains(&w) || !(360..=12000).contains(&h) {
        return false;
    }
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
            SM_YVIRTUALSCREEN,
        };
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        // 标题栏中间那一点至少落在虚拟屏幕内，用户还能拖回来
        let title_x = x + (w as i32) / 2;
        let title_y = y + 20;
        vw > 0 && vh > 0 && title_x >= vx && title_x <= vx + vw && title_y >= vy && title_y <= vy + vh
    }
}

fn hwnd_of(window: &tao::window::Window) -> HWND {
    HWND(window.hwnd() as *mut core::ffi::c_void)
}

fn main() {
    boot_mark("start");

    // 单实例：资源管理器右键多开时就只留一个进程，其余把已有窗口叫到前面后立刻退出。
    // 放在所有初始化之前，重复启动才可能是毫秒级。
    if single::already_running() {
        // 资源管理器右键"打开方式"会把文件路径放在 argv[1]，转给已有实例
        let arg = std::env::args()
            .skip(1)
            .find(|a| !a.starts_with("--"))
            .filter(|a| Path::new(a).exists());
        let ok = single::activate_existing(arg.as_deref());
        boot_mark(&format!("single-instance exit activated={ok}"));
        return;
    }

    explorer::init_com();
    boot_mark("init_com");

    // 上次异常退出可能留下转码碎片，先清一次
    video::clear();
    boot_mark("video::clear");

    // 命令行长参数：排障用，把当前选中项打到 stdout 和 %TEMP%\file-tags-selected.txt
    let argv: Vec<String> = std::env::args().collect();
    if argv.iter().any(|a| a == "--get-selected") {
        let mut lines: Vec<String> = Vec::new();
        let t0 = std::time::Instant::now();
        let ex = explorer::selected_path();
        if std::env::var("FT_DEBUG").is_ok() {
            eprintln!("explorer::selected_path {} ms", t0.elapsed().as_millis());
        }
        if let Some(p) = ex {
            lines.push(format!("explorer\t{p}"));
        }
        if let Some(pick) = arke::pick() {
            if let Some(p) = pick.paths.first() {
                lines.push(format!("arke\t{p}"));
            }
        }
        let text = lines.join("\n");
        if let Ok(dir) = std::env::var("TEMP") {
            let _ = fs::write(Path::new(&dir).join("file-tags-selected.txt"), &text);
        }
        use std::io::Write;
        let _ = std::io::stdout().write_all(text.as_bytes());
        return;
    }

    // 命令行排障：起一个边转边播的流，打印地址后服务到转完（不出窗口）
    if let Some(pos) = argv.iter().position(|a| a == "--video-live") {
        let p = argv.get(pos + 1).cloned().unwrap_or_default();
        // 可选第三个参数：从第几秒起转
        let ss = argv
            .get(pos + 2)
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(0.0);
        media::start(10010);
        match (video::locate(), video::probe(&video::locate().unwrap_or_default(), &p)) {
            (Some(ff), Some(info)) => {
                let out = if ss > 0.05 {
                    video::view_path(&p, ss)
                } else {
                    video::live_path(&p)
                };
                println!("out={}", out.display());
                println!("url={}", media::url_live(&out.to_string_lossy()));
                let t0 = std::time::Instant::now();
                match video::spawn_live(&ff, &p, &out, &info, ss) {
                    Ok(mut child) => {
                        if let Some(stdout) = child.stdout.take() {
                            use std::io::BufRead;
                            for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
                                if let Some(v) = line.trim().strip_prefix("out_time_ms=") {
                                    if let Ok(us) = v.trim().parse::<f64>() {
                                        println!("t={:.2}s", us / 1_000_000.0);
                                    }
                                }
                            }
                        }
                        let _ = child.wait();
                        let _ = std::fs::write(video::done_path(&out), b"1");
                        let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                        println!("transcode_ms={} bytes={size}", t0.elapsed().as_millis());
                    }
                    Err(e) => println!("spawn 失败：{e}"),
                }
            }
            _ => println!("ffmpeg 或 probe 失败"),
        }
        // 留点时间让 /live 把尾巴发完
        std::thread::sleep(std::time::Duration::from_secs(20));
        return;
    }

    // 命令行排障：跑一遍视频兜底链路（探测 → 换容器/转码 → 抽帧），不出窗口
    if let Some(pos) = argv.iter().position(|a| a == "--video-prepare") {
        let p = argv.get(pos + 1).cloned().unwrap_or_default();
        match video::locate() {
            None => println!("ffmpeg 未找到"),
            Some(ff) => {
                println!("ffmpeg={}", ff.display());
                println!("cache={}", video::cache_dir().display());
                if let Some(i) = video::probe(&ff, &p) {
                    println!(
                        "v={} a={} dur={:.2} {}x{}",
                        i.vcodec, i.acodec, i.duration, i.width, i.height
                    );
                } else {
                    println!("probe 失败");
                }
                let t0 = std::time::Instant::now();
                let mut cb = |pct: u8| {
                    if pct % 20 == 0 {
                        println!("  pct={pct}");
                    }
                };
                match video::prepare(&ff, &p, &mut cb) {
                    Ok(out) => println!("out={} ms={}", out.display(), t0.elapsed().as_millis()),
                    Err(e) => println!("err={e}"),
                }
                match video::thumb(&ff, &p, 2.0) {
                    Some(t) => println!("thumb={} bytes={}", t.display(),
                        std::fs::metadata(&t).map(|m| m.len()).unwrap_or(0)),
                    None => println!("thumb=none"),
                }
            }
        }
        return;
    }

    // 命令行排障：直接跑一次搜索，把条数和前几条打到 stdout（不出窗口）
    if let Some(pos) = argv.iter().position(|a| a == "--es-probe") {
        let q = argv.get(pos + 1).cloned().unwrap_or_default();
        let one = argv.iter().any(|a| a == "--one-layer");
        let scope = argv
            .iter()
            .position(|a| a == "--scope")
            .and_then(|p| argv.get(p + 1).cloned())
            .unwrap_or_default();
        match everything::locate() {
            None => println!("es.exe 未找到"),
            Some(es) => {
                let opts = everything::SearchOpts {
                    query: q.clone(),
                    with_path: true,
                    one_layer: one,
                    parent: if scope.is_empty() { None } else { Some(scope) },
                    limit: 4000,
                };
                match everything::search(&es, &opts) {
                    Ok(list) => {
                        println!("query={q:?} one_layer={one} got={}", list.len());
                        for p in list.iter().take(5) {
                            println!("{p}");
                        }
                    }
                    Err(e) => println!("error: {e}"),
                }
            }
        }
        return;
    }

    // 命令行排障：直接导出一次备份到指定目录（不出窗口）
    if let Some(pos) = argv.iter().position(|a| a == "--export-test") {
        let dir = argv.get(pos + 1).cloned().unwrap_or_default();
        if !dir.is_empty() {
            let st = Arc::new(Mutex::new(AppState::new()));
            match write_backup(&st, &dir, &[]) {
                Ok(n) => println!("ok {n}"),
                Err(e) => println!("err {e}"),
            }
        }
        return;
    }

    // 命令行排障：只写当前筛选结果 CSV（不出窗口）
    if let Some(pos) = argv.iter().position(|a| a == "--export-filtered-test") {
        let dir = argv.get(pos + 1).cloned().unwrap_or_default();
        if !dir.is_empty() {
            let files = vec![
                json!({"path": "C:\\tmp\\a.txt", "name": "a.txt", "tags": ["收藏", "工作"], "size": 1234, "modified": 1700000000u64}),
                json!({"path": "C:\\tmp\\b,c.mp4", "name": "b,c.mp4", "tags": [], "size": 987654, "modified": 1700086400u64}),
            ];
            match write_filtered_csv(&dir, &files) {
                Ok(n) => println!("ok {n}"),
                Err(e) => println!("err {e}"),
            }
        }
        return;
    }

    // 命令行排障：直接把指定备份 JSON 恢复到存档（不出窗口）；第二个参数写 merge 则按合并模式
    if let Some(pos) = argv.iter().position(|a| a == "--import-test") {
        let path = argv.get(pos + 1).cloned().unwrap_or_default();
        let merge = argv.get(pos + 2).map(|s| s == "merge").unwrap_or(false);
        if !path.is_empty() {
            let st = Arc::new(Mutex::new(AppState::new()));
            match restore_backup(&st, &path, None, merge) {
                Ok(msg) => println!("ok {msg}"),
                Err(e) => println!("err {e}"),
            }
        }
        return;
    }

    let state = Arc::new(Mutex::new(AppState::new()));
    boot_mark("AppState::new");
    // 自动备份：开启了目录且今天还没备份过，就在后台线程写一份，不拖慢启动
    {
        let st_bg = state.clone();
        std::thread::spawn(move || {
            if let Ok(st) = st_bg.lock() {
                if st.store.auto_backup_dir.is_empty() {
                    return;
                }
                if st.store.auto_backup_last.starts_with(&local_day_stamp()) {
                    return;
                }
            }
            let _ = write_auto_backup(&st_bg, true);
        });
    }
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // 托盘常驻：关闭窗口只隐藏，监听不停，点托盘恢复。
    tray::spawn(proxy.clone());

    // 上次普通模式的窗口几何：换显示器 / 拔副屏后可能落在屏幕外，校验不通过就按默认居中
    let saved_geom: Option<(i32, i32, u32, u32, bool)> = state.lock().ok().and_then(|st| {
        match (st.store.win_x, st.store.win_y, st.store.win_w, st.store.win_h) {
            (Some(x), Some(y), Some(w), Some(h)) if geom_on_screen(x, y, w, h) => {
                Some((x, y, w, h, st.store.win_max.unwrap_or(false)))
            }
            _ => None,
        }
    });
    let simple_at_boot = state
        .lock()
        .map(|st| st.store.simple_mode || st.store.float_mode)
        .unwrap_or(false);
    let float_at_boot = state.lock().map(|st| st.store.float_mode).unwrap_or(false);

    let mut wb = WindowBuilder::new()
        .with_title("FileTags")
        .with_window_icon(window_icon())
        .with_inner_size(LogicalSize::new(DEFAULT_WIDTH, DEFAULT_HEIGHT))
        // 高度下限得让 mini 形态（约 300px）能立起来
        .with_min_inner_size(LogicalSize::new(300.0, 180.0))
        .with_decorations(false)
        // 无边框阴影会给窗口垫一层不透明的 frame，透明就废了；先关掉，建完再打开
        .with_undecorated_shadow(false)
        // 透明窗口：mini 模式下靠 CSS 半透明背景透出桌面
        .with_transparent(true);
    if !simple_at_boot {
        if let Some((x, y, w, h, maxed)) = saved_geom {
            wb = wb
                .with_inner_size(PhysicalSize::new(w, h))
                .with_position(PhysicalPosition::new(x, y))
                .with_maximized(maxed);
        }
    }
    let window = wb.build(&event_loop).expect("无法创建窗口");
    window.set_undecorated_shadow(true);
    // 悬浮模式启动时主界面不需要出现，等资源管理器选中文件再弹出小窗
    if float_at_boot {
        window.set_visible(false);
    }
    // WebView2 起来要一秒多；这期间窗口若是透明的，屏幕上什么都没有，看着就像没启动。
    // 先给窗口类挂一个白底画刷，让白面板在窗口建好（约 0.1-0.2s）就出现。
    paint_placeholder(&window);
    boot_mark("window");

    #[cfg(all(windows, debug_assertions))]
    {
        eprintln!(
            "[dbg] hwnd={:?} size={:?}",
            window.hwnd(),
            window.inner_size()
        );
    }

    let ipc_state = state.clone();
    let ipc_proxy = proxy.clone();
    let webview = WebViewBuilder::new()
        .with_html(assets::html())
        .with_transparent(true)
        .with_ipc_handler(move |req: Request<String>| {
            handle_ipc(req.body(), &ipc_state, &ipc_proxy);
        })
        .build(&window)
        .expect("无法创建 WebView");
    boot_mark("webview");

    spawn_watcher(state.clone(), proxy.clone());
    probe_everything(state.clone(), proxy.clone());

    // 搜索结果所在目录变化 → 自动重搜（后端直接重跑最近一次搜索，前端只负责收结果）
    {
        let (dir_tx, dir_rx) = std::sync::mpsc::channel::<Vec<String>>();
        if let Ok(mut st) = state.lock() {
            st.watch_tx = Some(dir_tx);
        }
        let (chg_tx, chg_rx) = std::sync::mpsc::channel::<()>();
        dirwatch::spawn(dir_rx, move || {
            let _ = chg_tx.send(());
        });
        let st = state.clone();
        let px = proxy.clone();
        std::thread::spawn(move || loop {
            if chg_rx.recv().is_err() {
                return;
            }
            // 防抖：一次改名会连发好几条通知，等它安静下来再重搜；
            // 给 Everything 约 1 秒把新文件名索引进去，免得搜到旧结果。
            std::thread::sleep(Duration::from_millis(1000));
            while chg_rx.try_recv().is_ok() {}
            let req = st.lock().ok().and_then(|s| s.last_search.clone());
            if let Some((q, with_path, one_layer, scope)) = req {
                do_search(q, with_path, one_layer, scope, st.clone(), px.clone());
            }
        });
    }

    // 启动时的窗口位置/大小：退出简洁模式时如果没记录过「进入前」的几何，就回到这里
    let boot_pos = window.outer_position().ok();
    let boot_size = window.inner_size();
    // 进入简洁模式前的正常模式几何：(x, y, w, h, 是否最大化)
    let mut normal_geom: Option<(i32, i32, u32, u32, bool)> = None;
    // 当前是否简洁模式 / 悬浮跟随 / mini 形态，决定要不要开整窗半透明
    let mut simple_active = simple_at_boot;
    let mut float_active = float_at_boot;
    let mut mini_active = state
        .lock()
        .map(|st| st.store.simple_mini)
        .unwrap_or(false);

    // 上次退出时停在简洁模式：窗口直接做成小窗，别让界面简洁了窗口还占一屏
    if simple_at_boot {
        window.set_always_on_top(true);
        window.set_inner_size(LogicalSize::new(SIMPLE_WIDTH, SIMPLE_HEIGHT));
        // 简洁模式靠监听吃饭，启动即开，省得进来还得手动点一下
        if let Ok(mut st) = state.lock() {
            st.watching = true;
        }
        // 优先用存档里上次普通模式的几何，没有才退回启动时的默认值
        normal_geom = Some(saved_geom.unwrap_or((
            boot_pos.map(|p| p.x).unwrap_or(0),
            boot_pos.map(|p| p.y).unwrap_or(0),
            boot_size.width,
            boot_size.height,
            false,
        )));
    }

    // 普通模式下实时跟踪的窗口矩形（最大化时不覆盖，保留最大化前的位置大小）
    let mut normal_rect: (i32, i32, u32, u32) = saved_geom
        .map(|(x, y, w, h, _)| (x, y, w, h))
        .unwrap_or((
            boot_pos.map(|p| p.x).unwrap_or(0),
            boot_pos.map(|p| p.y).unwrap_or(0),
            boot_size.width,
            boot_size.height,
        ));
    // 几何变化后延迟落盘（拖拽过程中事件很多，等安静 700ms 再写）
    let mut geom_dirty_at: Option<Instant> = None;
    // 退出简洁模式后隔几十毫秒再核对一次几何：Windows/tao 偶尔会把尺寸吃掉几像素
    let mut restore_fix: Option<((i32, i32), (u32, u32), Instant)> = None;
    // 悬浮跟随模式：当前小窗是否可见、待定位的文件与点击时鼠标位置
    let mut float_visible = false;
    let mut float_focused = false;
    let mut float_pending_path = String::new();
    let mut float_pending_cursor: Option<(i32, i32)> = None;
    let mut float_current = String::new();

    // 启动就停在 mini：先按整窗半透明开，前端就绪后如需毛玻璃会再请求采样。
    glass::set_mini(hwnd_of(&window), simple_active && mini_active && !backdrop::ENABLED);
    if simple_active && mini_active && backdrop::ENABLED {
        backdrop::set_hidden_from_capture(hwnd_of(&window), true);
    }

    let run_state = state.clone();
    event_loop.run(move |event, _, control_flow| {
        // 有几何变化等待落盘时用 WaitUntil 定个闹钟；AboutToWait 也会走这里，不能无条件重置成 Wait
        let geom_at = geom_dirty_at.map(|t| t + Duration::from_millis(800));
        let fix_at = restore_fix.map(|(_, _, t)| t + Duration::from_millis(80));
        // 悬浮小窗可见时定时瞄一眼前台程序：切去别的软件就收起（没点过小窗时靠它兜底）
        let float_at = if float_visible {
            Some(Instant::now() + Duration::from_millis(140))
        } else {
            None
        };
        *control_flow = match (geom_at, fix_at, float_at) {
            (a, b, c) => [a, b, c].into_iter().flatten().min().map(ControlFlow::WaitUntil).unwrap_or(ControlFlow::Wait),
        };
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                // 关闭只藏窗口：监听和托盘都留着，真正退出走托盘右键菜单。
                window.set_visible(false);
                tray::notify_hidden();
            }

            Event::UserEvent(UserEvent::Exit) => {
                // 退出前把还没落盘的窗口几何写掉
                if geom_dirty_at.is_some() && !simple_active {
                    if let Ok(mut st) = run_state.lock() {
                        st.store.win_x = Some(normal_rect.0);
                        st.store.win_y = Some(normal_rect.1);
                        st.store.win_w = Some(normal_rect.2);
                        st.store.win_h = Some(normal_rect.3);
                        st.store.win_max = Some(window.is_maximized());
                        let _ = st.store.save();
                    }
                }
                // 开了自动备份的话退出前再写一份（10 分钟内刚备过会自动跳过）
                let _ = write_auto_backup(&run_state, false);
                tray::shutdown();
                video::clear();
                *control_flow = ControlFlow::Exit;
            }

            Event::UserEvent(UserEvent::ShowWindow) => {
                // 悬浮跟随中从托盘 / 再次启动点回来：只取消悬浮并显示当前简洁 / mini 窗口，
                // 不退出简洁模式，也不恢复普通主界面几何。
                if float_active {
                    float_active = false;
                    float_visible = false;
                    float_focused = false;
                    float_pending_path.clear();
                    float_pending_cursor = None;
                    float_current.clear();
                    if let Ok(mut st) = run_state.lock() {
                        st.store.float_mode = false;
                        let _ = st.store.save();
                    }
                    emit(&proxy, json!({"type": "float", "on": false}));
                }
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
                // 后台进程抢前台常被 Windows 拦住，补一次原生恢复 + 置前。
                // 注意 SW_RESTORE 会把已最大化的窗口还原成小窗，最大化得走 SW_SHOWMAXIMIZED。
                let hwnd = hwnd_of(&window);
                let maxed_now = window.is_maximized();
                unsafe {
                    let _ = ShowWindow(hwnd, if maxed_now { SW_SHOWMAXIMIZED } else { SW_RESTORE });
                    let _ = SetForegroundWindow(hwnd);
                }
                // 隐藏到托盘时 tao 会把 WS_EX_LAYERED 样式一起清掉，重新亮出来要按当前形态补回去，
                // 否则 mini 的半透明从托盘恢复后就没了。
                if simple_active && mini_active && !backdrop::ENABLED {
                    glass::set_mini(hwnd, true);
                }
                // 从托盘回来时背后的画面可能早变了，重采一次
                if simple_active && mini_active && backdrop::ENABLED {
                    backdrop::refresh(hwnd, proxy.clone());
                }
            }

            Event::UserEvent(UserEvent::Eval(js)) => {
                let _ = webview.evaluate_script(&js);
            }

            Event::UserEvent(UserEvent::Detected(path, source)) => {
                let is_dir = Path::new(&path).is_dir();
                let mut skip_float = false;
                if float_active {
                    if is_dir {
                        skip_float = true;
                    } else {
                        // 打标签改名会让选中路径变成新文件名，属于同一个文件：只刷新内容，不重新弹窗
                        let same = float_visible && same_logical_file(&float_current, &path);
                        if !same {
                            let mut pt = windows::Win32::Foundation::POINT::default();
                            float_pending_cursor = unsafe {
                                if GetCursorPos(&mut pt).is_ok() {
                                    Some((pt.x, pt.y))
                                } else {
                                    None
                                }
                            };
                            float_pending_path = path.clone();
                            if float_visible {
                                unsafe {
                                    let _ = ShowWindow(hwnd_of(&window), SW_HIDE);
                                }
                                float_visible = false;
                                float_focused = false;
                            }
                        }
                    }
                }
                if !skip_float {
                    let js = format!(
                        "window.__ft_receive({});",
                        serde_json::to_string(&json!({"type": "detected", "path": path, "source": source, "dir": is_dir}))
                            .unwrap_or_else(|_| "null".into())
                    );
                    let _ = webview.evaluate_script(&js);
                }
            }

            Event::UserEvent(UserEvent::Window_(action)) => match action.as_str() {
                "min" => window.set_minimized(true),
                "max" => window.set_maximized(!window.is_maximized()),
                "close" => {
                    // 标题栏 X 同样是缩到托盘，不直接退出。
                    window.set_visible(false);
                    tray::notify_hidden();
                }
                "drag" => {
                    let _ = window.drag_window();
                }
                _ => {}
            },

            // 退出时把 exe 同级 cache 里的转码产物一起清掉，不留垃圾
            Event::LoopDestroyed => {
                video::clear();
            }

            Event::UserEvent(UserEvent::SimpleSize(h)) => {
                // 只动高度，宽度固定；高度由前端量内容得到。
                // 只在简洁 + mini 形态下生效，退回去时残留的 simple_height 不能改普通窗口。
                if simple_active && mini_active && h.is_finite() && h >= 100.0 {
                    window.set_inner_size(LogicalSize::new(SIMPLE_WIDTH, h));
                    // 高度变了窗口矩形也变了，底图得重采
                    if simple_active && mini_active && backdrop::ENABLED {
                        backdrop::refresh(hwnd_of(&window), proxy.clone());
                    }
                }
            }

            Event::UserEvent(UserEvent::Mini(on)) => {
                mini_active = on;
                let hwnd = hwnd_of(&window);
                if on && simple_active && backdrop::ENABLED {
                    // 毛玻璃走「采样背后画面」，控件就能保持实心；采样失败再退回整窗 alpha。
                    backdrop::set_hidden_from_capture(hwnd, true);
                    glass::set_mini(hwnd, false);
                    backdrop::refresh(hwnd, proxy.clone());
                } else {
                    backdrop::cancel();
                    backdrop::set_hidden_from_capture(hwnd, false);
                    let _ = webview.evaluate_script("window.__ft_frost && window.__ft_frost(null);");
                    glass::set_mini(hwnd, simple_active && mini_active);
                }
            }

            Event::UserEvent(UserEvent::FrostRefresh) => {
                if simple_active && mini_active && backdrop::ENABLED {
                    backdrop::refresh(hwnd_of(&window), proxy.clone());
                }
            }

            Event::UserEvent(UserEvent::Frost(shot)) => {
                let hwnd = hwnd_of(&window);
                match shot {
                    Some(url) => {
                        // 有了底图就不再整窗乘透明度了，标签/按钮保持实心
                        glass::set_mini(hwnd, false);
                        let js = format!(
                            "window.__ft_frost && window.__ft_frost({});",
                            serde_json::to_string(&url).unwrap_or_else(|_| "null".into())
                        );
                        let _ = webview.evaluate_script(&js);
                    }
                    None => {
                        // 采样不可用（权限/显卡限制）：退回整窗半透明，聊胜于无
                        glass::set_mini(hwnd, simple_active && mini_active);
                    }
                }
            }

            // 悬浮跟随窗口失焦就隐藏，等下次选中文件再弹出
            Event::WindowEvent {
                event: WindowEvent::Focused(focused),
                ..
            } => {
                if !focused && float_active && float_visible {
                    // WebView 子窗口获得内部焦点时，顶层窗口也会收到一次 Focused(false)，
                    // 但系统前台窗口仍是自己：只有真正切到别的程序才隐藏。
                    let hwnd = hwnd_of(&window);
                    let still_ours = unsafe {
                        let fg = windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow();
                        fg == hwnd
                            || windows::Win32::UI::WindowsAndMessaging::IsChild(hwnd, fg).as_bool()
                    };
                    if float_focused && !still_ours {
                        unsafe {
                            let _ = ShowWindow(hwnd, SW_HIDE);
                        }
                        float_visible = false;
                        float_focused = false;
                    }
                } else if focused && float_active && float_visible {
                    float_focused = true;
                }
            }

            // 拖窗/移动后重新采样，底图始终跟着背后的画面走；同时记录普通模式的窗口位置
            Event::WindowEvent {
                event: WindowEvent::Moved(_),
                ..
            } => {
                if simple_active && mini_active && backdrop::ENABLED {
                    backdrop::refresh(hwnd_of(&window), proxy.clone());
                }
                if !simple_active && !window.is_minimized() && !window.is_maximized() {
                    if let Ok(pos) = window.outer_position() {
                        let size = window.inner_size();
                        if size.width >= 300 && size.height >= 180 {
                            normal_rect = (pos.x, pos.y, size.width, size.height);
                            geom_dirty_at = Some(Instant::now());
                            *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(800));
                        }
                    }
                }
            }

            // 普通模式窗口大小变化 / 最大化切换：非最大化时更新矩形，最大化只记标记（等落盘时再读）
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                if !simple_active && !window.is_minimized() {
                    if window.is_maximized() {
                        geom_dirty_at = Some(Instant::now());
                        *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(800));
                    } else {
                        let size = window.inner_size();
                        if size.width >= 300 && size.height >= 180 {
                            let pos = window.outer_position().ok();
                            normal_rect = (
                                pos.map(|p| p.x).unwrap_or(normal_rect.0),
                                pos.map(|p| p.y).unwrap_or(normal_rect.1),
                                size.width,
                                size.height,
                            );
                            geom_dirty_at = Some(Instant::now());
                            *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(800));
                        }
                    }
                }
            }

            // 几何变化安静下来 → 写进 store.json；顺带核对退出简洁模式后的还原结果
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => {
                if float_active && float_visible {
                    let hwnd = hwnd_of(&window);
                    let fg = unsafe {
                        windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow()
                    };
                    let ours = fg == hwnd
                        || unsafe {
                            windows::Win32::UI::WindowsAndMessaging::IsChild(hwnd, fg).as_bool()
                        };
                    if !ours {
                        let g = explorer::foreground_group();
                        let away = g == "other"
                            || (g == "explorer"
                                && explorer::selected_path().unwrap_or_default().is_empty());
                        if away {
                            // 弹出走的是原生 ShowWindow(SW_SHOWNOACTIVATE)，Tao 缓存的可见状态还是 false，
                            // 这里必须也用原生隐藏，否则 window.set_visible(false) 会被当成无变化跳过。
                            unsafe {
                                let _ = ShowWindow(hwnd, SW_HIDE);
                            }
                            float_visible = false;
                            float_focused = false;
                        }
                    }
                }
                if let Some((pos, size, at)) = restore_fix {
                    if at.elapsed() >= Duration::from_millis(70) {
                        restore_fix = None;
                        if !simple_active && !window.is_maximized() && !window.is_minimized() {
                            let cur_pos = window.outer_position().ok();
                            let cur_size = window.inner_size();
                            let pos_ok = cur_pos
                                .map(|p| p.x == pos.0 && p.y == pos.1)
                                .unwrap_or(true);
                            let size_ok = cur_size.width == size.0 && cur_size.height == size.1;
                            if !pos_ok || !size_ok {
                                let _ = window.set_outer_position(PhysicalPosition::new(pos.0, pos.1));
                                window.set_inner_size(PhysicalSize::new(size.0, size.1));
                                normal_rect = (pos.0, pos.1, size.0, size.1);
                                geom_dirty_at = Some(Instant::now());
                            }
                        }
                    }
                }
                if geom_dirty_at.map(|t| t.elapsed() >= Duration::from_millis(750)).unwrap_or(false) {
                    geom_dirty_at = None;
                    if !simple_active {
                        let maxed = window.is_maximized();
                        if let Ok(mut st) = run_state.lock() {
                            st.store.win_x = Some(normal_rect.0);
                            st.store.win_y = Some(normal_rect.1);
                            st.store.win_w = Some(normal_rect.2);
                            st.store.win_h = Some(normal_rect.3);
                            st.store.win_max = Some(maxed);
                            let _ = st.store.save();
                        }
                    }
                }
            }


            Event::UserEvent(UserEvent::Float(on)) => {
                if on && !float_active {
                    // 悬浮跟随是简洁 / mini 模式上的叠加效果：保留当前窗口样式、尺寸与可见状态
                    if !simple_active {
                        // 防御：从普通模式直接开启时，先按上次 mini 形态进入简洁模式
                        if normal_geom.is_none() {
                            let maxed = window.is_maximized();
                            let pos = window.outer_position().ok();
                            let size = window.inner_size();
                            normal_geom = Some((
                                pos.map(|p| p.x).unwrap_or(0),
                                pos.map(|p| p.y).unwrap_or(0),
                                size.width,
                                size.height,
                                maxed,
                            ));
                        }
                        if window.is_maximized() {
                            window.set_maximized(false);
                        }
                        simple_active = true;
                        mini_active = run_state
                            .lock()
                            .map(|st| st.store.simple_mini)
                            .unwrap_or(false);
                        window.set_inner_size(LogicalSize::new(SIMPLE_WIDTH, SIMPLE_HEIGHT));
                        emit(&proxy, json!({"type": "simple", "on": true}));
                    }
                    float_active = true;
                    float_visible = true;
                    float_focused = true;
                    float_pending_path.clear();
                    float_pending_cursor = None;
                    float_current.clear();
                    window.set_always_on_top(true);
                    let mut turned_on = false;
                    if let Ok(mut st) = run_state.lock() {
                        if !st.watching {
                            st.watching = true;
                            turned_on = true;
                        }
                        st.store.float_mode = true;
                        st.store.simple_mode = true;
                        let _ = st.store.save();
                    }
                    if turned_on {
                        emit(&proxy, status_json(&run_state));
                    }
                    emit(&proxy, json!({"type": "float", "on": true}));
                } else if !on && float_active {
                    let was_visible = float_visible;
                    float_active = false;
                    float_visible = false;
                    float_focused = false;
                    float_pending_path.clear();
                    float_pending_cursor = None;
                    float_current.clear();
                    if let Ok(mut st) = run_state.lock() {
                        st.store.float_mode = false;
                        let _ = st.store.save();
                    }
                    emit(&proxy, json!({"type": "float", "on": false}));
                    // 取消悬浮后保留当前简洁 / mini 窗口；如果之前被悬浮隐藏了，重新亮出来
                    if !was_visible {
                        let hwnd = hwnd_of(&window);
                        unsafe {
                            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        }
                    }
                }
            }

            Event::UserEvent(UserEvent::FloatAnchor { path, x, y, vw, vh }) => {
                if float_active
                    && !float_pending_path.is_empty()
                    && same_logical_file(&float_pending_path, &path)
                    && x.is_finite()
                    && y.is_finite()
                    && vw > 0.0
                    && vh > 0.0
                {
                    if let Some((cx, cy)) = float_pending_cursor {
                        let inner = window.inner_size();
                        // CSS 像素 → 物理像素（按当前 DPI 缩放）
                        let scale = if inner.width > 0 {
                            inner.width as f64 / vw
                        } else {
                            1.0
                        };
                        let w = inner.width as i32;
                        let h = inner.height as i32;
                        let (left, top, right, bottom) = cursor_work_area(cx, cy);
                        let max_x = (right - w).max(left);
                        let max_y = (bottom - h).max(top);
                        let px = ((cx as f64 - x * scale).round() as i32).clamp(left, max_x);
                        let py = ((cy as f64 - y * scale).round() as i32).clamp(top, max_y);
                        let _ = window.set_outer_position(PhysicalPosition::new(px, py));
                        float_visible = true;
                        float_focused = false;
                        float_current = path.clone();
                        float_pending_path.clear();
                        float_pending_cursor = None;
                        let hwnd = hwnd_of(&window);
                        // 不抢前台焦点：资源管理器保持激活，用户可以接着点下一个文件；
                        // 小窗只以 topmost 浮在鼠标旁，点标签时才自然拿到焦点。
                        if simple_active && mini_active {
                            if backdrop::ENABLED {
                                glass::set_mini(hwnd, false);
                                backdrop::set_hidden_from_capture(hwnd, true);
                            } else {
                                glass::set_mini(hwnd, true);
                            }
                        } else {
                            // 普通简洁窗口保持不透明，别把 mini 的毛玻璃/整窗透明带进来
                            glass::set_mini(hwnd, false);
                            if backdrop::ENABLED {
                                backdrop::set_hidden_from_capture(hwnd, false);
                            }
                        }
                        unsafe {
                            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        }
                        if simple_active && mini_active && backdrop::ENABLED {
                            backdrop::refresh(hwnd, proxy.clone());
                        }
                    }
                }
            }

            Event::UserEvent(UserEvent::Simple(on)) => {
                // 退出简洁模式时顺带停掉悬浮跟随，避免残留 topmost / 隐藏状态
                if !on && float_active {
                    float_active = false;
                    float_visible = false;
                    float_focused = false;
                    float_pending_path.clear();
                    float_pending_cursor = None;
                    float_current.clear();
                    if let Ok(mut st) = run_state.lock() {
                        st.store.float_mode = false;
                        let _ = st.store.save();
                    }
                    emit(&proxy, json!({"type": "float", "on": false}));
                }
                simple_active = on;
                if on {
                    // 记住进入前的正常模式几何，退出时原样还回去
                    if normal_geom.is_none() {
                        let maxed = window.is_maximized();
                        let pos = window.outer_position().ok();
                        let size = window.inner_size();
                        normal_geom = Some((
                            pos.map(|p| p.x).unwrap_or(0),
                            pos.map(|p| p.y).unwrap_or(0),
                            size.width,
                            size.height,
                            maxed,
                        ));
                    }
                    if window.is_maximized() {
                        window.set_maximized(false);
                    }
                    window.set_always_on_top(true);
                    window.set_inner_size(LogicalSize::new(SIMPLE_WIDTH, SIMPLE_HEIGHT));
                    // 简洁模式就是跟着资源管理器 / Arke 的选中走，进来就直接开监听
                    let mut turned_on = false;
                    if let Ok(mut st) = run_state.lock() {
                        if !st.watching {
                            st.watching = true;
                            turned_on = true;
                        }
                    }
                    if turned_on {
                        emit(&proxy, status_json(&run_state));
                        toast(&proxy, "已开启监听", "ok");
                    }
                } else {
                    window.set_always_on_top(false);
                    restore_fix = None;
                    geom_dirty_at = None;
                    match normal_geom.take() {
                        // 进入前是最大化：恢复最大化就行，坐标没意义
                        Some((_, _, _, _, true)) => window.set_maximized(true),
                        Some((x, y, w, h, false)) => {
                            let _ = window.set_outer_position(PhysicalPosition::new(x, y));
                            window.set_inner_size(PhysicalSize::new(w, h));
                            normal_rect = (x, y, w, h);
                            restore_fix = Some(((x, y), (w, h), Instant::now()));
                        }
                        // 没记录（比如启动就在简洁模式）：回到启动时的位置和大小
                        None => {
                            let (w, h) = (boot_size.width, boot_size.height);
                            let x = boot_pos.map(|p| p.x).unwrap_or(normal_rect.0);
                            let y = boot_pos.map(|p| p.y).unwrap_or(normal_rect.1);
                            let _ = window.set_outer_position(PhysicalPosition::new(x, y));
                            window.set_inner_size(PhysicalSize::new(w, h));
                            normal_rect = (x, y, w, h);
                            restore_fix = Some(((x, y), (w, h), Instant::now()));
                        }
                    }
                }
                if let Ok(mut st) = run_state.lock() {
                    st.store.simple_mode = on;
                    let _ = st.store.save();
                }
                emit(
                    &proxy,
                    json!({"type": "simple", "on": on}),
                );
                // 只有简洁模式里的 mini 形态才半透明；普通简洁窗保持不透明。
                if !on {
                    backdrop::cancel();
                    backdrop::set_hidden_from_capture(hwnd_of(&window), false);
                    let _ = webview.evaluate_script("window.__ft_frost && window.__ft_frost(null);");
                }
                glass::set_mini(hwnd_of(&window), simple_active && mini_active);

            }
            _ => (),
        }
    });
}

/* ----------------------------- 与前端通信 ----------------------------- */

/// 同一个文件被我们改名后路径会变（多了 [标签] 前缀）：比较时去掉文件名前面的标签段。
fn same_logical_file(a: &str, b: &str) -> bool {
    if a.eq_ignore_ascii_case(b) {
        return true;
    }
    let key = |p: &str| -> String {
        let path = Path::new(p);
        let dir = path
            .parent()
            .and_then(|d| d.to_str())
            .unwrap_or("")
            .to_lowercase();
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let mut rest = name;
        while rest.starts_with('[') {
            if let Some(end) = rest.find(']') {
                rest = rest[end + 1..].trim_start();
            } else {
                break;
            }
        }
        format!("{}\\{}", dir, rest.to_lowercase())
    };
    key(a) == key(b)
}

/// 鼠标所在显示器的工作区（用于把悬浮小窗夹在屏幕内，别跑到看不见的地方）。
fn cursor_work_area(cx: i32, cy: i32) -> (i32, i32, i32, i32) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    unsafe {
        let mon = MonitorFromPoint(POINT { x: cx, y: cy }, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(mon, &mut mi).as_bool() {
            let r = mi.rcWork;
            return (r.left, r.top, r.right, r.bottom);
        }
    }
    (0, 0, 1920, 1080)
}

pub(crate) fn emit(proxy: &EventLoopProxy<UserEvent>, value: Value) {
    let js = format!(
        "window.__ft_receive({});",
        serde_json::to_string(&value).unwrap_or_else(|_| "null".into())
    );
    let _ = proxy.send_event(UserEvent::Eval(js));
}

pub(crate) fn toast(proxy: &EventLoopProxy<UserEvent>, text: &str, level: &str) {
    emit(
        proxy,
        json!({"type": "toast", "text": text, "level": level}),
    );
}

fn settings_json(st: &store::Store) -> Value {
    json!({
        "tagOnHead": st.tag_on_head,
        "tagCache": st.tag_cache,
        "openPreview": st.open_preview,
        "withPath": st.with_path,
        "oneLayer": st.one_layer,
        "gridMode": st.grid_mode,
        "simpleMode": st.simple_mode,
        "floatMode": st.float_mode,
        "simpleMini": st.simple_mini,
        "simplePreview": st.simple_preview,
        "simpleAutoplay": st.simple_autoplay,
        "fontScale": if st.font_scale == 0 { 100 } else { st.font_scale.clamp(80, 150) },
    })
}

pub(crate) fn history_json(st: &store::Store) -> Value {
    let list: Vec<Value> = st
        .top_tags("*", 500)
        .into_iter()
        // 第三个元素是拼音首字母：前端打字时用它命中「sb → 社保」
        .map(|(tag, n)| {
            let py = tagcore::initials(&tag);
            // 第 4 个元素是全拼：前端输入 shebao 也能命中「社保」
            let full = tagcore::full_pinyin(&tag);
            json!([tag, n, py, full])
        })
        .collect();
    json!(list)
}

fn state_json(state: &Arc<Mutex<AppState>>) -> Value {
    let st = state.lock().unwrap();
    json!({
        "type": "state",
        "settings": settings_json(&st.store),
        "fixedTags": st.store.fixed_tags,
        "archivePaths": st.store.archive_paths,
        "esReady": st.es_ready,
        "esPath": st.es.as_ref().map(|p| p.display().to_string()),
        "esInstance": everything::instance_name(),
        "port": st.port,
        "watching": st.watching,
        "history": history_json(&st.store),
        "searchHistory": st.store.search_history,
        "ctxMenu": regmenu::installed(),
        "ui": {
            "detailW": st.store.ui_detail_w,
            "pvH": st.store.ui_pv_h,
            "vol": st.store.video_vol,
            "mute": st.store.video_mute,
            "vpos": st.store.video_pos,
        },
        "backup": backup_json(&st.store),
        "pageSize": 100,
        "argv": std::env::args().collect::<Vec<_>>(),
        "version": env!("CARGO_PKG_VERSION"),
    })
}

fn status_json(state: &Arc<Mutex<AppState>>) -> Value {
    let st = state.lock().unwrap();
    json!({"type": "status", "esReady": st.es_ready, "watching": st.watching, "port": st.port,
           "esInstance": everything::instance_name()})
}

fn handle_ipc(body: &str, state: &Arc<Mutex<AppState>>, proxy: &EventLoopProxy<UserEvent>) {
    let v: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => return,
    };
    let cmd = v.get("cmd").and_then(|c| c.as_str()).unwrap_or("");
    match cmd {
        "init" => {
            boot_mark("first init (界面起来了)");
            emit(proxy, state_json(state))
        }

        "search" => {
            let q = v.get("q").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            let with_path = v.get("withPath").and_then(|x| x.as_bool()).unwrap_or(true);
            let one_layer = v.get("oneLayer").and_then(|x| x.as_bool()).unwrap_or(false);
            let scope = v
                .get("scope")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if q.is_empty() {
                // 清空搜索：停掉目录监听，别让后台自动重搜把列表又填回来；
                // 同时推进搜索代号，把还在跑的旧搜索彻底作废
                let gen = SEARCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
                if let Ok(mut st) = state.lock() {
                    st.last_search = None;
                    if let Some(tx) = &st.watch_tx {
                        let _ = tx.send(Vec::new());
                    }
                }
                emit(
                    proxy,
                    json!({"type": "search", "seq": gen, "items": [], "total": 0}),
                );
                return;
            }
            if let Ok(mut st) = state.lock() {
                st.store.with_path = with_path;
                st.store.one_layer = one_layer;
                // 历史里只记用户真正输入的关键词；点标签筛选时 raw 为空，不能把合成的
                // `[标签]` / `a|b` 查询参数记进去，否则之后从搜索历史回显到搜索框会很怪
                let raw = v.get("raw").and_then(|x| x.as_str()).unwrap_or("").trim();
                if !raw.is_empty() {
                    st.store.record_search(raw);
                    let _ = st.store.save();
                    emit(
                        proxy,
                        json!({"type": "searchHistory", "items": st.store.search_history}),
                    );
                }
                st.last_search = Some((q.clone(), with_path, one_layer, scope.clone()));
            }
            do_search(q, with_path, one_layer, scope, state.clone(), proxy.clone());
        }

        "select" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("");
            emit(proxy, json!({"type": "file", "file": file_json(path)}));
        }

        "add_tags" => {
            let paths = str_list(&v, "paths");
            let tags = str_list(&v, "tags");
            if paths.is_empty() || tags.is_empty() {
                return;
            }
            mute_watcher();
            tagops::apply_tags(paths, tags, true, state, proxy);
        }

        "del_tag" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let tag = v.get("tag").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if path.is_empty() || tag.is_empty() {
                return;
            }
            mute_watcher();
            tagops::apply_tags(vec![path], vec![tag], false, state, proxy);
        }

        // 批量移除标签：给一批文件同时去掉若干标签（批量操作条用）
        "del_tag_many" => {
            let paths = str_list(&v, "paths");
            let tags = str_list(&v, "tags");
            if paths.is_empty() || tags.is_empty() {
                return;
            }
            mute_watcher();
            tagops::apply_tags(paths, tags, false, state, proxy);
        }

        "strip" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if path.is_empty() {
                return;
            }
            let name = tagcore::file_name(&path);
            let tags = tagcore::get_tags(&name);
            if tags.is_empty() {
                toast(proxy, "这个文件没有标签", "info");
                return;
            }
            mute_watcher();
            tagops::apply_tags(vec![path], tags, false, state, proxy);
        }

        "rename" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            if path.is_empty() || name.is_empty() {
                return;
            }
            mute_watcher();
            match tagops::rename_with_retry(&path, &name) {
                Ok(new_path) => {
                    tagops::record_undo(state, vec![(path.clone(), new_path.clone())]);
                    emit(
                        proxy,
                        json!({
                            "type": "renamed",
                            "changes": [[path, new_path]],
                            "file": file_json(&new_path),
                            "text": "已重命名"
                        }),
                    )
                }
                Err(e) => toast(proxy, &e, "error"),
            }
        }

        // 保存用户自定义的固定标签（详情面板 / 简洁模式里那排快捷标签）
        "set_fixed_tags" => {
            let raw = str_list(&v, "tags");
            let mut out: Vec<String> = Vec::new();
            for t in raw {
                let t = t.trim().to_string();
                if t.is_empty() || out.iter().any(|x| x == &t) {
                    continue;
                }
                out.push(t);
            }
            if let Some((tag, c)) = tagops::bad_tag(&out) {
                toast(
                    proxy,
                    &format!("固定标签「{}」里有非法字符 {}，文件名不能包含它", tag, c),
                    "error",
                );
                return;
            }
            out.truncate(12);
            if let Ok(mut st) = state.lock() {
                st.store.fixed_tags = out.clone();
                let _ = st.store.save();
            }
            emit(proxy, json!({"type": "fixedTags", "tags": out}));
        }

        // 撤销上一次改名：把那一批文件按反序改回原名
        "undo_rename" => {
            mute_watcher();
            tagops::undo_last(state, proxy);
        }

        // 标签改名/合并：当前搜索结果里带 [from] 的文件统一换成 [to]
        "rename_tag" => {
            let from = v.get("from").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let to = v.get("to").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let paths = str_list(&v, "paths");
            if from.is_empty() || to.is_empty() || paths.is_empty() {
                return;
            }
            mute_watcher();
            tagops::rename_tag(from, to, paths, state, proxy);
        }

        "open" => {
            if let Some(p) = v.get("path").and_then(|x| x.as_str()) {
                shell_open(p);
            }
        }

        // WebView 播不了（容器或编码不认）时，用 ffmpeg 换容器/转码到 exe 同级 cache
        "video_prepare" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if path.is_empty() {
                return;
            }
            let seek = v.get("seek").and_then(|x| x.as_f64()).unwrap_or(0.0);
            prepare_video(path, seek, proxy.clone());
        }

        // 抽一帧当封面：连首帧都渲染不出来时用
        "video_thumb" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if path.is_empty() {
                return;
            }
            thumb_video(path, proxy.clone());
        }

        "reveal" => {
            if let Some(p) = v.get("path").and_then(|x| x.as_str()) {
                let _ = std::process::Command::new("explorer")
                    .arg(format!("/select,\"{}\"", p))
                    .spawn();
            }
        }

        "archive_add" => {
            let owner = HWND(std::ptr::null_mut());
            if let Some(dir) = explorer::pick_folder(owner) {
                if let Ok(mut st) = state.lock() {
                    if !st.store.archive_paths.iter().any(|p| p.eq_ignore_ascii_case(&dir)) {
                        st.store.archive_paths.push(dir);
                        let _ = st.store.save();
                    }
                    emit(proxy, json!({"type": "archive", "paths": st.store.archive_paths}));
                }
            }
        }

        // 前端把当前展示结果所在的目录报过来，目录一变就自动重搜
        "watch_dirs" => {
            let dirs = str_list(&v, "dirs");
            if let Ok(st) = state.lock() {
                if let Some(tx) = &st.watch_tx {
                    let _ = tx.send(dirs);
                }
            }
        }

        "clear_search_history" => {
            if let Ok(mut st) = state.lock() {
                st.store.search_history.clear();
                let _ = st.store.save();
            }
            emit(proxy, json!({"type": "searchHistory", "items": []}));
        }

        // 资源管理器右键菜单：写 / 删 HKCU 注册表
        // 界面偏好（面板尺寸、视频音量/静音）存进 store.json：WebView 里 localStorage 不可用
        "ui_set" => {
            if let Some(ui) = v.get("ui") {
                if let Ok(mut st) = state.lock() {
                    let mut dirty = false;
                    if let Some(w) = ui.get("detailW").and_then(|x| x.as_u64()) {
                        st.store.ui_detail_w = w as u32;
                        dirty = true;
                    }
                    if let Some(h) = ui.get("pvH").and_then(|x| x.as_u64()) {
                        st.store.ui_pv_h = h as u32;
                        dirty = true;
                    }
                    if let Some(vol) = ui.get("vol").and_then(|x| x.as_f64()) {
                        st.store.video_vol = Some(vol as f32);
                        dirty = true;
                    }
                    if let Some(m) = ui.get("mute").and_then(|x| x.as_bool()) {
                        st.store.video_mute = Some(m);
                        dirty = true;
                    }
                    if dirty {
                        let _ = st.store.save();
                    }
                }
            }
        }

        // 视频上次播放位置：sec > 3 记下，否则删掉（看完了 / 回到开头）
        "video_pos" => {
            let path = v.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let sec = v.get("sec").and_then(|x| x.as_f64()).unwrap_or(0.0) as f32;
            if !path.is_empty() {
                if let Ok(mut st) = state.lock() {
                    if sec > 3.0 {
                        st.store.video_pos.insert(path.clone(), sec);
                        // 上限 300 条：超了就把字典序最前的若干条清掉（够用即可）
                        let excess = st.store.video_pos.len().saturating_sub(300);
                        if excess > 0 {
                            let victims: Vec<String> = st
                                .store
                                .video_pos
                                .keys()
                                .filter(|k| *k != &path)
                                .take(excess)
                                .cloned()
                                .collect();
                            for k in victims {
                                st.store.video_pos.remove(&k);
                            }
                        }
                    } else {
                        st.store.video_pos.remove(&path);
                    }
                    let _ = st.store.save();
                }
            }
        }

        "ctx_menu" => {
            let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(false);
            let ok = if on {
                let exe = std::env::current_exe()
                    .map(|p| p.display().to_string())
                    .unwrap_or_default();
                regmenu::install(&exe)
            } else {
                regmenu::uninstall()
            };
            let now = regmenu::installed();
            emit(proxy, json!({"type": "ctxMenu", "on": now}));
            if ok {
                toast(
                    proxy,
                    if now { "已添加资源管理器右键菜单" } else { "已移除资源管理器右键菜单" },
                    "ok",
                );
            } else {
                toast(proxy, "右键菜单设置失败", "error");
            }
        }

        // 导出备份：弹目录选择框。
        // mode = "full"（默认）：JSON 备份 + 标签统计 CSV + 文件清单 CSV；
        // mode = "filtered"：只导出当前筛选结果一份 CSV（含未打标签文件，带大小 / 修改时间）
        "export_backup" => {
            let mode = v.get("mode").and_then(|x| x.as_str()).unwrap_or("full");
            let files: Vec<Value> = v
                .get("files")
                .and_then(|x| x.as_array())
                .cloned()
                .unwrap_or_default();
            let title = if mode == "filtered" { "选择导出目录（当前筛选结果 CSV）" } else { "选择导出目录" };
            let dir = explorer::pick_folder_title(HWND(std::ptr::null_mut()), title);
            if let Some(dir) = dir {
                if mode == "filtered" {
                    match write_filtered_csv(&dir, &files) {
                        Ok(name) => toast(proxy, &format!("已导出当前结果 {} 项到 {dir}（{name}）", files.len()), "ok"),
                        Err(e) => toast(proxy, &format!("导出失败：{e}"), "error"),
                    }
                } else {
                    match write_backup(state, &dir, &files) {
                        Ok(json_name) => toast(proxy, &format!("已导出到 {dir}（{json_name} 等）"), "ok"),
                        Err(e) => toast(proxy, &format!("导出失败：{e}"), "error"),
                    }
                }
            }
        }

        // 自动备份：选一个目录开启（设定后立刻备份一次）
        "auto_backup_set" => {
            let dir = match v
                .get("dir")
                .and_then(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            {
                Some(d) => Some(d),
                None => explorer::pick_folder_title(HWND(std::ptr::null_mut()), "选择自动备份目录"),
            };
            let Some(dir) = dir else { return };
            if let Ok(mut st) = state.lock() {
                st.store.auto_backup_dir = dir.clone();
                let _ = st.store.save();
            }
            emit_backup(state, proxy);
            match write_auto_backup(state, true) {
                Ok(Some(name)) => toast(proxy, &format!("已开启自动备份到 {dir}（{name}）"), "ok"),
                Ok(None) => {}
                Err(e) => toast(proxy, &format!("自动备份失败：{e}"), "error"),
            }
            emit_backup(state, proxy);
        }

        "auto_backup_now" => {
            match write_auto_backup(state, true) {
                Ok(Some(name)) => toast(proxy, &format!("已备份（{name}）"), "ok"),
                Ok(None) => toast(proxy, "还没设置自动备份目录", "info"),
                Err(e) => toast(proxy, &format!("自动备份失败：{e}"), "error"),
            }
            emit_backup(state, proxy);
        }

        "auto_backup_off" => {
            if let Ok(mut st) = state.lock() {
                st.store.auto_backup_dir.clear();
                let _ = st.store.save();
            }
            emit_backup(state, proxy);
            toast(proxy, "已关闭自动备份（已有备份文件保留）", "ok");
        }

        // 从备份恢复：选一个导出过的 file-tags-backup-*.json。
        // mode = "overwrite"（默认）：设置与标签全部按备份替换；mode = "merge"：合并计数与列表，保留当前设置。
        "import_backup" => {
            let merge = v.get("mode").and_then(|x| x.as_str()).unwrap_or("overwrite") == "merge";
            let path = explorer::pick_json_file(HWND(std::ptr::null_mut()), "选择要恢复的 FileTags 备份");
            let Some(path) = path else { return };
            match restore_backup(state, &path, Some(proxy), merge) {
                Ok(msg) => toast(proxy, &msg, "ok"),
                Err(e) => toast(proxy, &format!("导入失败：{e}"), "error"),
            }
        }

        "archive_del" => {
            let dir = v.get("path").and_then(|x| x.as_str()).unwrap_or("");
            if let Ok(mut st) = state.lock() {
                st.store.archive_paths.retain(|p| p != dir);
                let _ = st.store.save();
                emit(proxy, json!({"type": "archive", "paths": st.store.archive_paths}));
            }
        }

        "set" | "toggle" => {
            let key = v.get("key").and_then(|x| x.as_str()).unwrap_or("");
            let mut want_simple: Option<bool> = None;
            let mut label = String::new();
            if let Ok(mut st) = state.lock() {
                let st = &mut *st;
                match key {
                    "tagOnHead" => {
                        st.store.tag_on_head = v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.tag_on_head);
                        label = format!("标签前置：{}", if st.store.tag_on_head { "开" } else { "关" });
                    }
                    "tagCache" => {
                        st.store.tag_cache = v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.tag_cache);
                        label = format!("暂存标签：{}", if st.store.tag_cache { "开" } else { "关" });
                    }
                    "openPreview" => {
                        st.store.open_preview = v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.open_preview);
                        label = format!("自动预览：{}", if st.store.open_preview { "开" } else { "关" });
                    }
                    "withPath" => {
                        st.store.with_path = !st.store.with_path;
                        label = format!("路径下搜索：{}", if st.store.with_path { "开" } else { "关" });
                    }
                    "oneLayer" => {
                        st.store.one_layer = !st.store.one_layer;
                        label = format!("只搜一层：{}", if st.store.one_layer { "开" } else { "关" });
                    }
                    "gridView" => {
                        st.store.grid_mode = v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.grid_mode);
                    }
                    "simple" => {
                        want_simple = Some(v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.simple_mode));
                    }
                    "simplePreview" => {
                        st.store.simple_preview = v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.simple_preview);
                        label = format!("简洁模式预览：{}", if st.store.simple_preview { "开" } else { "关" });
                    }
                    "simpleAutoplay" => {
                        st.store.simple_autoplay = v.get("value").and_then(|x| x.as_bool()).unwrap_or(!st.store.simple_autoplay);
                        label = format!("切换文件自动播放：{}", if st.store.simple_autoplay { "开" } else { "关" });
                    }
                    "fontScale" => {
                        let cur = if st.store.font_scale == 0 { 100 } else { st.store.font_scale.clamp(80, 150) };
                        let raw = v
                            .get("value")
                            .and_then(|x| x.as_f64())
                            .map(|n| n.round() as i64)
                            .unwrap_or(cur as i64);
                        // 以 5% 为步进对齐，避免拖出奇怪的比例
                        let snapped = ((raw as f64 / 5.0).round() * 5.0) as i64;
                        st.store.font_scale = snapped.clamp(80, 150) as u32;
                        label = format!("字体大小：{}%", st.store.font_scale);
                    }
                    _ => {}
                }
                let _ = st.store.save();
                emit(proxy, json!({"type": "settings", "settings": settings_json(&st.store)}));
            }
            if let Some(on) = want_simple {
                let _ = proxy.send_event(UserEvent::Simple(on));
            } else if !label.is_empty() {
                toast(proxy, &label, "ok");
            }
        }

        "simple" => {
            let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(true);
            let _ = proxy.send_event(UserEvent::Simple(on));
        }

        // 悬浮跟随模式开关
        "float" => {
            let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(true);
            let _ = proxy.send_event(UserEvent::Float(on));
        }

        // 前端量好第一个历史标签在窗口里的位置，后端据此把窗口摆到鼠标下方
        "float_anchor" => {
            let path = v
                .get("path")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let x = v.get("x").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let y = v.get("y").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let vw = v.get("vw").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let vh = v.get("vh").and_then(|x| x.as_f64()).unwrap_or(0.0);
            if !path.is_empty() {
                let _ = proxy.send_event(UserEvent::FloatAnchor { path, x, y, vw, vh });
            }
        }

        // mini 形态开关：记住状态，下次进简洁模式直接按上次的形态来
        "simple_mini" => {
            let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(true);
            if let Ok(mut st) = state.lock() {
                st.store.simple_mini = on;
                let _ = st.store.save();
            }
            let _ = proxy.send_event(UserEvent::Mini(on));
            emit(proxy, json!({"type": "simpleMini", "on": on}));
        }

        // 页面刚切到 mini：请后台立刻采一张背后画面（页面就绪前发的会漏，这里补一次）
        "frost" => {
            let _ = proxy.send_event(UserEvent::FrostRefresh);
        }

        // 前端量完内容高度报上来，窗口照着贴
        "simple_height" => {
            if let Some(h) = v.get("height").and_then(|x| x.as_f64()) {
                if h.is_finite() && (100.0..=1600.0).contains(&h) {
                    let _ = proxy.send_event(UserEvent::SimpleSize(h));
                }
            }
        }

        "watch" => {
            let on = v.get("on").and_then(|x| x.as_bool()).unwrap_or(false);
            if let Ok(mut st) = state.lock() {
                st.watching = on;
            }
            emit(proxy, status_json(state));
            toast(proxy, if on { "开始监听 资源管理器 / Arke 选中项" } else { "已停止监听" }, "ok");
        }

        "history" => {
            let head = v.get("head").and_then(|x| x.as_str()).unwrap_or("*");
            let st = state.lock().unwrap();
            let items: Vec<Value> = st
                .store
                .top_tags(head, 300)
                .into_iter()
                .map(|(t, n)| json!([t, n]))
                .collect();
            emit(proxy, json!({"type": "tags", "items": items, "head": head}));
        }

        "swap_history" => {
            if let Ok(mut st) = state.lock() {
                st.store.swap_history();
                let _ = st.store.save();
                let items: Vec<Value> = st
                    .store
                    .top_tags("*", 300)
                    .into_iter()
                    .map(|(t, n)| json!([t, n]))
                    .collect();
                emit(proxy, json!({"type": "tags", "items": items, "head": "*"}));
            }
            toast(proxy, "已切换历史标签组", "ok");
        }

        "window" => {
            let action = v.get("action").and_then(|x| x.as_str()).unwrap_or("");
            let _ = proxy.send_event(UserEvent::Window_(action.to_string()));
        }

        _ => {}
    }
}

/* ----------------------------- 导出台账 / 备份 ----------------------------- */

fn csv_cell(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 自动备份保留份数
const AUTO_BACKUP_KEEP: usize = 10;

fn backup_json(st: &store::Store) -> Value {
    json!({
        "dir": st.auto_backup_dir,
        "keep": AUTO_BACKUP_KEEP,
        "last": st.auto_backup_last,
    })
}

fn emit_backup(state: &Arc<Mutex<AppState>>, proxy: &EventLoopProxy<UserEvent>) {
    if let Ok(st) = state.lock() {
        emit(proxy, json!({"type": "backup", "backup": backup_json(&st.store)}));
    }
}

/// 本地日期 YYYYMMDD：自动备份「每天第一次启动」按本地日期判断，不用 UTC 免得时区错天
fn local_day_stamp() -> String {
    let st = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!("{:04}{:02}{:02}", st.wYear, st.wMonth, st.wDay)
}

/// 自动备份：往设置的目录写一份 `file-tags-auto-<时间戳>.json`（可直接用于「从备份恢复」），
/// 然后把该目录里旧的自动备份删掉，只保留最近 AUTO_BACKUP_KEEP 份。
/// `force = false` 时 10 分钟内刚备份过就跳过（退出时防抖）。返回写入的文件名。
fn write_auto_backup(
    state: &Arc<Mutex<AppState>>,
    force: bool,
) -> Result<Option<String>, String> {
    let dir = {
        let st = state.lock().map_err(|_| "状态被锁定".to_string())?;
        if st.store.auto_backup_dir.trim().is_empty() {
            return Ok(None);
        }
        if !force {
            let now = std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if st.store.auto_backup_ts > 0 && now.saturating_sub(st.store.auto_backup_ts) < 600 {
                return Ok(None);
            }
        }
        st.store.auto_backup_dir.clone()
    };
    let stamp = stamp_utc();
    let (payload, now_secs) = {
        let st = state.lock().map_err(|_| "状态被锁定".to_string())?;
        let payload = json!({
            "app": "FileTags",
            "version": env!("CARGO_PKG_VERSION"),
            "exportedAt": stamp,
            "settings": settings_json(&st.store),
            "fixedTags": st.store.fixed_tags,
            "archivePaths": st.store.archive_paths,
            "searchHistory": st.store.search_history,
            "historyA": st.store.history_a,
            "historyB": st.store.history_b,
            "files": [],
        });
        let now = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        (payload, now)
    };
    let root = Path::new(&dir);
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let mut name = format!("file-tags-auto-{stamp}.json");
    let mut n = 1;
    while root.join(&name).exists() {
        name = format!("file-tags-auto-{stamp}-{n}.json");
        n += 1;
    }
    let tmp = root.join(format!("{name}.tmp"));
    fs::write(&tmp, serde_json::to_string_pretty(&payload).unwrap_or_default().as_bytes())
        .map_err(|e| e.to_string())?;
    if let Err(e) = fs::rename(&tmp, root.join(&name)) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    // 只清理自己生成的 file-tags-auto-*.json，按文件名（时间戳）倒序保留最新若干份
    if let Ok(rd) = fs::read_dir(root) {
        let mut names: Vec<String> = rd
            .filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().to_str().map(|s| s.to_string()))
            .filter(|s| s.starts_with("file-tags-auto-") && s.ends_with(".json"))
            .collect();
        names.sort_by(|a, b| b.cmp(a));
        for old in names.into_iter().skip(AUTO_BACKUP_KEEP) {
            let _ = fs::remove_file(root.join(old));
        }
    }
    if let Ok(mut st) = state.lock() {
        st.store.auto_backup_last = stamp;
        st.store.auto_backup_ts = now_secs;
        let _ = st.store.save();
    }
    Ok(Some(name))
}

/// 文件名用的时间戳（UTC，避免依赖本地时区库）：YYYYMMDD-HHMMSSZ
fn stamp_utc() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// 导出：一份 JSON（设置 / 固定标签 / 收藏路径 / 搜索历史 / 两组历史标签 / 当前结果带标签文件），
/// 一份标签 CSV（按次数从多到少），一份文件-标签 CSV。返回 JSON 文件名。
fn write_backup(
    state: &Arc<Mutex<AppState>>,
    dir: &str,
    files: &[Value],
) -> std::io::Result<String> {
    let stamp = stamp_utc();
    let json_name = format!("file-tags-backup-{stamp}.json");
    let csv_name = format!("file-tags-tags-{stamp}.csv");
    let files_csv_name = format!("file-tags-files-{stamp}.csv");
    let root = Path::new(dir);
    fs::create_dir_all(root)?;

    let (payload, csv, fcsv) = {
        let st = state.lock().map_err(|_| std::io::Error::other("状态被锁定"))?;
        let payload = json!({
            "app": "FileTags",
            "version": env!("CARGO_PKG_VERSION"),
            "exportedAt": stamp,
            "settings": settings_json(&st.store),
            "fixedTags": st.store.fixed_tags,
            "archivePaths": st.store.archive_paths,
            "searchHistory": st.store.search_history,
            "historyA": st.store.history_a,
            "historyB": st.store.history_b,
            "files": files,
        });

        let mut counts: BTreeMap<String, u32> = st.store.history_a.clone();
        for (k, n) in &st.store.history_b {
            *counts.entry(k.clone()).or_insert(0) += *n;
        }
        let mut list: Vec<(String, u32)> = counts.into_iter().collect();
        list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let mut csv = String::from("\u{feff}标签,次数\r\n");
        for (tag, n) in &list {
            csv.push_str(&format!("{},{}\r\n", csv_cell(tag), n));
        }

        let mut fcsv = String::from("\u{feff}路径,文件名,标签\r\n");
        for f in files {
            let path = f.get("path").and_then(|x| x.as_str()).unwrap_or("");
            if path.is_empty() {
                continue;
            }
            let name = f.get("name").and_then(|x| x.as_str()).unwrap_or("");
            let tags = f
                .get("tags")
                .and_then(|x| x.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|t| t.as_str())
                        .collect::<Vec<_>>()
                        .join(";")
                })
                .unwrap_or_default();
            fcsv.push_str(&format!(
                "{},{},{}\r\n",
                csv_cell(path),
                csv_cell(name),
                csv_cell(&tags)
            ));
        }
        (payload, csv, fcsv)
    };

    fs::write(
        root.join(&json_name),
        serde_json::to_string_pretty(&payload).unwrap_or_default().as_bytes(),
    )?;
    fs::write(root.join(&csv_name), csv.as_bytes())?;
    fs::write(root.join(&files_csv_name), fcsv.as_bytes())?;
    Ok(json_name)
}

/// 当前筛选结果导出成一份 CSV：路径, 文件名, 标签, 大小, 修改时间（UTC）
fn write_filtered_csv(dir: &str, files: &[Value]) -> std::io::Result<String> {
    let stamp = stamp_utc();
    let name = format!("file-tags-filtered-{stamp}.csv");
    let root = Path::new(dir);
    fs::create_dir_all(root)?;
    let mut csv = String::from("\u{feff}路径,文件名,标签,大小,修改时间\r\n");
    for f in files {
        let path = f.get("path").and_then(|x| x.as_str()).unwrap_or("");
        if path.is_empty() {
            continue;
        }
        let fname = f
            .get("name")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| file_name_of(path));
        let tags = f
            .get("tags")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|t| t.as_str())
                    .collect::<Vec<_>>()
                    .join(";")
            })
            .unwrap_or_default();
        let size = f.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
        let modified = f.get("modified").and_then(|x| x.as_u64()).unwrap_or(0);
        csv.push_str(&format!(
            "{},{},{},{},{}\r\n",
            csv_cell(path),
            csv_cell(&fname),
            csv_cell(&tags),
            size,
            fmt_utc_time(modified)
        ));
    }
    fs::write(root.join(&name), csv.as_bytes())?;
    Ok(name)
}

fn fmt_utc_time(secs: u64) -> String {
    if secs == 0 {
        return "-".to_string();
    }
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// 从备份 JSON 恢复 store 里的配置与标签（不含 simple_mode / simple_mini，避免窗口形态突变）。
/// `merge = false`：覆盖恢复；`merge = true`：保留当前设置，固定标签 / 收藏路径 / 搜索历史取并集，
/// 两组历史标签的次数相加。
/// 恢复成功后推一条 `restored` 消息，前端据此刷新界面。
fn restore_backup(
    state: &Arc<Mutex<AppState>>,
    path: &str,
    proxy: Option<&EventLoopProxy<UserEvent>>,
    merge: bool,
) -> Result<String, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "不是有效的 JSON 文件".to_string())?;
    if v.get("app").and_then(|x| x.as_str()) != Some("FileTags") {
        return Err("这不是 FileTags 导出的备份文件".into());
    }
    let mut st = state.lock().map_err(|_| "状态被锁定".to_string())?;
    let s = &mut *st;
    if !merge {
        if let Some(set) = v.get("settings") {
            if let Some(b) = set.get("tagOnHead").and_then(|x| x.as_bool()) {
                s.store.tag_on_head = b;
            }
            if let Some(b) = set.get("tagCache").and_then(|x| x.as_bool()) {
                s.store.tag_cache = b;
            }
            if let Some(b) = set.get("openPreview").and_then(|x| x.as_bool()) {
                s.store.open_preview = b;
            }
            if let Some(b) = set.get("withPath").and_then(|x| x.as_bool()) {
                s.store.with_path = b;
            }
            if let Some(b) = set.get("oneLayer").and_then(|x| x.as_bool()) {
                s.store.one_layer = b;
            }
            if let Some(n) = set.get("fontScale").and_then(|x| x.as_f64()) {
                let snapped = ((n.round() as i64 as f64 / 5.0).round() * 5.0) as i64;
                s.store.font_scale = snapped.clamp(80, 150) as u32;
            }
        }
    }
    if let Some(arr) = v.get("fixedTags").and_then(|x| x.as_array()) {
        let tags: Vec<String> = arr
            .iter()
            .filter_map(|x| x.as_str())
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .take(12)
            .collect();
        if merge {
            for t in tags {
                if s.store.fixed_tags.len() >= 12 {
                    break;
                }
                if !s.store.fixed_tags.iter().any(|x| x == &t) {
                    s.store.fixed_tags.push(t);
                }
            }
        } else if !tags.is_empty() {
            s.store.fixed_tags = tags;
        }
    }
    if let Some(arr) = v.get("archivePaths").and_then(|x| x.as_array()) {
        let paths: Vec<String> = arr
            .iter()
            .filter_map(|x| x.as_str())
            .map(|x| x.to_string())
            .collect();
        if merge {
            for p in paths {
                if !s.store.archive_paths.iter().any(|x| x.eq_ignore_ascii_case(&p)) {
                    s.store.archive_paths.push(p);
                }
            }
        } else {
            s.store.archive_paths = paths;
        }
    }
    if let Some(arr) = v.get("searchHistory").and_then(|x| x.as_array()) {
        let incoming: Vec<String> = arr
            .iter()
            .filter_map(|x| x.as_str())
            .take(20)
            .map(|x| x.to_string())
            .collect();
        if merge {
            let existing = std::mem::take(&mut s.store.search_history);
            let mut out: Vec<String> = Vec::new();
            for q in incoming.into_iter().chain(existing.into_iter()) {
                if q.is_empty() || out.iter().any(|x| x.eq_ignore_ascii_case(&q)) {
                    continue;
                }
                out.push(q);
                if out.len() >= 20 {
                    break;
                }
            }
            s.store.search_history = out;
        } else {
            s.store.search_history = incoming;
        }
    }
    if let Some(ha) = v.get("historyA") {
        if let Ok(map) = serde_json::from_value::<BTreeMap<String, u32>>(ha.clone()) {
            if merge {
                for (k, n) in &map {
                    *s.store.history_a.entry(k.clone()).or_insert(0) += *n;
                }
            } else {
                s.store.history_a = map;
            }
        }
    }
    if let Some(hb) = v.get("historyB") {
        if let Ok(map) = serde_json::from_value::<BTreeMap<String, u32>>(hb.clone()) {
            if merge {
                for (k, n) in &map {
                    *s.store.history_b.entry(k.clone()).or_insert(0) += *n;
                }
            } else {
                s.store.history_b = map;
            }
        }
    }
    s.store.save().map_err(|e| e.to_string())?;
    let payload = json!({
        "type": "restored",
        "settings": settings_json(&s.store),
        "fixedTags": s.store.fixed_tags,
        "archivePaths": s.store.archive_paths,
        "searchHistory": s.store.search_history,
        "history": history_json(&s.store),
    });
    let tag_len = s.store.history_a.len();
    let fixed_len = s.store.fixed_tags.len();
    drop(st);
    if let Some(p) = proxy {
        emit(p, payload);
    }
    if merge {
        Ok(format!(
            "已合并备份：历史标签共 {} 个、固定标签共 {} 个",
            tag_len, fixed_len
        ))
    } else {
        Ok(format!(
            "已从备份恢复：{} 个历史标签、{} 个固定标签",
            tag_len, fixed_len
        ))
    }
}

fn str_list(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/* ----------------------------- 文件相关 ----------------------------- */

pub(crate) fn file_name_of(path: &str) -> String {
    tagcore::file_name(path)
}

/* ------------------------- 视频：ffmpeg 兜底链路 ------------------------- */

/// 推一条视频状态事件给前端
fn emit_video(
    proxy: &EventLoopProxy<UserEvent>,
    path: &str,
    state: &str,
    pct: u8,
    text: &str,
    url: Option<String>,
) {
    emit_video_at(proxy, path, state, pct, text, url, 0.0, 0.0)
}

/// `dur` 是源片总时长，`seek` 是这一条流的起点秒数（前端据此推算当前播放位置）
fn emit_video_at(
    proxy: &EventLoopProxy<UserEvent>,
    path: &str,
    state: &str,
    pct: u8,
    text: &str,
    url: Option<String>,
    dur: f64,
    seek: f64,
) {
    let mut payload = json!({
        "type": "videoState",
        "path": path,
        "state": state,
        "pct": pct,
        "text": text,
        "dur": dur,
        "seek": seek,
    });
    if let Some(u) = url {
        payload["url"] = json!(u);
    }
    let _ = proxy.send_event(UserEvent::Eval(format!(
        "window.__ft_receive({});",
        serde_json::to_string(&payload).unwrap_or_else(|_| "null".into())
    )));
}

/// 生成可播版本（换容器或转码），全程推 videoState 事件给前端。
/// `seek` > 0 表示"从这里开始看"：直接以该点起转，几秒内出画面，不等整片转完。
fn prepare_video(path: String, seek: f64, proxy: EventLoopProxy<UserEvent>) {
    let seek = if seek.is_finite() && seek > 0.0 { seek } else { 0.0 };
    std::thread::spawn(move || {
        let Some(ff) = video::locate() else {
            emit_video(&proxy, &path, "nofmpeg", 0, "没找到 ffmpeg.exe", None);
            return;
        };

        // 完整成品已经在缓存里：直接给地址，前端可以随意 seek
        if let Some(out) = video::cached(&path) {
            let url = media::url_for(&out.to_string_lossy());
            emit_video(&proxy, &path, "ready", 100, "已就绪", Some(url));
            return;
        }

        let Some(info) = video::probe(&ff, &path) else {
            emit_video(&proxy, &path, "fail", 0, "读不出这个文件的视频信息", None);
            return;
        };
        let dur = info.duration;

        match video::plan(&info) {
            // 只换容器：本身就是秒级，等成品再播更稳（还能直接拖进度条）
            video::Plan::Remux(_) => {
                emit_video_at(&proxy, &path, "working", 0, "重新封装", None, dur, 0.0);
                let _guard = video::lock();
                let mut last_pct: i32 = -10;
                let p2 = proxy.clone();
                let path2 = path.clone();
                let mut cb = move |pct: u8| {
                    if (pct as i32) - last_pct >= 3 || pct == 100 {
                        last_pct = pct as i32;
                        emit_video_at(&p2, &path2, "working", pct, "重新封装", None, dur, 0.0);
                    }
                };
                match video::prepare(&ff, &path, &mut cb) {
                    Ok(out) => {
                        let url = media::url_for(&out.to_string_lossy());
                        emit_video_at(&proxy, &path, "ready", 100, "已就绪", Some(url), dur, 0.0);
                    }
                    Err(e) => emit_video(&proxy, &path, "fail", 0, &e, None),
                }
            }

            // 要重编码：边转边播。从 0 起转的那条跑完就是完整成品；
            // 从中间起转的只是给这次观看用，转完不留成品标记。
            video::Plan::Transcode => {
                let full = seek <= 0.05;
                let out = if full {
                    video::live_path(&path)
                } else {
                    video::view_path(&path, seek)
                };
                let mut child = match video::spawn_live(&ff, &path, &out, &info, seek) {
                    Ok(c) => c,
                    Err(e) => {
                        emit_video(&proxy, &path, "fail", 0, &e, None);
                        return;
                    }
                };
                let live_url = media::url_live(&out.to_string_lossy());
                let pid = child.id();
                video::claim_live(pid);
                emit_video_at(&proxy, &path, "live", 0, "转码中", Some(live_url), dur, seek);

                if let Some(stdout) = child.stdout.take() {
                    use std::io::BufRead;
                    let reader = std::io::BufReader::new(stdout);
                    let mut last_pct: i32 = -10;
                    for line in reader.lines().map_while(Result::ok) {
                        let line = line.trim();
                        let Some(v) = line.strip_prefix("out_time_ms=") else {
                            continue;
                        };
                        if dur <= 0.0 {
                            continue;
                        }
                        if let Ok(us) = v.trim().parse::<f64>() {
                            let at = seek + us / 1_000_000.0;
                            let pct = (at / dur * 100.0).clamp(0.0, 99.0) as i32;
                            if pct - last_pct >= 3 {
                                last_pct = pct;
                                emit_video_at(
                                    &proxy,
                                    &path,
                                    "working",
                                    pct as u8,
                                    "转码中",
                                    None,
                                    dur,
                                    seek,
                                );
                            }
                        }
                    }
                }
                let ok = child.wait().map(|s| s.success()).unwrap_or(false);
                let still_current = video::is_current_live(pid);
                video::release_live(pid);
                if !still_current {
                    // 被后一次播放/跳转顶掉了：丢掉半成品，静默退出
                    let _ = std::fs::write(video::done_path(&out), b"1");
                    let _ = std::fs::remove_file(&out);
                    let _ = std::fs::remove_file(video::done_path(&out));
                    return;
                }
                let out_ok = ok
                    && std::fs::metadata(&out).map(|m| m.len() > 1024).unwrap_or(false);
                // 成败都写结束标记，让还挂着的 /live 连接能正常收尾
                let _ = std::fs::write(video::done_path(&out), b"1");
                if !full {
                    // 中途起转的片段：播完就算了，不当作成品，也不打扰前端
                    if !out_ok {
                        emit_video_at(&proxy, &path, "fail", 0, "这一段转不出来", None, dur, seek);
                    }
                    return;
                }
                if out_ok {
                    let url = media::url_for(&out.to_string_lossy());
                    emit_video_at(&proxy, &path, "done", 100, "转码完成", Some(url), dur, 0.0);
                } else {
                    emit_video(
                        &proxy,
                        &path,
                        "fail",
                        0,
                        "转码失败：这个文件 ffmpeg 也解不开",
                        None,
                    );
                }
            }
        }
    });
}

/// 抽首帧当封面（也写进 cache，退出时一并清掉）
fn thumb_video(path: String, proxy: EventLoopProxy<UserEvent>) {
    std::thread::spawn(move || {
        let Some(ff) = video::locate() else {
            return;
        };
        let dur = video::probe(&ff, &path).map(|i| i.duration).unwrap_or(0.0);
        let Some(img) = video::thumb(&ff, &path, dur) else {
            return;
        };
        let url = media::url_for(&img.to_string_lossy());
        let payload = json!({
            "type": "videoThumb",
            "path": path,
            "url": url,
        });
        let _ = proxy.send_event(UserEvent::Eval(format!(
            "window.__ft_receive({});",
            serde_json::to_string(&payload).unwrap_or_else(|_| "null".into())
        )));
    });
}

pub(crate) fn file_json(path: &str) -> Value {
    if path.is_empty() || !Path::new(path).exists() {
        return Value::Null;
    }
    let p = Path::new(path);
    let meta = fs::metadata(p).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let modified = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let name = file_name_of(path);
    json!({
        "path": path,
        "name": name,
        "tags": tagcore::get_tags(&name),
        "size": size,
        "modified": modified,
        "preview": preview_json(path, size),
    })
}

const TEXT_PREVIEW_BYTES: usize = 512 * 1024;

fn preview_json(path: &str, _size: u64) -> Value {
    let ext = Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let kind = if video::is_video_ext(&ext) {
        "video"
    } else {
        match ext.as_str() {
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" | "avif" | "ico" => "image",
            "txt" | "log" | "md" | "json" | "xml" | "csv" | "ini" | "bat" | "cmd" | "rs" | "js"
            | "css" | "html" | "py" | "java" | "toml" | "yml" | "yaml" => "text",
            _ => "none",
        }
    };
    if kind == "none" {
        json!({"kind": "none", "url": Value::Null, "ext": ext})
    } else if kind == "text" {
        // 文本只让预览服务发前 512KB，再由前端按行数/字符数截断并提示「已截断」
        let url = format!("{}&max={}", media::url_for(path), TEXT_PREVIEW_BYTES);
        json!({"kind": kind, "url": url, "ext": ext})
    } else {
        json!({"kind": kind, "url": media::url_for(path), "ext": ext})
    }
}

fn quick_item(path: &str) -> Value {
    let p = Path::new(path);
    let meta = fs::metadata(p).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let modified = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let name = file_name_of(path);
    json!({
        "path": path,
        "name": name,
        "tags": tagcore::get_tags(&name),
        "size": size,
        "modified": modified,
    })
}


/// 每次搜索递增；旧搜索的回调发现代号变了就自行停车，避免把旧结果灌到新列表里。
static SEARCH_GEN: AtomicU64 = AtomicU64::new(0);
/// 打标签 / 重命名会改写文件名，文件管理器紧接着上报的选中项可能还停在旧状态或跳走；
/// 给 watcher 一小段静音期，避免刚打完标签小窗内容被切到别的文件。
static WATCH_MUTE_UNTIL: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mute_watcher() {
    WATCH_MUTE_UNTIL.store(now_ms() + 800, Ordering::Relaxed);
}
/// 检查代号 + 发消息要原子：否则旧线程刚检查完代号，新线程先发了一批，旧消息会插进去
static SEARCH_EMIT_LOCK: Mutex<()> = Mutex::new(());

fn search_emit(proxy: &EventLoopProxy<UserEvent>, gen: u64, value: Value) {
    let guard = SEARCH_EMIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if SEARCH_GEN.load(Ordering::SeqCst) != gen {
        return;
    }
    emit(proxy, value);
    drop(guard);
}

fn do_search(
    q: String,
    with_path: bool,
    one_layer: bool,
    scope: String,
    state: Arc<Mutex<AppState>>,
    proxy: EventLoopProxy<UserEvent>,
) {
    let gen = SEARCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let es = state.lock().ok().and_then(|s| s.es.clone());
        let es = match es {
            Some(e) => e,
            None => {
                search_emit(
                    &proxy,
                    gen,
                    json!({
                        "type": "search",
                        "seq": gen,
                        "items": [],
                        "total": 0,
                        "error": "没找到 es.exe，请把它放到程序目录或加入 PATH"
                    }),
                );
                return;
            }
        };
        let opts = everything::SearchOpts {
            query: q,
            with_path,
            one_layer,
            parent: if scope.trim().is_empty() {
                None
            } else {
                Some(scope.trim().to_string())
            },
            // 上限只是兜底，避免极端查询把内存吃光；分批发，用户不用等满
            limit: 20000,
        };

        let mut first = true;
        let res = everything::search_stream(&es, &opts, 20000, |batch| {
            // 已经有更新的搜索了：别再把旧结果推下去
            if SEARCH_GEN.load(Ordering::SeqCst) != gen {
                return false;
            }
            let items: Vec<Value> = batch.iter().map(|p| quick_item(p)).collect();
            search_emit(
                &proxy,
                gen,
                json!({"type": "search_chunk", "seq": gen, "first": first, "items": items}),
            );
            first = false;
            SEARCH_GEN.load(Ordering::SeqCst) == gen
        });

        if SEARCH_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        match res {
            Ok(n) => search_emit(
                &proxy,
                gen,
                json!({"type": "search_done", "seq": gen, "total": n, "truncated": n >= 20000}),
            ),
            Err(e) => search_emit(
                &proxy,
                gen,
                json!({"type": "search", "seq": gen, "items": [], "total": 0, "error": e}),
            ),
        }
    });
}

fn shell_open(path: &str) {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        ShellExecuteW(None, w!("open"), PCWSTR(wide.as_ptr()), None, None, SW_SHOWNORMAL);
    }
}

/* ----------------------------- 后台任务 ----------------------------- */

fn spawn_watcher(state: Arc<Mutex<AppState>>, proxy: EventLoopProxy<UserEvent>) {
    // 选中项变化走事件：资源管理器里点一下，这边立刻被叫醒；
    // 事件不来时还有 2s 兜底，保证不会一直不刷新。
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    shellwatch::start(tx);

    std::thread::spawn(move || {
        explorer::init_com();
        let mut last_ex: String = String::new();
        let mut last_third: String = String::new();
        let mut current: String = String::new();
        let mut last_group: &'static str = "";
        let mut last_akey: String = String::new();
        let mut last_apath: String = String::new();

        // 启动就在悬浮跟随模式时，先把当前已选中的文件当基线：主界面保持隐藏，
        // 等用户真的点了新文件再弹窗（否则一启动就会弹在旧选中项上）。
        if state.lock().map(|s| s.store.float_mode).unwrap_or(false) {
            let group = explorer::foreground_group();
            let ex = explorer::selected_path().unwrap_or_default();
            let third = arke::pick()
                .and_then(|p| p.paths.first().cloned())
                .unwrap_or_default();
            last_group = group;
            last_ex = ex.clone();
            last_third = third.clone();
            current = if group == "arke" && !third.is_empty() {
                third
            } else if !ex.is_empty() {
                ex
            } else {
                String::new()
            };
        }

        loop {
            // 有事件就马上醒来，没有就等满兜底间隔
            let _ = rx.recv_timeout(Duration::from_millis(2000));
            // 把排队的事件 token 一次性抽干，避免连击时反复探测
            while rx.try_recv().is_ok() {}
            let watching = state.lock().map(|s| s.watching).unwrap_or(false);
            if !watching {
                last_ex.clear();
                last_third.clear();
                current.clear();
                last_group = "";
                continue;
            }

            let group = explorer::foreground_group();
            let group_changed = group != last_group;
            last_group = group;

            let ex = explorer::selected_path().unwrap_or_default();
            let third = {
                match arke::pick() {
                    Some(p) => {
                        // 选中项没变就别反复重算
                        let key = p.paths.join("\u{1}");
                        if key == last_akey {
                            last_apath.clone()
                        } else {
                            let v = p.paths.first().cloned().unwrap_or_default();
                            last_akey = key;
                            last_apath = v.clone();
                            v
                        }
                    }
                    None => {
                        last_akey.clear();
                        last_apath.clear();
                        String::new()
                    }
                }
            };

            let ex_changed = !ex.is_empty() && ex != last_ex;
            let third_changed = !third.is_empty() && third != last_third;
            last_ex = ex.clone();
            last_third = third.clone();

            // 只跟随当前前台的资源管理器 / Arke 的选中项：
            // 用户点开小窗打标签时前台变成自己，此时后台文件管理器里残余的选中项变化不能把文件切走。
            let pick: Option<(String, &'static str)> = if group == "arke" && !third.is_empty() {
                if group_changed || third_changed {
                    Some((third.clone(), "Arke"))
                } else {
                    None
                }
            } else if group == "explorer" && !ex.is_empty() {
                if group_changed || ex_changed {
                    Some((ex.clone(), "资源管理器"))
                } else {
                    None
                }
            } else {
                None
            };

            if let Some((p, source)) = pick {
                if now_ms() < WATCH_MUTE_UNTIL.load(Ordering::Relaxed) {
                    // 静音期只更新内部基线，不把小窗切走
                    current = p;
                } else if p != current {
                    current = p.clone();
                    let _ = proxy.send_event(UserEvent::Detected(p, source.to_string()));
                }
            }
        }
    });
}

fn probe_everything(state: Arc<Mutex<AppState>>, proxy: EventLoopProxy<UserEvent>) {
    std::thread::spawn(move || {
        let es = state.lock().ok().and_then(|s| s.es.clone());
        let ready = es.map(|e| everything::probe(&e)).unwrap_or(false);
        if let Ok(mut st) = state.lock() {
            st.es_ready = ready;
        }
        emit(&proxy, status_json(&state));
    });
}

#[allow(dead_code)]
fn unused(_: &BTreeMap<String, u32>, _: &AtomicBool) {
    let _ = Ordering::Relaxed;
}