//! 文件名标签解析与重命名（对应旧版 renderer/tools.js 里的 tagTools）。
//!
//! 标签固定在文件名最前或最末，形式为 `[标签1 标签2]`：
//!   `[旅行 海边]IMG_001.jpg`   或   `IMG_001 [旅行 海边].jpg`
//! 这里只做纯字符串处理，不碰文件系统，便于单测。

use regex::Regex;
use std::path::Path;
use std::sync::OnceLock;

fn re_leading() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:\[[^\]]*\]\s*)+").unwrap())
}

fn re_trailing() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:\s*\[[^\]]*\])+$").unwrap())
}

fn re_group() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[([^\]]*)\]").unwrap())
}

/// 非空（全是空白也算空），对应旧版 strNotEmpty。
pub fn not_empty(value: &str) -> bool {
    !value.trim().is_empty()
}

/// 文件名 → (标签片段, 剩余文件名)。扩展名不参与匹配，最后原样拼回。
pub fn split_tags(name: &str) -> (String, String) {
    let (suffix, stem) = split_ext(name);
    if let Some(m) = re_leading().find(stem) {
        return (
            m.as_str().to_string(),
            format!("{}{}", &stem[m.end()..], suffix),
        );
    }
    if let Some(m) = re_trailing().find(stem) {
        // 整串都是标签时上面已经命中；这里要求前面还有真正的文件名
        if m.start() > 0 {
            return (
                m.as_str().trim().to_string(),
                format!("{}{}", &stem[..m.start()], suffix),
            );
        }
    }
    (String::new(), name.to_string())
}

/// 取文件名上的标签（去重，保持出现顺序）。
pub fn get_tags(name: &str) -> Vec<String> {
    let base = file_name(name);
    let (tag_part, _) = split_tags(&base);
    let mut out: Vec<String> = Vec::new();
    if tag_part.is_empty() {
        return out;
    }
    for cap in re_group().captures_iter(&tag_part) {
        for word in cap[1].split_whitespace() {
            if not_empty(word) && !out.iter().any(|t| t == word) {
                out.push(word.to_string());
            }
        }
    }
    out
}

/// 用新标签集合重建文件名。`on_head` 决定标签放最前还是最末。
pub fn reset_tag(name: &str, tags: &[String], on_head: bool) -> String {
    let (suffix, stem) = split_ext(name);
    let (_, rest) = split_tags(stem);
    let base = rest.trim();

    let mut tag_list: Vec<String> = tags
        .iter()
        .filter(|t| not_empty(t))
        .cloned()
        .collect();
    tag_list.sort();
    tag_list.dedup();

    if tag_list.is_empty() {
        return format!("{}{}", base, suffix);
    }
    let tag_str = format!("[{}]", tag_list.join(" "));
    if on_head {
        format!("{}{}{}", tag_str, base, suffix)
    } else {
        format!("{}{}{}", base, tag_str, suffix)
    }
}

pub fn add_tags(name: &str, add: &[String], on_head: bool) -> String {
    let mut tags = get_tags(name);
    for t in add {
        let t = t.trim();
        if not_empty(t) && !tags.iter().any(|x| x == t) {
            tags.push(t.to_string());
        }
    }
    reset_tag(name, &tags, on_head)
}

pub fn del_tags(name: &str, del: &[String], on_head: bool) -> String {
    let tags: Vec<String> = get_tags(name)
        .into_iter()
        .filter(|t| !del.iter().any(|d| d.trim() == t))
        .collect();
    reset_tag(name, &tags, on_head)
}

/// `"C:\a\b.txt"` → `"b.txt"`，纯文件名。
pub fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

/// 分离扩展名。标签里带点（如 `[v1.0]报告.docx`）时 Node 的 extname 会取错，
/// 这里保持旧版的做法：后缀里出现方括号就当作没有后缀。
fn split_ext(name: &str) -> (String, &str) {
    let ext = extname(name);
    if ext.contains('[') || ext.contains(']') {
        (String::new(), name)
    } else {
        let cut = name.len() - ext.len();
        (ext, &name[..cut])
    }
}

/// 与 Node `path.extname` 同语义（`.gitignore` → 空）。
fn extname(name: &str) -> String {
    let dot = match name.rfind('.') {
        Some(i) => i,
        None => return String::new(),
    };
    if dot == 0 || dot == name.len() - 1 {
        return String::new();
    }
    name[dot..].to_string()
}

/// 标签首字母分组：ASCII 字母直接大写，汉字取拼音首字母，其余归 `*`。
pub fn head_letter(tag: &str) -> String {
    use pinyin::ToPinyin;
    let first = match tag.chars().next() {
        Some(c) => c,
        None => return "*".to_string(),
    };
    if first.is_ascii_alphanumeric() {
        return first.to_ascii_uppercase().to_string();
    }
    match first.to_pinyin() {
        Some(p) => p
            .plain()
            .chars()
            .next()
            .map(|c| c.to_ascii_uppercase().to_string())
            .unwrap_or_else(|| "*".to_string()),
        None => "*".to_string(),
    }
}

/// 标签的拼音首字母串，用于输入 `sh` 命中「社保」这类缩写检索。
/// 汉字取拼音首字母，ASCII 字母数字原样小写保留（`2026` → `2026`）。
pub fn initials(tag: &str) -> String {
    use pinyin::ToPinyin;
    let mut out = String::new();
    for c in tag.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if let Some(p) = c.to_pinyin() {
            if let Some(f) = p.plain().chars().next() {
                out.push(f.to_ascii_lowercase());
            }
        }
    }
    out
}

/// 标签的全拼串：汉字取完整拼音（无声调），ASCII 字母数字原样小写（`社保` → `shebao`）
pub fn full_pinyin(tag: &str) -> String {
    use pinyin::ToPinyin;
    let mut out = String::new();
    for c in tag.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if let Some(p) = c.to_pinyin() {
            out.push_str(p.plain());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_pinyin_of_cjk() {
        assert_eq!(full_pinyin("社保"), "shebao");
        assert_eq!(full_pinyin("设计稿"), "shejigao");
        assert_eq!(full_pinyin("PDF 文档"), "pdfwendang");
        assert_eq!(full_pinyin(""), "");
    }

    fn tags(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn initials_of_cjk() {
        assert_eq!(initials("社保"), "sb");
        assert_eq!(initials("设计稿"), "sjg");
        assert_eq!(initials("2026"), "2026");
        assert_eq!(initials("PDF 文档"), "pdfwd");
        assert_eq!(initials(""), "");
    }

    #[test]
    fn parse_leading() {
        let (tag, rest) = split_tags("[旅行 海边]IMG_001.jpg");
        assert_eq!(tag, "[旅行 海边]");
        assert_eq!(rest, "IMG_001.jpg");
        assert_eq!(get_tags("[旅行 海边]IMG_001.jpg"), tags(&["旅行", "海边"]));
    }

    #[test]
    fn parse_trailing() {
        let (tag, rest) = split_tags("IMG_001 [旅行 海边].jpg");
        assert_eq!(tag, "[旅行 海边]");
        assert_eq!(rest, "IMG_001.jpg");
        assert_eq!(get_tags("IMG_001 [旅行 海边].jpg"), tags(&["旅行", "海边"]));
    }

    #[test]
    fn parse_none() {
        assert_eq!(get_tags("普通文件.txt"), Vec::<String>::new());
        // 目录名里的方括号不算标签
        assert_eq!(get_tags(r"D:\a[1]\b.txt"), Vec::<String>::new());
    }

    #[test]
    fn add_and_del() {
        let head = add_tags("报告.docx", &tags(&["工作"]), true);
        assert_eq!(head, "[工作]报告.docx");
        let tail = add_tags("报告.docx", &tags(&["工作"]), false);
        assert_eq!(tail, "报告[工作].docx");
        assert_eq!(del_tags("[工作]报告.docx", &tags(&["工作"]), true), "报告.docx");
    }

    #[test]
    fn add_keeps_existing_sorted() {
        let out = add_tags("[b]a.txt", &tags(&["a"]), true);
        assert_eq!(out, "[a b]a.txt");
    }

    #[test]
    fn dot_in_tag() {
        // 旧版会把 ".0]报告" 当后缀，这里应正常保留
        assert_eq!(add_tags("报告.docx", &tags(&["v1.0"]), true), "[v1.0]报告.docx");
    }

    #[test]
    fn head_letters() {
        assert_eq!(head_letter("旅行"), "L");
        assert_eq!(head_letter("apple"), "A");
        assert_eq!(head_letter("42"), "4");
        assert_eq!(head_letter("★"), "*");
    }
}