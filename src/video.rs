//! ffmpeg 兜底：WebView（Chromium）播不了的容器/编码，先用 ffmpeg 重新封装
//! （`-c copy`，秒级无损），确实不兼容编码的才转 H.264+AAC。
//!
//! 产物一律写进 **exe 同级的 cache 目录**，退出程序时整体清空；启动时也先清一次，
//! 免得上次崩溃留下的碎片越堆越大。

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// 找 ffmpeg：exe 同级 → 用户指定的依赖目录 → PATH
pub fn locate() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join("ffmpeg.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(dir) = std::env::var("FT_FFMPEG_DIR") {
        let p = Path::new(&dir).join("ffmpeg.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    let fixed = Path::new(r"D:\000\dev\envi\ffmpeg\ffmpeg.exe");
    if fixed.is_file() {
        return Some(fixed.to_path_buf());
    }
    let path = std::env::var("PATH").unwrap_or_default();
    for dir in path.split(';').filter(|d| !d.trim().is_empty()) {
        let p = Path::new(dir).join("ffmpeg.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// 缓存目录：优先 exe 同级的 cache\（便携）；不可写时退回 %TEMP%。
pub fn cache_dir() -> PathBuf {
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
    {
        let cache = dir.join("cache");
        if std::fs::create_dir_all(&cache).is_ok() {
            let probe = cache.join(".write-test");
            if std::fs::write(&probe, b"ok").is_ok() {
                let _ = std::fs::remove_file(&probe);
                return cache;
            }
        }
    }
    let mut t = std::env::temp_dir();
    t.push("file-tags-cache");
    let _ = std::fs::create_dir_all(&t);
    t
}

/// 当前正在跑的边转边播任务（pid），用来"顶掉"上一个
static LIVE_PID: Mutex<Option<u32>> = Mutex::new(None);

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("taskkill");
        c.args(["/PID", &pid.to_string(), "/F"]);
        c.creation_flags(0x0800_0000);
        c.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _ = c.status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

/// 登记新的转码任务：上一个直接杀掉——用户已经切走看别的了，没必要继续烧 CPU
pub fn claim_live(pid: u32) {
    let old = {
        let mut g = LIVE_PID.lock().unwrap_or_else(|e| e.into_inner());
        let old = *g;
        *g = Some(pid);
        old
    };
    if let Some(o) = old {
        if o != pid {
            kill_pid(o);
        }
    }
}

pub fn is_current_live(pid: u32) -> bool {
    LIVE_PID.lock().map(|g| *g == Some(pid)).unwrap_or(false)
}

pub fn release_live(pid: u32) {
    if let Ok(mut g) = LIVE_PID.lock() {
        if *g == Some(pid) {
            *g = None;
        }
    }
}

/// 清空缓存（启动时和退出时各调一次）。返回删掉的文件数。
pub fn clear() -> usize {
    // 先把还在写的 ffmpeg 停掉，否则文件被占用删不掉
    let running = LIVE_PID.lock().ok().and_then(|mut g| g.take());
    if let Some(pid) = running {
        kill_pid(pid);
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    let dir = cache_dir();
    let mut n = 0;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            if path.is_file() && std::fs::remove_file(&path).is_ok() {
                n += 1;
            }
        }
    }
    n
}

#[derive(Clone)]
pub struct Info {
    pub vcodec: String,
    pub acodec: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
}

/// 探测结果按「路径 + 大小 + 修改时间」缓存：之前每次选中视频 / seek 都要起一次 64MB 的 ffmpeg。
type ProbeKey = (u64, u64);
static PROBE_CACHE: Mutex<Option<std::collections::HashMap<String, (ProbeKey, Option<Info>)>>> =
    Mutex::new(None);

fn file_stamp(file: &str) -> Option<ProbeKey> {
    let meta = std::fs::metadata(file).ok()?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some((meta.len(), mtime))
}

/// ffmpeg -i 探测：信息全在 stderr，而且退出码永远非零，所以只看输出不看状态。
pub fn probe(ff: &Path, file: &str) -> Option<Info> {
    let key = file.to_lowercase();
    let stamp = file_stamp(file);
    if let Some(stamp) = stamp {
        if let Ok(g) = PROBE_CACHE.lock() {
            if let Some((st, info)) = g.as_ref().and_then(|m| m.get(&key)) {
                if *st == stamp {
                    return info.clone();
                }
            }
        }
    }
    let mut cmd = Command::new(ff);
    cmd.arg("-hide_banner")
        .arg("-i")
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    let out = cmd.output().ok()?;
    let text = String::from_utf8_lossy(&out.stderr).to_string();

    let mut info = Info {
        vcodec: String::new(),
        acodec: String::new(),
        duration: 0.0,
        width: 0,
        height: 0,
    };
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with("Duration:") && info.duration == 0.0 {
            info.duration = parse_time(
                line.split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .trim_end_matches(','),
            );
        } else if line.starts_with("Stream #") && line.contains("Video:") {
            if info.vcodec.is_empty() {
                info.vcodec = after_colon(line, "Video:");
                if let Some((w, h)) = parse_size(line) {
                    info.width = w;
                    info.height = h;
                }
            }
        } else if line.starts_with("Stream #") && line.contains("Audio:") && info.acodec.is_empty() {
            info.acodec = after_colon(line, "Audio:");
        }
    }
    let result = if info.vcodec.is_empty() {
        None
    } else {
        Some(info)
    };
    if let Some(stamp) = stamp {
        if let Ok(mut g) = PROBE_CACHE.lock() {
            let map = g.get_or_insert_with(std::collections::HashMap::new);
            // 正常使用不会堆太多，切换到大目录时顺手收着点
            if map.len() > 512 {
                map.clear();
            }
            map.insert(key, (stamp, result.clone()));
        }
    }
    result
}

fn after_colon(line: &str, tag: &str) -> String {
    line.split_once(tag)
        .map(|x| x.1)
        .unwrap_or("")
        .trim()
        .split(|c: char| c.is_whitespace() || c == ',' || c == '(')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn parse_time(s: &str) -> f64 {
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() == 3 {
        let h: f64 = parts[0].parse().unwrap_or(0.0);
        let m: f64 = parts[1].parse().unwrap_or(0.0);
        let sec: f64 = parts[2].parse().unwrap_or(0.0);
        h * 3600.0 + m * 60.0 + sec
    } else {
        0.0
    }
}

fn parse_size(line: &str) -> Option<(u32, u32)> {
    // 形如 "1920x1080," 或 "1920x1080 [SAR 1:1 DAR 16:9],"
    for tok in line.split(|c: char| c == ' ' || c == ',') {
        if let Some((w, h)) = tok.split_once('x') {
            if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
                if w >= 16 && h >= 16 {
                    return Some((w, h));
                }
            }
        }
    }
    None
}

pub enum Plan {
    /// 视频流是 Chromium 认的编码：只换容器，`-c copy`，秒级
    Remux(&'static str),
    /// 编码本身不认：只能重编码
    Transcode,
}

pub fn plan(info: &Info) -> Plan {
    match info.vcodec.as_str() {
        // h264 直接塞进 mp4
        "h264" => Plan::Remux("mp4"),
        // vp8/vp9 塞 webm（Chromium 对 mkv 里的 vp9 也常能播，走不到这里）
        "vp8" | "vp9" => Plan::Remux("webm"),
        // av1 塞 mp4
        "av1" => Plan::Remux("mp4"),
        _ => Plan::Transcode,
    }
}

/// 缓存文件名：路径 + 大小 + 修改时间 决定，同一个文件重复打开直接命中。
pub fn cache_path(file: &str, ext: &str) -> PathBuf {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let meta = std::fs::metadata(file).ok();
    let mut h = DefaultHasher::new();
    file.to_lowercase().hash(&mut h);
    if let Some(m) = &meta {
        m.len().hash(&mut h);
        if let Ok(t) = m.modified() {
            if let Ok(d) = t.duration_since(UNIX_EPOCH) {
                d.as_secs().hash(&mut h);
            }
        }
    }
    let name = format!("{:016x}.{}", h.finish(), ext);
    cache_dir().join(name)
}

/// 抽一帧当封面（不支持的格式连首帧都渲染不出来时用）。
pub fn thumb(ff: &Path, file: &str, duration: f64) -> Option<PathBuf> {
    let out = cache_path(file, "jpg").with_extension("thumb.jpg");
    if out.is_file() && std::fs::metadata(&out).map(|m| m.len() > 0).unwrap_or(false) {
        return Some(out);
    }
    // 时长很短或未知时从头抽，否则避开纯黑的第一帧
    let seek = if duration > 3.0 { 1.0 } else { 0.0 };
    let mut cmd = Command::new(ff);
    cmd.arg("-y")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-ss")
        .arg(format!("{seek:.2}"))
        .arg("-i")
        .arg(file)
        .arg("-frames:v")
        .arg("1")
        .arg("-vf")
        .arg("scale='min(720,iw)':-2")
        .arg("-q:v")
        .arg("4")
        .arg(&out)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_console(&mut cmd);
    let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
    if ok && out.is_file() {
        Some(out)
    } else {
        None
    }
}

/// 生成可播版本。`on_progress` 收到 0..100（转码时才有意义）。
pub fn prepare<F: FnMut(u8)>(ff: &Path, file: &str, on_progress: &mut F) -> Result<PathBuf, String> {
    let info = probe(ff, file).ok_or_else(|| "读不出这个文件的视频信息".to_string())?;
    let (plan, ext, label) = match self::plan(&info) {
        Plan::Remux(e) => (false, e, "重新封装"),
        Plan::Transcode => (true, "mp4", "转码"),
    };
    let out = cache_path(file, ext);
    if out.is_file() && std::fs::metadata(&out).map(|m| m.len() > 1024).unwrap_or(false) {
        on_progress(100);
        return Ok(out);
    }

    // 临时文件必须保留 mp4/webm 结尾：ffmpeg 靠扩展名推断输出容器
    let stem = out
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "tmp".into());
    let part = out.with_file_name(format!("{stem}.part.{ext}"));
    let _ = std::fs::remove_file(&part);

    let mut cmd = Command::new(ff);
    cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
    cmd.arg("-nostats").arg("-progress").arg("pipe:1");
    cmd.arg("-i").arg(file);

    if plan {
        // 重编码：预览够用就行，高度压到 720，转得快
        cmd.arg("-c:v").arg("libx264");
        cmd.arg("-preset").arg("veryfast");
        cmd.arg("-crf").arg("24");
        cmd.arg("-pix_fmt").arg("yuv420p");
        if info.height > 720 {
            cmd.arg("-vf").arg("scale=-2:720");
        }
        cmd.arg("-c:a").arg("aac").arg("-b:a").arg("160k");
        cmd.arg("-movflags").arg("+faststart");
    } else {
        cmd.arg("-c:v").arg("copy");
        if ext == "webm" {
            cmd.arg("-c:a").arg("libopus").arg("-b:a").arg("128k");
        } else if info.acodec == "aac" || info.acodec.is_empty() {
            cmd.arg("-c:a").arg("copy");
        } else {
            cmd.arg("-c:a").arg("aac").arg("-b:a").arg("160k");
        }
        cmd.arg("-movflags").arg("+faststart");
    }
    cmd.arg(&part);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| format!("启动 ffmpeg 失败：{e}"))?;
    // stderr 单独收着，出错时把最后几行拼进提示里，免得只看到"失败"俩字
    let err_buf = std::sync::Arc::new(Mutex::new(String::new()));
    let err_pipe = child.stderr.take();
    let err_clone = err_buf.clone();
    let err_thread = err_pipe.map(|pipe| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let mut reader = BufReader::new(pipe);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                buf.push_str(line.trim());
                buf.push('\n');
                line.clear();
                if buf.len() > 1200 {
                    buf.drain(..600);
                }
            }
            if let Ok(mut g) = err_clone.lock() {
                *g = buf;
            }
        })
    });
    let dur = if info.duration > 0.0 { info.duration } else { 0.0 };
    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            let line = line.trim();
            if let Some(v) = line.strip_prefix("out_time_ms=") {
                if dur > 0.0 {
                    if let Ok(us) = v.trim().parse::<f64>() {
                        let pct = ((us / 1_000_000.0) / dur * 100.0).clamp(0.0, 99.0);
                        on_progress(pct as u8);
                    }
                }
            } else if line == "progress=end" {
                on_progress(99);
            }
        }
    }
    let status = child.wait().map_err(|e| format!("ffmpeg 运行出错：{e}"))?;
    if let Some(t) = err_thread {
        let _ = t.join();
    }
    if !status.success() || !part.is_file() {
        let _ = std::fs::remove_file(&part);
        let detail = err_buf
            .lock()
            .map(|g| g.trim().lines().last().unwrap_or("").to_string())
            .unwrap_or_default();
        return Err(if detail.is_empty() {
            format!("{label}失败")
        } else {
            format!("{label}失败：{detail}")
        });
    }
    std::fs::rename(&part, &out).map_err(|e| format!("写缓存失败：{e}"))?;
    on_progress(100);
    Ok(out)
}

/// 已经做好的缓存产物（完整文件优先，其次已收尾的直播产物）
pub fn cached(file: &str) -> Option<PathBuf> {
    let big = |p: &PathBuf| std::fs::metadata(p).map(|m| m.len() > 1024).unwrap_or(false);
    for ext in ["mp4", "webm"] {
        let p = cache_path(file, ext);
        if p.is_file() && big(&p) {
            return Some(p);
        }
    }
    let lv = live_path(file);
    if done_path(&lv).exists() && lv.is_file() && big(&lv) {
        return Some(lv);
    }
    None
}

/// 串行锁：同一时刻只跑一个 ffmpeg
pub fn lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/* ------------------------- 边转边播（fMP4 流） ------------------------- */

/// 从头转的完整产物：`<hash>.live.mp4`
pub fn live_path(file: &str) -> PathBuf {
    cache_path(file, "live.mp4")
}

/// 从第 ss 秒起转的"观看片段"：`<hash>.v<ss>.mp4`（拖进度条时用）
pub fn view_path(file: &str, ss: f64) -> PathBuf {
    cache_path(file, &format!("v{}.mp4", ss.round() as i64))
}

/// 转完写的结束标记：`<...>.live.mp4.done`
pub fn done_path(out: &Path) -> PathBuf {
    let mut s = out.as_os_str().to_os_string();
    s.push(".done");
    PathBuf::from(s)
}

/// 选一个能用的 H.264 编码器：优先显卡硬编（nvenc / qsv），不可用再回退 libx264。
/// 只探测一次，结果进程内缓存。
pub fn h264_encoder(ff: &Path) -> &'static str {
    use std::sync::OnceLock;
    static ENC: OnceLock<&'static str> = OnceLock::new();
    *ENC.get_or_init(|| {
        for enc in ["h264_nvenc", "h264_qsv"] {
            let mut cmd = Command::new(ff);
            cmd.arg("-hide_banner").arg("-loglevel").arg("error");
            cmd.arg("-f").arg("lavfi").arg("-i").arg("color=c=black:s=256x144:d=0.2:r=30");
            add_encoder_args(&mut cmd, enc);
            cmd.arg("-f").arg("null").arg("-");
            cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            hide_console(&mut cmd);
            if cmd.status().map(|s| s.success()).unwrap_or(false) {
                return enc;
            }
        }
        "libx264"
    })
}

/// 按编码器补上对应的质量/延迟参数（硬编不一定支持 libx264 的 crf/sc_threshold）
fn add_encoder_args(cmd: &mut Command, enc: &str) {
    cmd.arg("-c:v").arg(enc);
    match enc {
        "h264_nvenc" => {
            cmd.args(["-preset", "p1", "-tune", "ll", "-rc", "vbr", "-cq", "24", "-b:v", "0"]);
            cmd.args(["-g", "30"]);
        }
        "h264_qsv" => {
            cmd.args(["-preset", "veryfast", "-global_quality", "24"]);
            cmd.args(["-g", "30"]);
        }
        _ => {
            cmd.args(["-preset", "veryfast", "-crf", "24"]);
            // 关键帧调密，分片才不会几秒才出一个（否则首屏要等十几秒）
            cmd.args(["-g", "30", "-keyint_min", "30", "-sc_threshold", "0"]);
        }
    }
}

/// 起一个"边转边写"的 ffmpeg：输出 fMP4（空 moov + 关键帧分片），
/// 转出第一片就能播。返回的 child 由调用方负责等待，stdout 里是进度。
/// `ss` > 0 时从该秒数起转（输入侧 seek，快但落在关键帧上）。
pub fn spawn_live(
    ff: &Path,
    file: &str,
    out: &Path,
    info: &Info,
    ss: f64,
) -> Result<std::process::Child, String> {
    let _ = std::fs::remove_file(out);
    let _ = std::fs::remove_file(done_path(out));

    let mut cmd = Command::new(ff);
    cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
    cmd.arg("-nostats").arg("-progress").arg("pipe:1");
    if ss > 0.05 {
        // 放在 -i 前面是"输入 seek"：直接跳到最近的索引点，不用从 0 解到那儿
        cmd.arg("-ss").arg(format!("{ss:.3}"));
    }
    cmd.arg("-i").arg(file);
    let enc = h264_encoder(ff);
    add_encoder_args(&mut cmd, enc);
    cmd.arg("-pix_fmt").arg("yuv420p");
    // 预览窗只有一百多像素高：硬编可以 720 实时转；软编（libx264）降到 480 省 CPU，
    // 否则没有显卡硬编的机器更容易转得比播得慢。
    let max_h = if enc == "libx264" { 480 } else { 720 };
    if info.height > max_h {
        cmd.arg("-vf").arg(format!("scale=-2:{max_h}"));
    }
    cmd.arg("-c:a").arg("aac").arg("-b:a").arg("160k");
    // seek 出来的时间戳会是负数，归零后浏览器看到的时间轴才从 0 开始
    cmd.arg("-avoid_negative_ts").arg("make_zero");
    cmd.arg("-movflags")
        .arg("+frag_keyframe+empty_moov+default_base_moof");
    cmd.arg("-f").arg("mp4");
    cmd.arg(out);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_console(&mut cmd);
    cmd.spawn().map_err(|e| format!("启动 ffmpeg 失败：{e}"))
}

/// 这个扩展名是不是视频（预览区按视频处理）
pub fn is_video_ext(ext: &str) -> bool {
    matches!(
        ext,
        "mp4"
            | "m4v"
            | "webm"
            | "mkv"
            | "mov"
            | "avi"
            | "wmv"
            | "flv"
            | "mpg"
            | "mpeg"
            | "m2ts"
            | "mts"
            | "ts"
            | "rmvb"
            | "rm"
            | "3gp"
            | "ogv"
            | "vob"
            | "divx"
            | "f4v"
            | "asf"
    )
}