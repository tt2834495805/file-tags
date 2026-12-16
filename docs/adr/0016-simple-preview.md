# 0016 简洁模式内置预览

日期：2026-12-16

## 背景

简洁模式此前只有文件名、标签输入与标签列表，看图片/文本/视频仍要切回普通模式或打开系统程序。目标是简洁模式里也能直接预览，且不挤压打标签的操作区。

## 实现

- `store.simple_preview: bool` 默认 `true`，通过 `settings_json.simplePreview` 下发、`set` 命令 `simplePreview` 持久化；简洁模式标题栏 `#smPvToggle` 切换显隐，关闭时状态变淡。
- `ui/index.html` 在 `#smFile` 下新增 `#smPreview`；`ui/app.css` 定义 `.sm-pv` 固定高度 168px，图片/文本/视频共用同一容器，空态与加载态也占同样高度。
- `renderSimplePreview()`（`ui/js/03-render.js`）按当前文件 `preview.kind` 渲染：图片直接展示；文本/md 复用 `ensureText` + `renderMarkdown`（截断 8000 字符）；视频显示缩略图/首帧 + ▶ 与「点击播放」。
- 视频点击后通过 `pvBox()` 把内嵌播放（含边转边播、进度条、自绘控制条）挂到 `#smPreview`，与普通模式共用 `playInline` / `jumpTo` / `stopInline`；`05-ipc.js` 的 `videoState` / `videoThumb` 在简洁模式下也作用到 `#smPreview`。
- 播放中打标签导致改名（`[标签]xxx`）时，按去掉前置标签后的文件名判定为同一文件，保持播放不打断；切换到其他文件时 `stopInline()` 后自动渲染新文件预览。
- 简洁模式 `#smInput` 聚焦时也支持 ↑/↓ 在当前结果里切换文件，预览自动跟随。
- 切换文件时预览区尺寸稳定：`.sm-pv` 固定 168px 且 `box-sizing: border-box`；简洁模式文件名区固定 64px；`.simple` 使用 `scrollbar-gutter: stable`，避免滚动条出现/消失导致宽度抖动。
- 普通模式预览开启时同样保持固定占位：文件无内置预览或 `preview` 尚未返回时显示同高提示（`正在加载预览…` / `这个文件没有内置预览`），不再隐藏 `#preview` 造成高度塌陷；`--pv-h` 高度不变。
- 新增 `store.simple_autoplay: bool`（默认 `true`），对应 `settings_json.simpleAutoplay` 与 `set` 的 `simpleAutoplay`；简洁模式标题栏新增 `#smAuto` 按钮切换。开启时切换到视频文件自动在 `#smPreview` 内起播（默认开启），关闭时只显示封面 + ▶；手动点 × 停止同一文件后不会立刻自动重播，切到其他视频仍会按开关自动播放。
- 文件详情顶部原三个滑块改为一行文字开关：`标签前置 | 标签暂存 | 开启预览 | 自动播放`，每项文字后带小圆点（开=绿点、关=灰点），点击切换并持久化；`自动播放` 与简洁模式共用 `simpleAutoplay`，普通模式和简洁模式切换视频都会自动内嵌起播（手动停止当前文件后不立刻重播，切到别的视频仍会按开关自动播放）。后续视觉调整：开关改为独立胶囊 chip（开启=淡紫底/描边+紫字、关闭=无底灰字，带悬停反馈），`|` 改为 1px 竖线分隔；详情头部右侧三个图标按钮去掉常驻边框，悬停才显示底色。
- mini 形态下 `#smPvToggle` / `#smAuto` 与 `.sm-pv` 隐藏，不占高度，窗口仍按内容贴边。

## 验证

实机 CDP 验证：图片 / 文本 / 视频三类文件切换时 `#smPreview` 位置与尺寸完全一致（同一 rect）；普通模式文本 / 不可预览文件（占位提示）/ 图片切换时 `#preview` 的 rect 完全一致；输入框聚焦按 ↑/↓ 切换文件自动出预览；切换至视频文件时按默认设置自动内嵌起播（`mode=playing`、进度前进、自绘控制条）；关闭 `#smAuto` 后切到视频只显示封面不自动播，重新打开立即起播；播放中打标签改名不中断；mini 下预览隐藏；显隐开关状态写入 `store.json` 并回读一致。