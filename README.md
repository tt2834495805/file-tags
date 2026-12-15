<div align="center">

<img src="docs/icon.svg" width="110" alt="FileTags" />

# FileTags

**标签写进文件名，而不是数据库。**

一个 9 MB 的 Windows 本地文件标签管理器：Rust + 系统 WebView2，
没有 Electron、没有索引库、没有后台服务。

<p>
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable%20gnu-dea584?logo=rust&logoColor=white" />
  <img alt="wry" src="https://img.shields.io/badge/wry-0.58-7c5cfc" />
  <img alt="Windows" src="https://img.shields.io/badge/Windows%2010%2F11-x64-0078d4?logo=windows&logoColor=white" />
  <img alt="size" src="https://img.shields.io/badge/exe-9.5%20MB-22c55e" />
  <img alt="license" src="https://img.shields.io/badge/license-GPL--3.0-blue" />
</p>

<img src="docs/ui-files.png" width="880" alt="界面" />

</div>

---

## 为什么是文件名

绝大多数标签工具把标签存进数据库或 sidecar 文件：换台机器、换个软件、重装系统，
标签就和文件走散了。FileTags 反过来——**标签就是文件名的一部分**：

```
notes.md            →  notes [待整理].md
report-final.pdf    →  report-final [客户 2026].pdf
```

- 资源管理器、Everything、微信、邮件附件，任何地方都能直接看见标签
- 复制、压缩、上传网盘，标签跟着走，不会丢
- 卸载本程序也不影响任何文件
- 想撤销？把方括号删掉即可，程序不依赖任何隐藏状态

## 能做什么

| | |
| --- | --- |
| **Everything 驱动搜索** | 直接调用 `es.exe`，全盘毫秒级；支持 Everything 语法、路径下搜索、只搜一层 |
| **跟着资源管理器走** | 500 ms 轮询 Shell COM，在资源管理器里选中文件，右边面板立刻就是它，回车即打标签 |
| **第三方文件管理器** | Arke 用 `WM_COPYDATA` 官方 IPC 读取当前路径与选中项，谁在前台就跟谁 |
| **内置预览** | 图片、文本、视频就地预览；视频走本地 HTTP 服务（支持 Range），可拖动进度条 |
| **简洁模式 + mini** | 392 px 窄条、置顶、贴内容高度、半透明——一边看资料一边打标签 |
| **关闭即缩托盘** | 叉掉窗口不等于退出，监听继续跑；托盘单击唤回，右键退出 |
| **单实例** | 资源管理器里连点十次"打开"，也只会有一个进程、一个窗口 |
| **全部本地** | 不发一个请求，不收集任何数据，存档只有 `store.json` 一个文件 |

<div align="center">
<img src="docs/ui-detail.png" width="880" alt="详情与预览" />
</div>

## 上手

1. 到 [Releases](../../releases) 下载 `FileTags-win64.zip`，解压到任意目录
2. 双击 `file-tags.exe`（Win11 自带 WebView2；Win10 需要装一次
   [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)）
3. 让 Everything 在后台运行，侧栏显示「已连接」即可全盘搜索

压缩包里的四个文件各有各的用：`file-tags.exe` 主程序、`WebView2Loader.dll`
加载器、`es.exe` Everything 命令行、`ffmpeg.exe` 少数浏览器吃不下的视频格式转码。

> 视频缓存写在 exe 同级的 `cache\`，退出时自动清空，不留垃圾。

## 交互速查

| 操作 | 效果 |
| --- | --- |
| 输入标签后 **回车** | 追加到文件名，标签前置 / 后置可切换 |
| **空格** 或 **逗号** | 分隔多个标签 |
| 点历史标签 | 直接回填输入框（简洁模式下回填即改文件名） |
| 点收藏路径行 | 立刻以该路径为根搜索 |
| `Ctrl` + 点选 | 多选批量打标签 |
| 右键菜单 | 在资源管理器中定位、用系统程序打开、移除标签 |

## 架构

```mermaid
flowchart LR
  subgraph UI["WebView2（原生 HTML/CSS/JS，编译进 exe）"]
    A["列表 / 详情 / 简洁模式"]
  end
  subgraph Core["Rust 主进程（tao + wry）"]
    B["main.rs<br/>事件循环 · IPC 调度"]
    C["tagcore.rs<br/>标签解析与重命名"]
    D["everything.rs<br/>es.exe 封装"]
    E["explorer.rs<br/>Shell COM 选中项"]
    F["arke.rs<br/>WM_COPYDATA IPC"]
    G["media.rs<br/>本地 HTTP 预览"]
    H["store.rs<br/>store.json"]
    I["tray.rs / glass.rs / single.rs<br/>托盘 · 半透明 · 单实例"]
  end
  A <-->|"window.ipc.postMessage / __ft_receive"| B
  B --> C & D & E & F & G & H & I
```

前端资源用 `include_str!` 编进二进制，所以没有 `node_modules`、没有打包步骤，
`cargo build` 出来的 exe 就是完整程序。

## 技术选型

| 层 | 选型 | 为什么 |
| --- | --- | --- |
| 窗口 / 事件循环 | `tao 0.38` | 无边框窗口 + 自绘标题栏，跨平台事件模型够用 |
| WebView | `wry 0.58` | 复用系统 WebView2，不打包 Chromium，安装包小一个数量级 |
| 前端 | 原生 HTML / CSS / JS | 无构建链，改样式就是改文件，`cargo build` 一次到位 |
| 系统集成 | `windows 0.101` | Shell COM、托盘、分层窗口、剪贴板全部裸调 Win32 |
| 解析 / 存储 | `regex` `serde_json` `pinyin` | 标签语法、存档、拼音首字母分组 |

Electron 版同样功能要 120 MB 起步、冷启动 3 s 以上；这里 exe 9.5 MB，
冷启动的主要耗时是 WebView2 建窗（约 1.5 s），Rust 侧初始化只要 30 ms。

## 自己编译

需要 Rust（`stable-x86_64-pc-windows-gnu`，本机没装 MSVC），以及
`dlltool.exe`（windows crate 的 raw-dylib 在 mingw 下要用它生成导入库）。

```powershell
.\build.ps1     # cargo build --release + 回填 exe 图标资源 + 拷贝运行期依赖
.\run.ps1       # 启动
```

构建脚本默认从 `D:\000\dev\envi` 取工具链，换机器的话改 `build.ps1` 顶部的
`$envi` 即可。仓库里已带 `es.exe` 与 `WebView2Loader.dll`（都是几百 KB 的运行期依赖），
`ffmpeg.exe` 请自行放到 exe 同级。

## 设计取舍（ADR）

踩过的坑都留了档，避免下一次重新踩：

- [0001 · exe 图标资源](docs/adr/0001-exe-icon-resource.md)
- [0002 · 简洁模式与 mini 形态](docs/adr/0002-simple-mini.md)
- [0003 · Arke 官方 IPC 取代 UI Automation](docs/adr/0003-arke-api.md)
- [0004 · 托盘与整窗半透明](docs/adr/0004-tray-and-layered-alpha.md)
- [0005 · 单实例](docs/adr/0005-single-instance.md)

其中两条值得单独说：

**半透明为什么是整窗，而不是"底板透、按钮实心"。** WebView2 的 windowed 宿主
swapchain 恒不透明，逐像素 alpha 出不来（Mica/Acrylic、色键、no-redirection 都试过）。
现在的做法是 `WS_EX_LAYERED` + `SetLayeredWindowAttributes` 对整窗做统一 alpha，
控件靠纯白底 + 描边撑轮廓。也做过"截背后画面 + 模糊"的假毛玻璃，观感接近，
但背后的文字糊成一片，和"边看边打标签"直接冲突，已默认关闭。

**单实例为什么要抢互斥量。** 右键"打开"每点一次起一个进程，WebView2 每次建窗
1~2 s，于是表现为"开了好几个、每个都慢"。现在后启动的进程发一条
`RegisterWindowMessageW("FileTagsActivate")` 给已有实例的托盘窗口，然后 100 ms 内退出。

## 已知限制

- 搜索依赖 Everything 在运行；没开时侧栏显示「未连接」，只能靠监听逐条打标签
- 命中量超过 4000 条会截断显示（标题标注「已达上限」）
- 「只搜一层」依赖 `es.exe` 的 `-parent`，老版本 es 会返回空并自动回退全盘
- Arke 依赖其自身的无障碍（AccessKit）开关
- 没有代码签名，SmartScreen 首次运行会拦一下；没有安装包，解压即用

## 许可

GPL-3.0。用得上就拿去改，改完也请开源。