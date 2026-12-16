# 0011 Shift 连选 / Ctrl+A、从备份恢复、托盘恢复后半透明丢失修复

日期：2026-12-16

## 决策

- **Shift 连选**：列表复选框点击统一走 `onCheckClick(e)`（`ui/js/04-events.js`）。模块级 `checkboxAnchor` 记录上一次点过的行；按住 Shift 点另一行时，在当前页切片里取两行之间的区间，按当前复选框的目标状态批量加入 / 移出 `S.multi`。`checkAll` 和 Ctrl+A 批量操作后清空锚点。
- **Ctrl+A 全选当前页**：全局 keydown 里，非简洁模式且处于文件视图时，Ctrl/Cmd+A 选中当前页全部文件；本页已全部选中时再按一次取消本页全选（避免一次性把全部结果塞进多选）。输入框聚焦时保持原生的全选文字。
- **从备份恢复 / 导入**：新增 `explorer::pick_json_file`（`GetOpenFileNameW`，过滤 `*.json`）和 `import_backup` 命令；`restore_backup` 读取 `file-tags-backup-*.json`，校验 `app == "FileTags"`，恢复 `settings`（仅 tagOnHead/tagCache/openPreview/withPath/oneLayer，不动 simpleMode/simpleMini 以免窗口形态突变）、`fixedTags`、`archivePaths`、`searchHistory`、`historyA/historyB`，写入 `store.json` 后推 `restored` 消息，前端就地刷新并触发状态提示。侧栏「工具」新增「从备份恢复」按钮。
- **托盘恢复后半透明丢失**：根因是隐藏到托盘时 tao 的 `window.set_visible(false)` 会连带清掉窗口的 `WS_EX_LAYERED` 样式（实测 `0xC0118 → 0x40118`），恢复显示后整窗不再半透明。修复：`UserEvent::ShowWindow` 里 `set_visible(true)` 后，若当前是 mini 且未启用毛玻璃采样，重新调用 `glass::set_mini(hwnd, true)` 补回 `WS_EX_LAYERED` 与 alpha=168。

## 后果

- 导入会整体覆盖固定标签、收藏路径、搜索历史与两组历史标签；改名历史里的路径来自备份，不保证在当前机器上仍然存在。
- Shift 连选只作用于当前页，跨页需要先翻页再连选。