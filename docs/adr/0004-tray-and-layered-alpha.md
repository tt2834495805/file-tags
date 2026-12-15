# 关闭缩托盘与 mini 整窗半透明

日期：2026-12-15

## 背景

两个诉求：

1. 点关闭按钮不要退出，缩到系统托盘，监听继续跑；托盘单击恢复、右键菜单退出。
2. mini 形态要能半透明，边看背后的文件/代码边打标签。

## 托盘：原生 Shell_NotifyIcon

不引第三方托盘 crate。新增 `src/tray.rs`：独立线程建隐藏窗口
（类 `FileTagsTrayWnd`），`Shell_NotifyIconW(NIM_ADD)` 挂图标，
图标直接用 exe 资源里的 RT_GROUP_ICON id=1。

- 左键 / 双击：`EventLoopProxy` 发 `UserEvent::ShowWindow`，主循环
  `set_visible(true)` + `ShowWindow(SW_RESTORE)` + `SetForegroundWindow`。
- 右键：`TrackPopupMenu` 弹「显示 / 退出」，退出走 `UserEvent::Exit`，
  那里才 `video::clear()` 并退出事件循环；`LoopDestroyed` 再兜底清一次。
- `CloseRequested` 和标题栏 X（`Window_("close")`）统一改成隐藏窗口，
  首次隐藏用 `NIM_MODIFY + NIF_INFO` 弹一次气泡提示。

注意：托盘窗口必须有自己的消息泵线程，不能借用 tao 主线程之外的
`SendMessage` 阻塞模型；这与 `src/arke.rs` 的收信窗口是同一套写法。

## 半透明：LWA_ALPHA 整窗混合（推翻 ADR-0002 的悲观结论）

ADR-0002 曾记录「WebView2 无法透出桌面」。当时验证失败的是**逐像素 alpha**
路线：tao transparent + DWM 空 blur、`SetWindowCompositionAttribute` 亚克力、
`WS_EX_LAYERED` + color key、`WS_EX_NOREDIRECTIONBITMAP` + 全透明 CSS。
这些都会被 WebView2 的 DirectComposition 白底合成盖住。

本次实测发现漏掉的组合：

```
SetWindowLongW(hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED);
SetLayeredWindowAttributes(hwnd, 0, 185, LWA_ALPHA);
```

`LWA_ALPHA` 是 DWM 对**顶层窗口最终合成结果**做 uniform alpha，
WebView2 子窗口也在其中，因此能透出背后窗口（alpha=160/185/200 均截图确认）。
代价是窗口内所有内容一起变淡，所以只在 mini 形态开启；普通简洁窗和主窗口
保持 255。退出简洁模式时 tao 调整几何/样式可能移除 layered 位，
`SetLayeredWindowAttributes` 会返回失败，这是无害的——窗口本就该回到不透明。

### 不能「底板透、标签按钮完全实心」

`LWA_ALPHA` 是整窗乘法透明度，CSS 无法让某个子元素绕过它：实测在
`alpha=255` 下把 `.app` 改成 `rgba(255,255,255,.1)`、控件强制白底，
WebView2 自身的不透明基底仍在，桌面透不出来；而 `alpha<255` 时连白底控件
一起被乘淡。

## 采样毛玻璃（`src/backdrop.rs`，默认关闭）

> 现状：`backdrop::ENABLED = false`。实测毛玻璃虽然「底板透、控件实心」，
> 但底图是 1/6 缩放的**静态快照 + 模糊**，背后的正文完全不可读，
> 与「边看边打标签」的产品目的冲突。可读性只有真透视（`LWA_ALPHA`）能给，
> 所以默认回到整窗 alpha=168，毛玻璃链路保留待用。

同类软件的做法分两类，共同点是**都需要渲染器输出逐像素 alpha**：

- 系统材质：Windows 11 Mica/Acrylic（设置、资源管理器、终端、WinUI3 应用）、
  macOS `NSVisualEffectView`（Raycast、Alfred）。OS 负责采样+模糊，应用只挖孔；
  渲染器是 Composition / Cocoa，能出逐像素 alpha。
- 自绘：截图背后画面自己模糊（`electron-acrylic-window` 之外的很多
  Electron 小工具、Rainmeter 皮肤、部分 Spotify 版本）。

WebView2 的 windowed 宿主 swapchain 恒不透明（`DefaultBackgroundColor` 设 0
alpha 也只在页面内部生效），所以第一条路对 wry 关闭；本机也不能为了这个
换 Tauri/egui 重写。于是走第二条：

1. `backdrop::grab` 用 GDI `StretchBlt` 把窗口矩形按 1/6 缩采样进 DIB，
   手写 32bpp BMP 头，base64 成 `data:image/bmp`（几十 KB，无需图像库）。
2. 采样期间对窗口设 `WDA_EXCLUDEFROMCAPTURE`，否则采到的是自己，套娃。
3. 前端 `#frost` 铺满 `.app`，`filter: blur(16px)` 做模糊，上面再压一层
   `rgba(255,255,255,.58)` 薄雾；控件全部纯白底 + 描边 + 轻投影，保持实心。
4. mini 开关、窗口移动（去抖 140ms）、高度变化、托盘恢复、页面就绪都会触发
   重采；采样失败（`Frost(None)`）自动退回 `LWA_ALPHA=185`。

代价与注意：底板是采样快照，拖窗过程中会滞后约一个去抖周期；mini 期间
窗口对截屏/录屏隐身（`WDA_EXCLUDEFROMCAPTURE` 的副作用），退出 mini 会还原。

状态来源：后端维护 `simple_active` / `mini_active`，在启动恢复、
`UserEvent::Simple`、`UserEvent::Mini`（IPC `simple_mini`）三处调用
`glass::set_mini`。

## 验证

`docs/verify-tray-alpha.ps1`：

- `WM_CLOSE` 后进程存活且主窗不可见；
- 给托盘窗发 `WM_TRAY + WM_LBUTTONUP` 后主窗恢复可见；
- mini 开启后 `WS_EX_LAYERED` 置位、alpha=200；
- 托盘菜单 `WM_COMMAND ID_EXIT` 后进程真正退出。

自动化截图时 `SetForegroundWindow` 可能因前台锁失败，导致截到的是遮挡窗口；
用 `AttachThreadInput` 附加前台线程后再置前即可。`PrintWindow` 可绕过遮挡
直接抓窗口自身表面，但它反映的是窗口内容、不反映 layered 混合效果。
