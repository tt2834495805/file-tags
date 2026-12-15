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
        match fs::metadata(src) {
            Ok(m) if m.permissions().readonly() => {
                errors.push(format!("{name}：文件只读"));
                continue;
            }
            Ok(_) => {}
            Err(_) => {
                errors.push(format!("{name}：文件不存在或无权访问"));
                continue;
            }
        }
        match src.parent() {
            Some(dir) => {
                let target = dir.join(&new_name);
                if target.exists() {
                    errors.push(format!("{new_name}：同名文件已存在"));
                    continue;
                }
            }
            None => {
                errors.push(format!("{name}：路径无效"));
                continue;
            }
        }
        plans.push(RenamePlan {
            from: path.clone(),
            to_name: new_name,
        });
    }

    (plans, errors)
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

    let mut changes: Vec<Value> = Vec::new();
    let mut errors: Vec<String> = Vec::new();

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
    let mut done: Vec<(String, String)> = Vec::new();
    let mut rollback_failed = 0usize;
    for plan in &plans {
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
                // 反序回滚，尽量回到操作前的状态
                for (old, new) in done.iter().rev() {
                    let old_name = file_name_of(old);
                    if try_rename(new, &old_name).is_err() {
                        rollback_failed += 1;
                    }
                }
                if rollback_failed == 0 {
                    changes.clear();
                    errors.push("已回滚，文件保持原样".to_string());
                } else {
                    errors.push(format!("回滚有 {rollback_failed} 个失败，请手工核对"));
                }
                break;
            }
        }
    }

    let history;
    let current;
    if let Ok(mut st) = state.lock() {
        if add && errors.is_empty() {
            st.store.bump(&tags);
        }
        let _ = st.store.save();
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