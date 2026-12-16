//! 打标签 = 改文件名。
//!
//! 这里是"写入侧"的全部逻辑：预演（能不能改）→ 执行 → 失败回滚。
//! 拆出来是因为它是唯一会动用户文件的地方，和窗口/事件循环无关，
//! 单独成文件后可以配着单测看。

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tao::event_loop::EventLoopProxy;

use crate::{emit, file_json, file_name_of, history_json, tagcore, AppState, UserEvent};

/// 一次改名的预演结果：原路径 + 目标文件名
struct RenamePlan {
    from: String,
    to_name: String,
}

/// 标签会直接拼进文件名，这些字符在 Windows 文件名里非法
const BAD_TAG_CHARS: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];

pub(crate) fn bad_tag(tags: &[String]) -> Option<(String, char)> {
    for t in tags {
        if let Some(c) = t.chars().find(|c| BAD_TAG_CHARS.contains(c)) {
            return Some((t.clone(), c));
        }
    }
    None
}

/// 逐个改名，失败就按反序把已经改好的回滚。
/// 返回 (改动列表, 错误, 成功改动的 (原路径, 新路径))
fn execute_plans(plans: &[RenamePlan]) -> (Vec<Value>, Vec<String>, Vec<(String, String)>) {
    let mut changes: Vec<Value> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut done: Vec<(String, String)> = Vec::new();
    let mut rollback_failed = 0usize;

    for plan in plans {
        let name = file_name_of(&plan.from);
        if plan.to_name == name {
            // 标签没变化，视为成功（不需要改名）
            continue;
        }
        match rename_with_retry(&plan.from, &plan.to_name) {
            Ok(new_path) => {
                done.push((plan.from.clone(), new_path.clone()));
                changes.push(json!([plan.from, new_path]));
            }
            Err(e) => {
                errors.push(e);
                for (old, new) in done.iter().rev() {
                    let old_name = file_name_of(old);
                    if try_rename(new, &old_name).is_err() {
                        rollback_failed += 1;
                    }
                }
                if rollback_failed == 0 {
                    changes.clear();
                    done.clear();
                    errors.push("已回滚，文件保持原样".to_string());
                } else {
                    errors.push(format!("回滚有 {rollback_failed} 个失败，请手工核对"));
                }
                break;
            }
        }
    }

    (changes, errors, done)
}

/// 先整体预演：文件在不在、是不是只读、目标名会不会撞车。
/// 有任何一条不通过就一个文件都不动，避免"改了一半停住"。
fn plan_renames(
    paths: &[String],
    tags: &[String],
    add: bool,
    on_head: bool,
) -> (Vec<RenamePlan>, Vec<String>) {
    let mut plans = Vec::new();
    let mut errors = Vec::new();

    for path in paths {
        let name = file_name_of(path);
        let new_name = if add {
            tagcore::add_tags(&name, tags, on_head)
        } else {
            tagcore::del_tags(&name, tags, on_head)
        };
        if new_name == name || new_name.trim().is_empty() {
            plans.push(RenamePlan {
                from: path.clone(),
                to_name: name.clone(),
            });
            continue;
        }

        let src = Path::new(path);
        if let Err(e) = ready_to_rename(src, &name, &new_name) {
            errors.push(e);
            continue;
        }
        plans.push(RenamePlan {
            from: path.clone(),
            to_name: new_name,
        });
    }

    (plans, errors)
}

/// 能不能改名：文件在不在、是不是只读、目标名会不会撞车
fn ready_to_rename(src: &Path, name: &str, new_name: &str) -> Result<(), String> {
    match fs::metadata(src) {
        Ok(m) if m.permissions().readonly() => return Err(format!("{name}：文件只读")),
        Ok(_) => {}
        Err(_) => return Err(format!("{name}：文件不存在或无权访问")),
    }
    match src.parent() {
        Some(dir) => {
            let target = dir.join(new_name);
            if target.exists() {
                return Err(format!("{new_name}：同名文件已存在"));
            }
        }
        None => return Err(format!("{name}：路径无效")),
    }
    Ok(())
}

pub(crate) fn apply_tags(
    paths: Vec<String>,
    tags: Vec<String>,
    add: bool,
    state: &Arc<Mutex<AppState>>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let on_head = state
        .lock()
        .map(|s| s.store.tag_on_head)
        .unwrap_or(true);

    // 标签最后会拼进文件名，Windows 文件名里这些字符非法。
    // 前端已经拦了一道，这里是兜底：真收到了也别去动文件。
    if let Some((tag, c)) = bad_tag(&tags) {
        let history = state
            .lock()
            .map(|s| history_json(&s.store))
            .unwrap_or_else(|_| json!([]));
        emit(
            proxy,
            json!({
                "type": "tagged",
                "changes": [],
                "history": history,
                "file": Value::Null,
                "text": format!("标签「{}」里有非法字符 {}，文件名不能包含它", tag, c),
                "level": "error",
            }),
        );
        return;
    }

    // 预演：只要有一个文件不能改，就整体不动
    let (plans, plan_errors) = plan_renames(&paths, &tags, add, on_head);
    let history = state
        .lock()
        .map(|s| history_json(&s.store))
        .unwrap_or_else(|_| json!([]));
    if !plan_errors.is_empty() {
        emit(
            proxy,
            json!({
                "type": "tagged",
                "changes": [],
                "history": history,
                "file": Value::Null,
                "text": format!("未改动任何文件：{}", plan_errors[0]),
                "level": "error",
            }),
        );
        return;
    }

    // 执行；中途失败就把已经改的按反序改回去
    let (changes, errors, done) = execute_plans(&plans);

    let history;
    let current;
    if let Ok(mut st) = state.lock() {
        if add && errors.is_empty() {
            st.store.bump(&tags);
        }
        let _ = st.store.save();
        if errors.is_empty() && !done.is_empty() {
            push_undo(&mut st, done.clone());
        }
        history = history_json(&st.store);
        current = changes
            .last()
            .and_then(|c| c.get(1))
            .and_then(|x| x.as_str())
            .map(file_json)
            .unwrap_or(Value::Null);
    } else {
        history = json!([]);
        current = Value::Null;
    }

    let text = if errors.is_empty() {
        format!("已更新 {} 个文件", changes.len())
    } else {
        format!("{} 个失败：{}", errors.len(), errors[0])
    };
    emit(
        proxy,
        json!({
            "type": "tagged",
            "changes": changes,
            "history": history,
            "file": current,
            "text": text,
            "level": if errors.is_empty() { "ok" } else { "error" },
        }),
    );
}

/// 撤销栈上限：留最近 20 次，够覆盖"我点错了"的场景，又不至于无限涨。
const UNDO_LIMIT: usize = 20;

fn push_undo(st: &mut AppState, batch: Vec<(String, String)>) {
    if batch.is_empty() {
        return;
    }
    st.undo.push(batch);
    while st.undo.len() > UNDO_LIMIT {
        st.undo.remove(0);
    }
}

/// 单独一次改名（详情面板里改文件名）也要进撤销栈
pub(crate) fn record_undo(state: &Arc<Mutex<AppState>>, batch: Vec<(String, String)>) {
    if let Ok(mut st) = state.lock() {
        push_undo(&mut st, batch);
    }
}

/// 撤销上一次改名：把最近一批 (原路径, 新路径) 按反序改回去。
/// 失败的那几条会原样报出来，不会悄悄吞掉。
pub(crate) fn undo_last(state: &Arc<Mutex<AppState>>, proxy: &EventLoopProxy<UserEvent>) {
    let batch = state.lock().ok().and_then(|mut st| st.undo.pop());
    let batch = match batch {
        Some(b) if !b.is_empty() => b,
        _ => {
            crate::toast(proxy, "没有可撤销的改名", "info");
            return;
        }
    };

    let mut changes: Vec<Value> = Vec::new();
    let mut failed: Vec<String> = Vec::new();
    for (old, new) in batch.iter().rev() {
        let old_name = file_name_of(old);
        match try_rename(new, &old_name) {
            Ok(back) => changes.push(json!([new, back])),
            Err(e) => failed.push(format!("{}：{}", file_name_of(new), e)),
        }
    }

    let text = if failed.is_empty() {
        format!("已撤销 {} 个文件的重命名", changes.len())
    } else {
        format!(
            "撤销 {} 个，{} 个失败：{}",
            changes.len(),
            failed.len(),
            failed[0]
        )
    };
    emit(
        proxy,
        json!({
            "type": "tagged",
            "changes": changes,
            "history": Value::Null,
            "file": Value::Null,
            "text": text,
            "level": if failed.is_empty() { "ok" } else { "error" },
        }),
    );
}

/// 把一批文件上的 `[from]` 整体换成 `[to]`。
///
/// 标签存在文件名里，所以"标签改名"本质是文本替换：位置不变，其它标签不受影响。
/// 影响范围只限当前搜索结果里带这个标签的文件——不做全盘扫描，避免误伤。
pub(crate) fn rename_tag(
    from: String,
    to: String,
    paths: Vec<String>,
    state: &Arc<Mutex<AppState>>,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let from = from.trim().to_string();
    let to = to.trim().to_string();
    if from.is_empty() || to.is_empty() || from == to {
        return;
    }
    if let Some(c) = to.chars().find(|c| BAD_TAG_CHARS.contains(c)) {
        crate::toast(proxy, &format!("新标签里有非法字符 {c}"), "error");
        return;
    }

    let needle = format!("[{from}]");
    let repl = format!("[{to}]");
    let mut plans: Vec<RenamePlan> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    for path in &paths {
        let name = file_name_of(path);
        if !name.contains(&needle) {
            continue;
        }
        let new_name = name.replace(&needle, &repl);
        if let Err(e) = ready_to_rename(Path::new(path), &name, &new_name) {
            errors.push(e);
            continue;
        }
        plans.push(RenamePlan {
            from: path.clone(),
            to_name: new_name,
        });
    }

    if !errors.is_empty() {
        emit(
            proxy,
            json!({
                "type": "tagged",
                "changes": [],
                "history": Value::Null,
                "file": Value::Null,
                "text": format!("未改动任何文件：{}", errors[0]),
                "level": "error",
            }),
        );
        return;
    }
    if plans.is_empty() {
        crate::toast(proxy, "当前结果里没有带这个标签的文件", "info");
        return;
    }

    let (changes, exec_errors, done) = execute_plans(&plans);
    let mut history = Value::Null;
    if let Ok(mut st) = state.lock() {
        if exec_errors.is_empty() {
            st.store.merge_tag(&from, &to);
            let _ = st.store.save();
            push_undo(&mut st, done);
        }
        history = history_json(&st.store);
    }

    let text = if exec_errors.is_empty() {
        format!("已把 {} 个文件的标签「{}」改为「{}」", changes.len(), from, to)
    } else {
        format!("改名失败：{}", exec_errors[0])
    };
    emit(
        proxy,
        json!({
            "type": "tagged",
            "changes": changes,
            "history": history,
            "file": Value::Null,
            "text": text,
            "level": if exec_errors.is_empty() { "ok" } else { "error" },
        }),
    );
}

pub(crate) fn rename_with_retry(from: &str, new_name: &str) -> Result<String, String> {
    let mut last = String::from("重命名失败");
    for _ in 0..3 {
        match try_rename(from, new_name) {
            Ok(p) => return Ok(p),
            Err(e) => {
                last = e;
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    Err(last)
}

fn try_rename(from: &str, new_name: &str) -> Result<String, String> {
    let src = Path::new(from);
    let dir = src.parent().ok_or_else(|| "路径无效".to_string())?;
    let target = dir.join(new_name);
    if target.as_path() == src {
        return Ok(from.to_string());
    }
    if target.exists() {
        return Err(format!("同名文件已存在：{new_name}"));
    }
    fs::rename(src, &target).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(target.to_string_lossy().to_string())
}