# 0003 用 Arke 官方接口替代 UI Automation 抓取

## 背景

监听循环原本用 UI Automation 读 Arke：枚举所有可见顶层窗口 → `ElementFromHandle` →
按 `ListItem` 控件类型 `FindAll` → 逐项 `GetCurrentPatternAs(SelectionItemPattern)` 判断是否选中，
再靠地址栏面包屑拼目录（折叠时用 Everything 反查），列表项名字还要用 `rsplitn(4, ", ")` 切掉类型/大小/时间。

实测（Arke 0.13.0，`FT_DEBUG` 日志）：

- 抓到 67 个 `ListItem`，**每一个都拿不到 `SelectionItem` 模式**，函数返回 `None`。
  Arke 是 Rust + GPUI 自绘界面，UIA 只挂了空壳，没有暴露选中状态。
- 单次抓取端到端 326–826 ms（平均 425 ms）；配合 500 ms 的 `sleep`，真实周期接近 0.9 s。

Arke 本身提供官方集成接口（仓库 `Koimsurai/Arke` 的 `docs/integration.md`，版本 1）：
命令 `state` 直接返回每个窗口 / 标签 / 窗格的目录与选中项，**选中项就是完整路径**。

## 决定

`src/arke.rs` 通过 `WM_COPYDATA`（`dwData = 0x454B5241`，窗口类 `ArkeWindow`）发
`{"v":1,"cmd":"state"}`，取代 `src/explorer.rs` 里整套 UI Automation 与 `main.rs` 的 `join_arke`。

- 收信：本进程在独立线程上建一个永不显示的窗口常驻泵消息（`FileTagsArkeRecv`）。
- 发信：请求方 `SendMessageTimeoutW(..., SMTO_ABORTIFHUNG | SMTO_BLOCK, 600ms)`。
  发送线程与泵消息线程**必须不是同一个**，否则双方互相等待会卡死到超时。
- 选哪一格：窗口 → 标签 → 窗格，每层优先 `active: true`，没有就按顺序退化成第一个；
  取第一个 `selection` 非空的窗格。

## 结果

- 稳态每次轮询 **2–3 ms**（首次含建窗 139 ms，`--api` 冷启 21 ms），比 UIA 快两个数量级。
- 选中项直接是全路径，Everything 反查那条路（会误命中同名目录）整段删除。
- 依赖面变小：不再依赖 Arke 的 UI 树结构，`Win32_UI_Accessibility` 特性也可以去掉。

## 代价与已知边界

- 常驻一个消息泵线程；收信箱只在进程内，不外发。
- 仍是被动轮询（接口没有事件订阅），间隔沿用 500 ms。
- Arke 收回托盘（没有 `ArkeWindow`）时 `FindWindowW` 失败，`pick()` 返回 `None`，属于正常空态。
- 多选上千项时 `state` 回包可达 MB 级，且是 Arke 在它自己的窗口线程上算的；必要时可加
  `"selection": false` 只取目录，目前未用。

## 备选方案（未采用）

- `arke.exe --api '<json>'`：每次轮询都 `CreateProcess` 一个 54 MB 的 GUI 程序当瘦客户端，
  实测 96–167 ms/次；每秒两次太浪费，仅保留作命令行排障。
- 继续用 UI Automation：读不到选中状态，已被实测否掉。
