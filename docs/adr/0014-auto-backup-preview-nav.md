# 0014 自动备份与放大预览左右翻看

日期：2026-12-16

## 自动备份

- `store.json` 新增：`auto_backup_dir`（空 = 关闭）、`auto_backup_last`（最近一次 UTC 时间戳，展示与按天判断用）、`auto_backup_ts`（Unix 秒，退出时 10 分钟防抖）。
- 备份格式与完整导出的 JSON 相同（`app: "FileTags"`、settings / fixedTags / archivePaths / searchHistory / historyA / historyB），可直接在「从备份恢复」里选它恢复；自动备份不写 CSV。
- 触发时机：
  - 启动时后台线程：开了目录且 `auto_backup_last` 不是今天的本地日期（`GetLocalTime`）→ 写一份，不阻塞窗口显示。
  - 退出程序（托盘「退出」）时：再写一份，但 10 分钟内刚备过就跳过，避免反复开关程序刷一堆文件。
  - 导出弹层里的「立即备份」按钮：强制写一份。
- 写入：`<目录>/file-tags-auto-<UTC 时间戳>.json`，同秒多次备份自动加 `-1/-2…` 后缀；先写 `.tmp` 再 rename；只清理自己生成的 `file-tags-auto-*.json`，按文件名倒序保留最近 10 份，不碰用户的手动备份。
- 入口在「导出 / 备份」弹层底部：选择 / 更换目录、立即备份、关闭自动备份；状态显示目录、最近备份时间（UTC）与保留份数。
- IPC：`auto_backup_set`（可带 `dir`，不带则弹目录选择框）、`auto_backup_now`、`auto_backup_off`；状态里新增 `backup: {dir, keep, last}`，变更后广播 `{type:"backup"}`。
- `Cargo.toml` 的 windows crate 增加 `Win32_System_SystemInformation` feature（用于 `GetLocalTime` 取本地日期）。

## 放大预览左右翻看

- 放大预览层头部新增 `←` / `→` 按钮与序号（如 `2 / 4`），底部提示补充快捷键说明；快捷键 `←` / `→` 在预览层打开时由捕获阶段监听器拦截并切换文件，不再移动背后列表选中行，`Esc` 仍然关闭。
- 可翻看集合 = 当前可见结果（`visibleFiles()`）中能内置放大预览的图片 / 文本文件，跳过视频和不能预览的文件；判断按后缀 + 大小（文本 >3MB 跳过），与后端 `preview_json` 规则一致，因为搜索结果项本身不带 `preview` 字段。
- 切换流程：先 `closeView()` → `setCurrentFile(next)`（更新选中、同步分页、滚动到行）→ 记 `pendingViewOpen`，等 `select` 返回带 `preview` 的完整文件信息后由 `05-ipc.js` 的 `file` 消息分支重新 `openView()`，预览层保持打开不闪退。