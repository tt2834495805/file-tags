//! 本地预览服务：把任意文件以 HTTP 形式暴露给 WebView，
//! 支持 Range 请求，这样 <video>/<audio> 才能拖动进度条。
//!
//! 旧版用 fluent-ffmpeg + 自定义 video.js 技术做转码推流；这里先做零转码的
//! 直读流（Chromium 能直接播的 mp4/webm/mp3 等），不能直读的格式由界面
//! 引导用系统播放器打开。

use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;

static PORT: AtomicU16 = AtomicU16::new(0);

pub fn port() -> u16 {
    PORT.load(Ordering::Relaxed)
}

/// 在 10010 起始的端口段里找一个能用的，返回实际端口。
pub fn start(preferred: u16) -> u16 {
    for offset in 0..20u16 {
        let port = preferred.saturating_add(offset);
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)) {
            PORT.store(port, Ordering::Relaxed);
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    std::thread::spawn(move || {
                        let _ = handle(stream);
                    });
                }
            });
            return port;
        }
    }
    0
}

fn handle(mut stream: TcpStream) -> std::io::Result<()> {
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf)?;
    if n == 0 {
        return Ok(());
    }
    let head = String::from_utf8_lossy(&buf[..n]).to_string();
    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if !(method == "GET" || method == "HEAD") {
        return respond_text(&mut stream, 405, "Method Not Allowed");
    }
    let query = target.split_once('?').map(|x| x.1).unwrap_or("");
    // 边转边播：ffmpeg 把 fMP4 往 cache 里写，这里跟着读、读多少发多少
    if target.starts_with("/live") {
        let path = match param(query, "path") {
            Some(p) => p,
            None => return respond_text(&mut stream, 400, "missing path"),
        };
        return serve_live(&mut stream, Path::new(&path), method == "HEAD");
    }
    let path = match param(query, "path") {
        Some(p) => p,
        None => return respond_text(&mut stream, 400, "missing path"),
    };
    let path = Path::new(&path);
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return respond_text(&mut stream, 404, "not found"),
    };
    if meta.is_dir() {
        return respond_text(&mut stream, 403, "is a directory");
    }

    let total = meta.len();
    let ctype = content_type(path);
    let range = head
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
        .and_then(|l| l.split_once('=').map(|x| x.1.trim().to_string()));
    // 文本预览只需要开头一段：?max=字节数 直接截断返回，同时带 Content-Range 告诉前端文件总大小
    let cap = param(query, "max")
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|n| *n > 0);
    let ranged = range.is_some() || cap.is_some();

    let mut file = File::open(path)?;
    let (start, end) = match range.as_deref().and_then(parse_range) {
        Some((s, e)) => {
            let start = s.min(total.saturating_sub(1));
            let end = e.unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1));
            (start, end)
        }
        None => (
            0,
            cap.map(|c| c.saturating_sub(1))
                .unwrap_or(total.saturating_sub(1))
                .min(total.saturating_sub(1)),
        ),
    };
    let end = match cap {
        Some(c) => end.min(start.saturating_add(c.saturating_sub(1))),
        None => end,
    };
    let len = if total == 0 { 0 } else { end - start + 1 };

    let mut writer = BufWriter::new(&mut stream);
    if ranged {
        write!(
            writer,
            "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: Content-Range\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            ctype, len, start, end, total
        )?;
    } else {
        write!(
            writer,
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            ctype, len
        )?;
    }
    if method == "GET" {
        file.seek(SeekFrom::Start(start))?;
        let mut remaining = len;
        let mut chunk = vec![0u8; 64 * 1024];
        while remaining > 0 {
            let want = remaining.min(chunk.len() as u64) as usize;
            let got = file.read(&mut chunk[..want])?;
            if got == 0 {
                break;
            }
            writer.write_all(&chunk[..got])?;
            remaining -= got as u64;
        }
    }
    writer.flush()?;
    Ok(())
}

/// 边转边播：文件还在被 ffmpeg 追加时就开始往外发。
/// 用 chunked 传输（没有 Content-Length），读到文件末尾就等一会儿再读，
/// 直到 `<文件>.done` 出现才发结束块——这样 <video> 能一边收一边播。
fn serve_live(stream: &mut TcpStream, path: &Path, head_only: bool) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nTransfer-Encoding: chunked\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    )?;
    stream.flush()?;
    if head_only {
        return Ok(());
    }
    // ffmpeg 刚启动时文件还没落地，等它出现（最多 10 秒）再开始发
    let mut file = None;
    for _ in 0..500 {
        if let Ok(f) = File::open(path) {
            file = Some(f);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let Some(mut file) = file else {
        write!(stream, "0\r\n\r\n")?;
        return stream.flush();
    };
    let mut buf = vec![0u8; 64 * 1024];
    let mut idle = 0u32; // 连续空转次数，用于超时退出
    loop {
        match file.read(&mut buf) {
            Ok(0) => {
                if live_done(path) {
                    // 转码已经结束：把剩余字节发完就正常收尾
                    break;
                }
                idle += 1;
                if idle > 9000 {
                    // 约 3 分钟没有任何新数据，别把连接吊死
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Ok(n) => {
                idle = 0;
                if write!(stream, "{:x}\r\n", n).is_err() {
                    return Ok(()); // 浏览器已经断开
                }
                if stream.write_all(&buf[..n]).is_err() || stream.write_all(b"\r\n").is_err() {
                    return Ok(());
                }
                stream.flush()?;
            }
            Err(_) => return Ok(()),
        }
    }
    write!(stream, "0\r\n\r\n")?;
    stream.flush()
}

/// ffmpeg 转完后会写一个 `<文件>.done` 标记
fn live_done(path: &Path) -> bool {
    let mut flag = path.as_os_str().to_os_string();
    flag.push(".done");
    Path::new(&flag).exists()
}

fn respond_text(stream: &mut TcpStream, code: u16, msg: &str) -> std::io::Result<()> {
    let body = msg.as_bytes();
    write!(
        stream,
        "HTTP/1.1 {} {}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        code,
        reason(code),
        body.len(),
        msg
    )?;
    stream.flush()
}

fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    }
}

fn parse_range(value: &str) -> Option<(u64, Option<u64>)> {
    let v = value.trim().trim_start_matches("bytes=");
    let (a, b) = v.split_once('-')?;
    if a.is_empty() {
        // suffix range: bytes=-1000 取末尾 1000 字节
        let n: u64 = b.trim().parse().ok()?;
        return Some((0, Some(n.saturating_sub(1))));
    }
    let start: u64 = a.trim().parse().ok()?;
    let end = b.trim().parse::<u64>().ok();
    Some((start, end))
}

fn param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k.eq_ignore_ascii_case(key) {
            return Some(percent_decode(v));
        }
    }
    None
}

pub fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn content_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "flv" => "video/x-flv",
        "wmv" => "video/x-ms-wmv",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "txt" | "log" | "md" | "json" | "xml" | "csv" | "ini" | "bat" | "cmd" | "js" | "css"
        | "html" | "toml" | "yml" | "yaml" | "rs" | "py" | "java" | "c" | "h" | "cpp" => {
            "text/plain; charset=utf-8"
        }
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// 拼接一个可给 WebView 用的预览地址。
pub fn url_for(path: &str) -> String {
    format!(
        "http://127.0.0.1:{}/file?path={}",
        port(),
        percent_encode(path)
    )
}

/// 边转边播的地址：服务端跟着读还在增长的文件
pub fn url_live(path: &str) -> String {
    format!(
        "http://127.0.0.1:{}/live?path={}",
        port(),
        percent_encode(path)
    )
}

/// 供外部探测服务是否已经起来
pub fn alive() -> bool {
    if port() == 0 {
        return false;
    }
    let addr = format!("127.0.0.1:{}", port());
    TcpStream::connect(addr).is_ok()
}

#[allow(dead_code)]
fn unused(_: Arc<()>) {}