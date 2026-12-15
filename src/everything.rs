//! 通过 Everything 的命令行工具 es.exe 做全盘搜索。
//!
//! 需要本机安装并运行 Everything（https://www.voidtools.com）。es.exe 会放在
//! 程序同目录或者 PATH 里，找不到时界面会给出明确提示。
//!
//! 两个踩过的坑：
//! 1. `-instance` 只用于多实例命名实例，默认实例传了反而报 `Error 8`，所以这里
//!    先按默认连，失败再依次试常见实例名，并把可用结果缓存下来。
//! 2. es.exe 命中几十万条时会一直往外吐，必须流式读到上限就掐断进程，否则会
//!    卡住界面并吃掉大量内存。

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Default)]
pub struct SearchOpts {
    pub query: String,
    pub with_path: bool,
    pub one_layer: bool,
    /// 只搜一层时的基准目录；为空表示"没指定范围"，此时 one_layer 不生效
    pub parent: Option<String>,
    pub limit: usize,
}

/// 探测顺序：默认实例 → 1.5a → 1.4（多实例安装时才会用到后两个）。
const INSTANCES: [&str; 3] = ["", "1.5a", "1.4"];

static INSTANCE: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn slot() -> &'static Mutex<Option<String>> {
    INSTANCE.get_or_init(|| Mutex::new(None))
}

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// 依次在程序目录、当前目录、PATH 里找 es.exe。
pub fn locate() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("es.exe"));
            candidates.push(dir.join("es.exe").with_extension("exe"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("es.exe"));
    }
    if let Some(p) = candidates.into_iter().find(|p| p.is_file()) {
        return Some(p);
    }
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            let p = dir.join("es.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// es.exe 老版本按控制台代码页（中文系统是 GBK）输出字节，先按 UTF-8 解，
/// 解不开再按 GBK 解，避免中文路径变成一串问号。
fn decode(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => {
            let (cow, _, _) = encoding_rs::GBK.decode(bytes);
            cow.into_owned()
        }
    }
}

/// 该实例名能否正常返回结果（能返回且不报 Error 即为可用）。
fn instance_alive(es: &PathBuf, instance: &str) -> bool {
    let mut cmd = Command::new(es);
    if !instance.is_empty() {
        cmd.args(["-instance", instance]);
    }
    cmd.args(["-n", "1", "es.exe"]);
    hide_console(&mut cmd);
    match cmd.output() {
        Ok(o) => {
            let out = String::from_utf8_lossy(&o.stdout);
            let err = String::from_utf8_lossy(&o.stderr);
            o.status.success()
                && !out.trim_start().starts_with("Error")
                && !err.trim_start().starts_with("Error")
        }
        Err(_) => false,
    }
}

/// 找到可用实例名；返回 None 表示 Everything 没运行或 es.exe 不可用。
pub fn resolve(es: &PathBuf) -> Option<String> {
    if let Ok(g) = slot().lock() {
        if let Some(v) = g.as_ref() {
            return Some(v.clone());
        }
    }
    for cand in INSTANCES {
        if instance_alive(es, cand) {
            let found = cand.to_string();
            if let Ok(mut g) = slot().lock() {
                *g = Some(found.clone());
            }
            return Some(found);
        }
    }
    None
}

fn reset() {
    if let Ok(mut g) = slot().lock() {
        *g = None;
    }
}

/// 界面展示用的实例名（空实例显示「默认」）。
pub fn instance_name() -> String {
    match slot().lock().ok().and_then(|g| g.clone()) {
        Some(s) if !s.is_empty() => s,
        Some(_) => "默认".to_string(),
        None => "-".to_string(),
    }
}

/// 执行搜索，返回文件全路径列表（一次性拿全，给不需要逐步出结果的调用方）。
pub fn search(es: &PathBuf, opts: &SearchOpts) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    search_stream(es, opts, 4000, |batch| {
        out.extend_from_slice(batch);
        true
    })?;
    Ok(out)
}

/// 流式搜索：每攒够一批就回调一次，回调返回 false 就中止（换搜索词、用户取消）。
/// 返回实际吐出的条数。
///
/// 这样前端不用等 es.exe 把几万行吐完才看到东西 —— 首屏几十条就够用了。
pub fn search_stream<F>(
    es: &PathBuf,
    opts: &SearchOpts,
    limit: usize,
    mut on_batch: F,
) -> Result<usize, String>
where
    F: FnMut(&[String]) -> bool,
{
    let limit = if limit == 0 { usize::MAX } else { limit };

    // 只搜一层需要一个"基准目录"：优先用搜索词里写的路径，其次用调用方给的目录
    // （当前选中的文件所在目录）。两者都没有时不做一层限制，免得搜出空结果。
    //
    // 注意：不开一层时搜索词必须原样交给 es —— 目录前缀本身就是合法的 Everything 语法，
    // 如果这时把它拆掉（query 变空）会变成"全盘返回"，实测会吐几千条无关文件。
    let (from_query, rest) = split_scope(&opts.query);
    let mut opts = opts.clone();
    if opts.one_layer {
        opts.query = rest;
        if opts.parent.as_deref().map_or(true, |p| p.trim().is_empty()) {
            opts.parent = from_query;
        }
        opts.parent = opts
            .parent
            .map(|p| p.trim().trim_end_matches('\\').to_string())
            .filter(|p| !p.is_empty() && std::path::Path::new(p).is_dir());
        if opts.parent.is_none() {
            opts.one_layer = false;
        }
    } else {
        opts.parent = None;
    }
    let opts = &opts;

    let mut instance = resolve(es).ok_or_else(|| {
        "未连接到 Everything：请确认它正在运行，且 es.exe 与它版本匹配".to_string()
    })?;

    let mut emitted = 0usize;
    let mut result = collect(es, &instance, opts, limit, &mut |batch| {
        emitted += batch.len();
        on_batch(batch)
    });

    // Everything 可能中途重启，实例失效时清缓存再探一次。
    // 已经吐出去的结果收不回来，所以只在"一条都还没发"时重试。
    if let Err(ref e) = result {
        if e.starts_with("Error 8") && emitted == 0 {
            reset();
            instance = resolve(es).ok_or_else(|| "Everything IPC 连接失败".to_string())?;
            result = collect(es, &instance, opts, limit, &mut |batch| {
                emitted += batch.len();
                on_batch(batch)
            });
        }
    }
    result.map(|_| emitted)
}

/// 从搜索词里拆出基准目录：`D:\soft *.exe` → (Some("D:\soft"), "*.exe")，
/// `D:\soft\*.exe` → (Some("D:\soft"), "*.exe")。
///
/// 路径里带空格（`C:\Program Files\`）时不能按空格硬切，这里用「贪心拼接 + 目录是否真
/// 的存在」来判断边界；拼不出真实目录就整体当关键词原样返回。
fn split_scope(q: &str) -> (Option<String>, String) {
    let q = q.trim();
    if q.is_empty() {
        return (None, String::new());
    }

    // 引号包裹的目录：整段取出
    if let Some(inner) = q.strip_prefix('"') {
        if let Some(i) = inner.find('"') {
            let dir = &inner[..i];
            if looks_like_path(dir) {
                let rest = q[i + 2..].trim().to_string();
                return (Some(trim_dir(dir)), rest);
            }
        }
        return (None, q.to_string());
    }

    let words: Vec<&str> = q.split_whitespace().collect();
    if words.is_empty() || !looks_like_path(words[0]) {
        return (None, q.to_string());
    }

    // 路径紧跟通配符（D:\soft\*.mp4、C:\Program Files\*.exe）：通配符前就是目录
    if let Some(star) = q.find(['*', '?']) {
        let head = &q[..star];
        if head.ends_with('\\') || head.ends_with('/') {
            let dir = trim_dir(head);
            if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
                return (Some(dir), q[star..].trim().to_string());
            }
        }
    }

    // 逐词拼，直到拼出一个真实存在的目录
    let mut used = 1;
    let mut cand = words[0].to_string();
    loop {
        let dir = trim_dir(&cand);
        if !dir.is_empty() && std::path::Path::new(&dir).is_dir() {
            return (Some(dir), words[used..].join(" "));
        }
        if used >= words.len() {
            break;
        }
        cand.push(' ');
        cand.push_str(words[used]);
        used += 1;
    }
    (None, q.to_string())
}

/// 去掉结尾的斜杠，统一成 `D:\a\b` 形式
fn trim_dir(dir: &str) -> String {
    dir.trim().trim_end_matches(['\\', '/']).to_string()
}

fn looks_like_path(tok: &str) -> bool {
    let t = tok.trim_matches('"');
    let b = t.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
        || t.starts_with("\\\\")
}

/// 真正跑一次 es.exe：逐行读，每攒够 `CHUNK` 条就交给 sink；读满上限或 sink 叫停就收手。
fn collect(
    es: &PathBuf,
    instance: &str,
    opts: &SearchOpts,
    limit: usize,
    sink: &mut dyn FnMut(&[String]) -> bool,
) -> Result<usize, String> {
    /// 一次回调带多少条：够填满一屏，又不会让首条等太久
    const CHUNK: usize = 120;

    // 直接起进程、参数逐个传，不走 cmd 拼字符串：路径里有引号/空格时 cmd 很容易解析错
    let mut cmd = Command::new(es);
    if !instance.is_empty() {
        cmd.args(["-instance", instance]);
    }
    // 始终输出完整路径：标签操作、详情、预览都依赖真实路径
    cmd.arg("-p");
    cmd.arg(&opts.query);
    // 只搜一层：es 的 -parent 必须带目录参数，裸写会报 `Error 4: Expected switch parameter`
    if opts.one_layer {
        if let Some(dir) = opts.parent.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            cmd.arg("-parent").arg(dir);
        }
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| format!("启动 es.exe 失败: {e}"))?;

    let mut total = 0usize;
    let mut pending: Vec<String> = Vec::new();
    let mut stopped = false;
    if let Some(stdout) = child.stdout.take() {
        let mut reader = BufReader::new(stdout);
        let mut buf: Vec<u8> = Vec::new();
        loop {
            buf.clear();
            let n = reader
                .read_until(b'\n', &mut buf)
                .map_err(|e| format!("读取 es.exe 输出失败: {e}"))?;
            if n == 0 {
                break;
            }
            let line = decode(&buf);
            let line = line.trim().trim_start_matches('\u{feff}');
            if line.is_empty() {
                continue;
            }
            if line.starts_with("Error ") {
                let _ = child.kill();
                let _ = child.wait();
                return Err(line.to_string());
            }
            pending.push(line.to_string());
            total += 1;
            if pending.len() >= CHUNK {
                if !sink(&pending) {
                    stopped = true;
                    let _ = child.kill();
                    break;
                }
                pending.clear();
            }
            if total >= limit {
                // 结果可能上百万条，读够就停，别等它吐完
                let _ = child.kill();
                break;
            }
        }
    }

    if !pending.is_empty() && !stopped {
        sink(&pending);
    }

    // 空结果时把 stderr（es 的错误信息写在那边）带回去，避免把失败当成"没搜到"
    if total == 0 && !stopped {
        let _ = child.wait();
        if let Some(mut err) = child.stderr.take() {
            let mut raw = Vec::new();
            let _ = std::io::Read::read_to_end(&mut err, &mut raw);
            let text = decode(&raw);
            let first = text.trim().lines().next().unwrap_or("");
            if !first.is_empty() {
                return Err(first.to_string());
            }
        }
    } else {
        let _ = child.wait();
    }

    if std::env::var("FT_DEBUG").is_ok() {
        let log = format!("query={:?} limit={} got={}\n", opts.query, limit, total);
        let _ = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::env::temp_dir().join("file-tags-search.log"))
            .and_then(|mut f| std::io::Write::write_all(&mut f, log.as_bytes()));
    }

    Ok(total)
}

/// Everything 是否可用（能连上任意实例即视为可用）。
pub fn probe(es: &PathBuf) -> bool {
    resolve(es).is_some()
}

/// 只知道「文件名 + 所在目录名」时，用 Everything 反查完整路径。
/// 面包屑被折叠成「隐藏的层级」时用它补齐前面缺失的目录。
pub fn find_by_name(es: &PathBuf, leaf: Option<&str>, file: &str) -> Option<String> {
    // 文件名里的 [ ] * ? 在 Everything 里是通配符，先放宽成 *
    let loose: String = file
        .chars()
        .map(|c| if "*?[]".contains(c) { '*' } else { c })
        .collect();
    let opts = SearchOpts {
        query: loose,
        with_path: true,
        one_layer: false,
        parent: None,
        limit: 500,
    };
    let list = search(es, &opts).ok()?;
    let lf = file.to_lowercase();
    let suffix = match leaf {
        Some(l) if !l.is_empty() => format!("\\{}\\{}", l.to_lowercase(), lf),
        _ => format!("\\{}", lf),
    };
    list.into_iter()
        .find(|p| p.to_lowercase().ends_with(&suffix))
}

#[cfg(test)]
mod tests {
    use super::split_scope;

    /// 造一个临时目录（名字里带空格），测试完删掉
    fn tmp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn splits_dir_then_keyword() {
        let d = tmp_dir("ft scope a");
        let q = format!("{} *.exe", d.display());
        let (s, rest) = split_scope(&q);
        assert_eq!(s, Some(d.display().to_string()));
        assert_eq!(rest, "*.exe");
        let _ = std::fs::remove_dir(&d);
    }

    #[test]
    fn splits_dir_with_space_in_path() {
        let d = tmp_dir("ft scope with space");
        // 目录名带空格，不能把 "space" 当成关键词
        let q = format!("{} *.txt", d.display());
        let (s, rest) = split_scope(&q);
        assert_eq!(s, Some(d.display().to_string()));
        assert_eq!(rest, "*.txt");
        let _ = std::fs::remove_dir(&d);
    }

    #[test]
    fn trailing_slash_is_trimmed() {
        let d = tmp_dir("ft scope b");
        let q = format!("{}\\", d.display());
        let (s, rest) = split_scope(&q);
        assert_eq!(s, Some(d.display().to_string()));
        assert_eq!(rest, "");
        let _ = std::fs::remove_dir(&d);
    }

    #[test]
    fn wildcard_leaf_goes_to_query() {
        let d = tmp_dir("ft scope c");
        let q = format!("{}\\*.mp4", d.display());
        let (s, rest) = split_scope(&q);
        assert_eq!(s, Some(d.display().to_string()));
        assert_eq!(rest, "*.mp4");
        let _ = std::fs::remove_dir(&d);
    }

    #[test]
    fn plain_keyword_stays_untouched() {
        assert_eq!(split_scope("*.mp4"), (None, "*.mp4".to_string()));
        assert_eq!(split_scope("报告 2024"), (None, "报告 2024".to_string()));
    }

    #[test]
    fn missing_dir_falls_back_to_keyword() {
        // 目录不存在时不要当成范围，否则会搜出空结果
        let (s, rest) = split_scope(r"D:\no\such\dir *.exe");
        assert_eq!(s, None);
        assert_eq!(rest, r"D:\no\such\dir *.exe");
    }

    #[test]
    fn quoted_path() {
        let d = tmp_dir("ft scope quoted");
        let q = format!("\"{}\" *.txt", d.display());
        let (s, rest) = split_scope(&q);
        assert_eq!(s, Some(d.display().to_string()));
        assert_eq!(rest, "*.txt");
        let _ = std::fs::remove_dir(&d);
    }
}