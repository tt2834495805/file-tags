<div align="center">

<img src="docs/icon.svg" width="100" alt="FileTags" />

# FileTags

**标签写进文件名，而不是数据库。**

9.5 MB 的 Windows 本地文件标签管理器 · Rust + 系统 WebView2
没有 Electron，没有索引库，没有后台服务。

<p>
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable%20gnu-dea584?logo=rust&logoColor=white" />
  <img alt="Windows" src="https://img.shields.io/badge/Windows%2010%2F11-x64-0078d4?logo=windows&logoColor=white" />
  <img alt="size" src="https://img.shields.io/badge/exe-9.5%20MB-22c55e" />
  <img alt="license" src="https://img.shields.io/badge/license-GPL--3.0-blue" />
</p>

<img src="docs/ui-files.png" width="880" alt="界面" />

</div>

## 标签跟着文件走

```
notes.md          →  notes [待整理].md
report-final.pdf  →  report-final [客户 2026].pdf
```

标签是文件名的一部分，所以在资源管理器、Everything、网盘、邮件附件里都看得见；
复制、压缩、换机器都不会丢，卸载本程序也不影响任何文件。想撤销，把方括号删掉就行。

## 功能

- **Everything 搜索** —— 全盘毫秒级，支持 Everything 语法、路径下搜索、只搜一层
- **跟着选中项走** —— 资源管理器里选文件，右侧立刻是它，回车即打标签；也支持 Arke
- **内置预览** —— 图片、文本、视频就地看，可拖进度条
- **简洁模式 / mini** —— 392 px 置顶窄条、贴内容高度、半透明，边看资料边打标签
- **关窗缩托盘** —— 监听继续跑，托盘唤回；重复启动只唤起已有窗口

<div align="center">
<img src="docs/ui-detail.png" width="880" alt="详情与预览" />
</div>

## 上手

到 [Releases](../../releases) 下载 `FileTags-win64.zip`，解压双击即可，无需安装。

需要 Everything 在后台运行（提供搜索），Win10 另需装一次
[WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)，Win11 自带。

## 更多

- 设计取舍与踩坑记录：[docs/adr](docs/adr)
- 编译：`.\build.ps1`（Rust gnu 工具链 + `dlltool`，详见脚本内注释）

## 许可

GPL-3.0