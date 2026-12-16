# 0013 普通模式窗口几何记忆

日期：2026-12-16

## 决策

- `store.json` 新增字段：`win_x/win_y/win_w/win_h`（外部窗口坐标，物理像素）与 `win_max`。老存档缺省为 `None`。
- **启动还原**：在 `WindowBuilder` 上直接应用存档几何（`with_inner_size(PhysicalSize)` + `with_position` + `with_maximized`），避免先闪默认尺寸再跳。启动前用 `GetSystemMetrics(SM_*VIRTUALSCREEN)` 校验标题栏中点仍在虚拟屏幕内、尺寸在 480×360 ~ 16000×12000 之间；否则忽略存档，按默认居中。启动即简洁模式时不套用几何，改为把它记入 `normal_geom`，退出简洁模式时还原。
- **运行时跟踪**：只在非简洁模式、非最小化时跟踪。窗口移动 / 缩放（`Moved` / `Resized`）时更新 `normal_rect`；最大化只更新 "dirty" 标记并保留最大化前的矩形，落盘时再读 `is_maximized()` 写 `win_max`。
- **防抖落盘**：几何变化后设 `geom_dirty_at`，事件循环用 `ControlFlow::WaitUntil` 定 800ms 闹钟，`NewEvents(StartCause::ResumeTimeReached)` 里安静超过 750ms 才写 `store.json`，避免拖拽时每帧写盘。退出（`UserEvent::Exit`）时若还有未落盘的几何立即补写。
- 修过一个事件循环细节：回调开头不能再无条件把 `control_flow` 置为 `Wait`，否则随后到达的 `AboutToWait` 回调会覆盖掉臂里设置的 `WaitUntil`，导致定时落盘永不触发；改为在开头按 `geom_dirty_at` 统一计算。

## 后果

- 换显示器 / 拔掉副屏后旧坐标可能失效，由 `geom_on_screen` 兜底回到默认窗口。
- 简洁模式与 mini 形态不写几何，不会污染普通模式的位置大小。