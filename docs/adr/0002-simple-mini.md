# ADR 0002：简洁模式的 mini 形态用「透明窗口 + 前端量高」

- 状态：已采纳
- 日期：2026-12-12

## 背景

简洁模式加了一个 mini 形态：只留文件名、打标签输入框、固定标签和最后用过的两排历史标签，窗口高度刚好包住这些内容，整块半透明，好让人把它钉在屏幕角落一边看图一边打标签。

这里有两个绕不开的问题：

1. 窗口必须比常规的 392×720 矮很多（约 280），而 `with_min_inner_size` 原来卡在 560，且内容行数会随文件名换行、历史标签条数变化。
2. 想透出桌面，窗口必须是 transparent 的；一旦透明，没画东西的地方就是全透明，界面的圆角和玻璃质感得自己用 CSS 补。

## 决策

- 窗口改为 `with_transparent(true)`，WebView2 也 `with_transparent(true)`；`min_inner_size` 降到 300×180，让 mini 高度能立起来。
- 尺寸交给前端算：mini 下 `.simple` 是 `height: auto`，JS 量 `标题栏高 + .simple 内容高` 后通过 IPC `simple_height` 报给 Rust，Rust 只改高度、宽度固定 392。因为 `.simple` 不再依赖窗口高度，不会出现「量高→改窗→再量高」的循环。
- 半透明靠 CSS：`body.simple-mini .app { background: rgba(255,255,255,.84); border-radius: 14px }`，窗口本身保持透明。80% 左右的白既能透出桌面，又不至于把人名和标签看糊。
- mini 状态存进 `store.json` 的 `simple_mini`（`#[serde(default)]`，老存档缺字段也安全），下次进简洁模式自动回到 mini。

## 后果

- Windows 上必须保证 WebView2 的默认背景色是透明的，否则整块会是白板；实测 `wry 0.58` 的 `with_transparent` 已经处理，圆角外能透出桌面。
- 内容一变化（换文件、标签增删）就要重新量高度，所以 `renderSimple()` 末尾挂了一次 `requestAnimationFrame(syncMiniHeight)`；高度没变时用缓存值短路，避免窗口跟着抖。
- 退出 mini 时把高度报回 720，退出简洁模式则交给后端按「进入前几何」还原，前端不要抢着发尺寸，否则会和几何恢复打架。