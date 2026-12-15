# 单实例：重复启动只唤起已有窗口

日期：2026-12-15

## 问题

资源管理器右键「打开方式 / 打开」每点一次就起一个进程。WebView2 建窗要
1~2 秒，于是表现为「开了好几个窗口，每个都很慢」，缩到托盘后也一样。

## 做法

`src/single.rs`，在 `main()` 最开头、任何初始化之前执行：

1. `CreateMutexW(None, true, "Global\\FileTagsSingleInstance")`，
   句柄存进 `static mut` 活到进程结束；`GetLastError()==ERROR_ALREADY_EXISTS`
   说明已有实例。
2. 已有实例时：`EnumWindows` 按类名 `FileTagsTrayWnd` 找到托盘窗口，
   `PostMessageW` 一个 `RegisterWindowMessageW("FileTagsActivate")` 消息，
   然后 `return` 直接退出。
3. 托盘线程的 wndproc 里比对这个消息号，命中就
   `proxy.send_event(UserEvent::ShowWindow)`，走既有的「隐藏→恢复+置前」路径。

消息号用 `RegisterWindowMessageW` 而不是自定 `WM_USER`，因为它是系统级
atom：两个进程用同一字符串注册会得到同一个值，跨进程投递才成立。
（`WM_USER` 只在单个窗口类内部有意义，被系统消息占用时还会撞车。）

## 实测

| 场景 | 结果 |
| --- | --- |
| 已有实例时再次启动 | 进程 110~235ms 退出，进程数保持 1 |
| 先关窗缩托盘，再右键打开 | 主窗口恢复可见并置前 |
| 首次启动 | 仍然 ~2s，瓶颈是 WebView2 建窗，与本改动无关 |

## 注意

- 互斥量名字带 `Global\`，同一台机器同一用户下才互斥；如果以后要支持多用户
  同时开，需要改成 `Local\` 或以 SID 后缀区分。
- 拿不到互斥量时选择放行（宁可多开也不要挡住用户），只在日志里体现。
- 首次启动的 2 秒无法靠单实例消除；要再快只能换掉 WebView2 宿主，
  代价是整个前端重写，暂不做。