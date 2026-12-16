# 0010 搜索历史、关键词高亮、目录自动刷新、右键菜单、标签导出

日期：2026-12-16

## 决策

- **搜索历史**：`store.json` 新增 `search_history: Vec<String>`（最新在前，最多 20 条，忽略大小写去重）。`search` 命令收到前端原样输入的 `raw` 记历史（多词查询发给 ES 的 `a|b` 只用于检索，不进历史）。前端在搜索框聚焦 / 输入时在下方弹 `.hist-pop`，点一条重搜，「清空」走 `clear_search_history`。
- **关键词高亮**：`highlight(name, q)` 改为按空白拆词逐个匹配（大小写不敏感，过滤 Everything 语法字符），合并命中区间后输出 `<b>`；多词 `报告 2025` 两段都会标出来。
- **目录自动刷新**：新增 `src/dirwatch.rs`，用 `FindFirstChangeNotificationW`（非递归）+ `WaitForMultipleObjects` 盯住前端上报的目录（`watch_dirs` 命令，最多 24 个，取当前展示结果所在目录）。任一目录有增删改 → 主线程防抖 1 秒（给 Everything 索引留时间）→ 用 `AppState.last_search` 直接重跑 `do_search`，前端收到流式结果自动刷新列表。清空搜索会停掉监听。
- **右键菜单注册**：新增 `src/regmenu.rs`，只写 HKCU：`*\shell\FileTags`（任意文件「用 FileTags 打标签」）、`Directory` 与 `Directory\Background` 的 `shell\FileTags`（「用 FileTags 搜索此文件夹」，参数 `%1` / `%V`）。用 `ctx_menu` 命令开关，状态通过 `state_json.ctxMenu` 下发。启动参数过滤从 `is_file` 放宽到 `exists`，单实例转发文件夹时 `Detected` 事件带 `dir: true`，前端直接把搜索框设为该目录并搜索。
- **标签导出 / 备份**：`export_backup` 命令弹目录选择框（`explorer::pick_folder_title`），写三份文件：`file-tags-backup-<UTC时间>.json`（设置 / 固定标签 / 收藏路径 / 搜索历史 / 两组历史标签 / 当前结果里带标签的文件）、`file-tags-tags-*.csv`（标签,次数，按次数倒序，UTF-8 BOM）、`file-tags-files-*.csv`（路径,文件名,标签）。命令行 `--export-test <dir>` 可在不开窗口的情况下验证导出。

## 后果

- 目录监听只覆盖「当前展示的结果目录」，不是全盘；搜索词换掉后会自动换成新目录列表。
- 改名会触发自动重搜：列表刷新为新文件名，当前选中项保持在旧路径（由 `tagged` 消息先做路径替换，重搜只清列表）。