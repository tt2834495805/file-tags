//! 配置与历史标签的持久化。
//!
//! 旧版把数据写在 localStorage + 应用目录的 saveDatas.json 里；这里统一放到
//! `%APPDATA%\file-tags\store.json`（安装目录通常无写权限），首次启动时会尝试
//! 从旧的 saveDatas.json 导入历史标签与收藏路径。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Store {
    /// 历史标签 → 使用次数
    pub history_a: BTreeMap<String, u32>,
    /// 第二组历史标签，界面上的「切换历史标签」
    pub history_b: BTreeMap<String, u32>,
    pub archive_paths: Vec<String>,
    pub tag_on_head: bool,
    pub tag_cache: bool,
    pub open_preview: bool,
    pub with_path: bool,
    pub one_layer: bool,
    /// 文件列表是否使用缩略图网格视图（false = 普通列表）
    pub grid_mode: bool,
    pub simple_mode: bool,
    /// 悬浮跟随模式：主界面隐藏，资源管理器 / Arke 选中文件时在鼠标旁弹出简洁窗口，失焦即隐藏
    pub float_mode: bool,
    /// 简洁模式里的 mini 形态（只留文件名、输入框、固定标签、两排历史标签，窗口贴内容高度、整体半透明）
    pub simple_mini: bool,
    /// 简洁模式（非 mini）是否展开预览区
    pub simple_preview: bool,
    /// 简洁模式切换文件时，视频是否自动播放
    pub simple_autoplay: bool,
    /// 固定标签：详情面板与简洁模式里点的快捷键，可在设置里编辑
    pub fixed_tags: Vec<String>,
    /// 最近搜索词，最新的在前
    pub search_history: Vec<String>,
    /// 界面偏好：详情面板宽度（px，0 = 默认）
    pub ui_detail_w: u32,
    /// 界面偏好：预览高度（px，0 = 默认）
    pub ui_pv_h: u32,
    /// 界面偏好：全程序字体缩放（百分比，默认 100，范围 80~150）
    pub font_scale: u32,
    /// 视频音量 / 静音（None = 还没调过）
    pub video_vol: Option<f32>,
    pub video_mute: Option<bool>,
    /// 上次播放位置：路径 → 秒（最多保留 300 条）
    pub video_pos: BTreeMap<String, f32>,
    /// 普通模式窗口几何：上次退出时的位置 / 大小 / 是否最大化（物理像素）
    pub win_x: Option<i32>,
    pub win_y: Option<i32>,
    pub win_w: Option<u32>,
    pub win_h: Option<u32>,
    pub win_max: Option<bool>,
    /// 自动备份目录（空 = 关闭）
    pub auto_backup_dir: String,
    /// 最近一次自动备份的时间戳（UTC YYYYMMDD-HHMMSSZ，用于界面展示与按天判断）
    pub auto_backup_last: String,
    /// 最近一次自动备份的 Unix 秒（退出时防抖用）
    pub auto_backup_ts: u64,
}

/// 固定标签默认值（老存档里没有这个字段时用）
pub fn default_fixed_tags() -> Vec<String> {
    ["删除标记", "收藏标记", "1星", "2星"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

impl Default for Store {
    fn default() -> Self {
        Self {
            history_a: BTreeMap::new(),
            history_b: BTreeMap::new(),
            archive_paths: Vec::new(),
            tag_on_head: yes(),
            tag_cache: yes(),
            open_preview: yes(),
            with_path: yes(),
            one_layer: false,
            grid_mode: false,
            simple_mode: false,
            float_mode: false,
            simple_mini: false,
            simple_preview: true,
            simple_autoplay: true,
            fixed_tags: default_fixed_tags(),
            search_history: Vec::new(),
            ui_detail_w: 0,
            ui_pv_h: 0,
            font_scale: 100,
            video_vol: None,
            video_mute: None,
            video_pos: BTreeMap::new(),
            win_x: None,
            win_y: None,
            win_w: None,
            win_h: None,
            win_max: None,
            auto_backup_dir: String::new(),
            auto_backup_last: String::new(),
            auto_backup_ts: 0,
        }
    }
}

pub fn data_dir() -> PathBuf {
    // 便携模式：exe 同级放一个 portable.txt（或 portable 文件 / 目录）就把存档放到 exe 旁边的 data\；
    // 整个文件夹拷走即可带走配置与标签。
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable.txt").exists() || dir.join("portable").exists() {
                let d = dir.join("data");
                if fs::create_dir_all(&d).is_ok() {
                    return d;
                }
            }
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let dir = Path::new(&appdata).join("file-tags");
        if fs::create_dir_all(&dir).is_ok() {
            return dir;
        }
    }
    std::env::temp_dir().join("file-tags")
}

pub fn store_file() -> PathBuf {
    data_dir().join("store.json")
}

fn tmp_file() -> PathBuf {
    data_dir().join("store.json.tmp")
}

fn backup_file() -> PathBuf {
    data_dir().join("store.json.bak")
}

/// 是否旧版把标签筛选拼出来的 Everything 合成查询（`[标签]` 或 `[标签1]|[标签2]`）
fn is_synthetic_tag_query(s: &str) -> bool {
    let s = s.trim();
    !s.is_empty()
        && s.split('|').all(|part| {
            let p = part.trim();
            match p.strip_prefix('[').and_then(|x| x.strip_suffix(']')) {
                Some(inner) => !inner.is_empty() && !inner.contains('[') && !inner.contains(']'),
                None => false,
            }
        })
}

fn read_store(path: &Path) -> Option<Store> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str::<Store>(&text).ok()
}

fn log_line(msg: &str) {
    if std::env::var("FT_DEBUG").is_ok() {
        if let Ok(mut f) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::env::temp_dir().join("file-tags-store.log"))
        {
            use std::io::Write;
            let _ = writeln!(f, "{msg}");
        }
    }
}

impl Store {
    pub fn load() -> Self {
        let path = store_file();
        if path.exists() {
            if let Some(mut store) = read_store(&path) {
                // 旧版本点标签筛选（没有输入关键词）也会把 Everything 合成查询 `[标签]` / `[a]|[b]`
                // 记进搜索历史，回显到搜索框里变成一串方括号和竖线；加载时清掉这类脏记录。
                let before = store.search_history.len();
                store.search_history.retain(|s| !is_synthetic_tag_query(s));
                if store.search_history.len() != before {
                    let _ = store.save();
                }
                return store;
            }
            // 主档读坏了（断电、磁盘错误、写到一半被杀）：退回上次成功保存的备份，
            // 并且立刻把主档修好，免得下次启动又踩一次。
            if let Some(store) = read_store(&backup_file()) {
                log_line("主存档解析失败，已从 store.json.bak 恢复");
                let _ = store.save();
                return store;
            }
            log_line("主存档与备份都无法解析，按默认配置启动");
            return Store::default();
        }
        let mut store = Store::default();
        // 首次运行：尝试从旧版 saveDatas.json 迁移历史标签
        if let Some(legacy) = find_legacy_save() {
            if let Ok(text) = fs::read_to_string(&legacy) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                    if let Some(map) = v.get("hisAddTags").and_then(|m| m.as_object()) {
                        for (k, n) in map {
                            store
                                .history_a
                                .insert(k.clone(), n.as_u64().unwrap_or(1) as u32);
                        }
                    }
                    // 第二组历史标签（界面上「切换历史标签」用的那一组）
                    if let Some(map) = v.get("hisAddTags2").and_then(|m| m.as_object()) {
                        for (k, n) in map {
                            store
                                .history_b
                                .insert(k.clone(), n.as_u64().unwrap_or(1) as u32);
                        }
                    }
                    if let Some(arr) = v.get("archivePath").and_then(|a| a.as_array()) {
                        for p in arr {
                            if let Some(s) = p.as_str() {
                                store.archive_paths.push(s.to_string());
                            }
                        }
                    }
                }
            }
        }
        let _ = store.save();
        store
    }

    /// 原子保存：先写 .tmp，再整体替换主档，顺带留一份 .bak。
    ///
    /// 直接 `fs::write` 覆盖的话，写一半被杀 / 断电就会留下半截 JSON，
    /// 下次启动解析失败，历史和收藏路径全丢。这里保证主档要么是旧的、要么是新的。
    pub fn save(&self) -> std::io::Result<()> {
        let text = serde_json::to_string_pretty(self).unwrap_or_else(|_| "{}".into());
        let path = store_file();
        let tmp = tmp_file();
        // 同目录下的临时文件 → 同一卷，rename 才是原子的
        fs::write(&tmp, text.as_bytes())?;
        if path.exists() {
            let _ = fs::copy(&path, backup_file());
        }
        match fs::rename(&tmp, &path) {
            Ok(()) => Ok(()),
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                Err(e)
            }
        }
    }

    /// 记一次标签使用
    pub fn bump(&mut self, tags: &[String]) {
        for t in tags {
            *self.history_a.entry(t.clone()).or_insert(0) += 1;
        }
    }

    /// 按首字母取历史标签（按次数倒序）
    pub fn top_tags(&self, head: &str, limit: usize) -> Vec<(String, u32)> {
        let mut list: Vec<(String, u32)> = self
            .history_a
            .iter()
            .filter(|(tag, _)| head == "*" || crate::tagcore::head_letter(tag) == head)
            .map(|(tag, n)| (tag.clone(), *n))
            .collect();
        list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        list.truncate(limit);
        list
    }

    /// 标签改名：把 from 的计数并进 to，然后把 from 删掉
    pub fn merge_tag(&mut self, from: &str, to: &str) {
        for map in [&mut self.history_a, &mut self.history_b] {
            if let Some(n) = map.remove(from) {
                *map.entry(to.to_string()).or_insert(0) += n;
            }
        }
    }

    pub fn swap_history(&mut self) {
        std::mem::swap(&mut self.history_a, &mut self.history_b);
    }

    /// 记一条搜索词：去重后放到最前，最多留 20 条
    pub fn record_search(&mut self, q: &str) {
        let q = q.trim();
        if q.is_empty() {
            return;
        }
        self.search_history.retain(|x| !x.eq_ignore_ascii_case(q));
        self.search_history.insert(0, q.to_string());
        self.search_history.truncate(20);
    }
}

fn find_legacy_save() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("saveDatas.json"));
            candidates.push(dir.join("resources").join("app").join("saveDatas.json"));
        }
    }
    // 开发时从项目根目录启动
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("saveDatas.json"));
    }
    candidates.into_iter().find(|p| p.is_file())
}