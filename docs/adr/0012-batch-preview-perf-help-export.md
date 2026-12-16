# 0012 批量操作条、预览增强、列表性能、快捷键帮助、导出导入增强

日期：2026-12-16

## 决策

- **批量操作条**：`batchBar` 固定在筛选条下方、列表卡片外（切换标签视图不会丢）。多选后显示已选数量、所有选中文件共有的标签（`data-bb-del` 一点从全部选中文件移除）、批量加标签输入框（空格/逗号分隔）、清空标签、取消选择。后端新增 `del_tag_many` 命令，内部复用 `tagops::apply_tags(paths, tags, false)`，仍可 Ctrl+Z 撤销。
- **列表性能**：
  - `visibleFiles()` 按输入签名（`filesRev` + 筛选/搜索词/排序等）缓存，一次 `render()` 里多次调用只算一次；凡修改 `S.files` 的地方统一调用 `bumpFiles()`。
  - `renderRows()` 计算「路径 + 标签 + 查询词」签名，未变化时只走 `patchRowStates()` 同步当前行与勾选状态，不再整表重建 innerHTML。
  - `renderDetail()` 的固定标签、字母排、历史标签各自按签名缓存 innerHTML，勾选行时不再重建几百个历史标签 chip；`S.tags` 变化统一走 `bumpTags()`。
  - 顺带修正：新搜索结果不再于消息处理器里清空多选/翻页（改由显式 `doSearch()` 负责），目录监听触发的自动重搜只剔除已不存在的勾选项，批量打标签后选择不会立刻被自动刷新冲掉。
- **预览面板增强**：
  - 详情面板左侧新增拖拽条 `splitCol`（`--detail-w`），预览块底部新增拖拽条 `pvResize`（`--pv-h`），尺寸经 `ui_set` 存进 `store.json`（WebView 自定义协议下 `localStorage` 不可用，实测 SecurityError）。
  - `preview_json` 已有的 `kind: "text"` 现在真正渲染：txt/代码用等宽 `<pre>`，md 用白名单极简 Markdown 渲染（标题、粗斜体、行内代码、代码块、列表、引用、分隔线、http 链接）；点击放大查看层同样支持文本/ Markdown（`#viewText`）。媒体服务 `/file` 响应加 `Access-Control-Allow-Origin: *` 以允许页面 `fetch` 文本。
  - 视频记住音量/静音与各文件上次播放位置（`video_vol`/`video_mute`/`video_pos`，上限 300 条）：`>3s` 记下，暂停/每秒 timeupdate 保存，播完清除；原生可播与已转好成品在 `loadedmetadata` 后跳回上次位置（距结尾不足 3 秒或视频 15% 则从头），兜底转码流直接从上次位置起转。
- **快捷键帮助面板**：标题栏新增 `?` 按钮与全局 `?` 键打开 `#helpModal`，列出列表/标签/预览/简洁模式快捷键；Esc 或点遮罩关闭。
- **导出 / 导入增强**：
  - 导出弹层选择「完整备份」或「导出当前筛选结果 CSV」（`export_backup` 增加 `mode: "filtered"`，写 `file-tags-filtered-<UTC>.csv`：路径、文件名、标签、大小、修改时间 UTC，含未打标签文件）。
  - 导入弹层选择「覆盖恢复」或「合并导入」（`import_backup` 增加 `mode`；合并保留当前设置，固定标签/收藏路径/搜索历史取并集，`historyA/historyB` 次数相加）。
  - CLI 排障参数新增 `--export-filtered-test <dir>`，`--import-test <json> [merge]`。

## 后果

- 面板尺寸与视频播放偏好写入 `store.json`，老存档无这些字段时按默认值（0 / 1 / false）读取。
- 文本预览缓存 `S.tcache` 内存级，文件内容变化后需重新选中或重启生效。