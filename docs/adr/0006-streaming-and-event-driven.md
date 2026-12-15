# 0006 六项性能与健壮性优化

时间：2026-12-15　状态：已采纳

## 背景

v1.0.0 之后集中处理一批"用起来别扭"的点：大目录搜索卡住界面、选中项靠 500ms 轮询、批量改名中途失败会留下半改状态、从资源管理器右键再次打开会多开一个进程、`main.rs` 与 `app.js` 都已过千行难维护、没有 CI 也没有按拼音找标签的能力。

## 决策

1. **搜索流式返回**。`everything.rs` 的 `collect` 改为收一个 `sink` 回调，每 120 条吐一批；新增 `search_stream()`，`search()` 退化成薄包装。`main.rs` 用 `static SEARCH_GEN: AtomicU64` 做代号，代号变了就停车，前端用 `search_chunk` / `search_done` 分批渲染（120ms 合并重绘），上限 20000 条并在超限时提示"已达显示上限"。
   理由：Everything 的 IPC 读取本身很快，慢的是"一次收完再一次性 DOM 渲染"。分批让首屏 450ms 内就有内容。

2. **选中项事件驱动**。新增 `shellwatch.rs`：独立带消息泵的线程跑 `SetWinEventHook(EVENT_OBJECT_FOCUS/EVENT_OBJECT_SELECTION)`，80ms 去抖，且只在前台窗口类名为 `CabinetWClass/ExploreWClass/WW_Class` 时上报。原本的 `sleep(500)` 轮询改为 `recv_timeout(2000)` 兜底。
   理由：轮询 500ms 既延迟高又白烧 CPU；事件源延迟约 100ms。保留 2s 兜底是因为钩子在某些宿主里会漏事件。

3. **批量改名预演 + 回滚**。`tagops.rs`：先 `plan_renames()` 全量预检（只读 / 不存在 / 同名冲突），任何一个不通过就一个都不动；执行中失败按逆序 `try_rename()` 回滚，全部回滚成功则清空改动并提示"已回滚，文件保持原样"。
   理由：批量操作最怕"改到一半停了"，留下用户自己也说不清的中间状态。

4. **单实例 + 路径转发**。`single.rs`：`Global\FileTagsSingleInstance` 互斥量抢坑，抢不到就按类名 `FileTagsTrayWnd` 找托盘窗，用 `WM_COPYDATA`（`dwData = "FTAG"`）把 UTF-16 路径转发过去再退出。实测二次启动 110~600ms 内退出，进程数恒为 1。
   理由：从资源管理器"打开方式"多选文件会起多个进程；每个 WebView2 建窗 1.5~2s，必须复用已在跑的实例。

5. **拆文件**。后端把改名逻辑抽到 `tagops.rs`；前端 `app.js` 按原分区注释切成 `ui/js/01-state … 07-boot`，由 `assets.rs` 用 `include_str!` 按序 `join("\n")` 后注入**同一个 script**。
   理由：拆文件是为了可读性，不是为了模块化。共用同一全局作用域可以保证零行为变化，也避免引入打包器。

6. **CI + 拼音首字母**。`tagcore::initials()` 把汉字转拼音首字母（`社保 → sb`），`history_json` 的每条从 `[tag, n]` 变成 `[tag, n, py]`，前端 `filterHistory()` 让输入框里的 token 同时匹配"标签包含"和"拼音首字母前缀"。`.github/workflows/ci.yml` 在 windows-latest 上跑 `build` + `test`，`fmt`/`clippy` 单独一个 job 且 `continue-on-error`（当前代码没过 rustfmt，先只做提示）。
   理由：中文标签打一次要切输入法，拼音首字母是低成本的检索捷径。CI 只卡构建与测试，不卡格式，避免为了过检查制造无意义 diff。

## 副作用与坑

- `.cargo/config.toml` 里原本写着 `target-dir` 与本机 `rust-lld` 路径，CI 一 clone 就编不动；已改为只在 `build.ps1` 里用环境变量传（`CARGO_TARGET_DIR` / `CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER` / `RUSTFLAGS`）。
- 前端拆分踩过一次坑：用 PowerShell 按行号切片时把 `1411..1306` 这种反序区间写错，PowerShell 会"倒着返回"而不报错，结果拼出来的脚本语法错误、整页 JS 全 undefined。校验手段：CDP 里 `new Function(document.scripts[0].textContent)` try/catch，能直接拿到 `missing ) after argument list`。
- 本机文件 mtime 会落后于 exe，cargo 误判"无需重编"。每次构建前先把 target 下产物 mtime 往前推、源码 mtime 设为当前时间。