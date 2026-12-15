# 0001 exe 图标资源不用 windres，改手写 COFF 段

## 背景

需要让 `file-tags.exe` 在资源管理器、快捷方式里显示自定义图标，也就是往 PE 里塞 `.rsrc` 资源节（RT_ICON + RT_GROUP_ICON）。

常规做法是 `windres app.rc -o app_res.o` 或 `rc.exe`。本机工具链是 `stable-x86_64-pc-windows-gnu`：

- `windres.exe` 存在，但它调 `gcc` 做预处理，本机没装 gcc，直接失败；
- 补 DLL 之后仍缺 gcc，另一条路 `clang --target=x86_64-w64-windows-gnu` 同样要 gcc 生态；
- 系统里没有 `rc.exe`、`cvtres.exe`、`llvm-rc.exe`；
- 装 MSVC 工具链只为编一个资源节，代价远大于收益。

## 决策

`build.rs` 在编译期读 `docs/file-tags.ico`，自己拼出 COFF 目标文件：

1. `parse_ico` 拆出每一帧 PNG 数据；
2. `build_tree` 按「类型 → 名称 → 语言 → IMAGE_RESOURCE_DATA_ENTRY」三层建目录树（类型 3 = RT_ICON 每个帧一条，类型 14 = RT_GROUP_ICON 一条），数据区跟在目录树后面，4 字节对齐；
3. `wrap_coff` 包成 60 字节 COFF 文件头 + 单个 `.rsrc` 节，通过 `cargo:rustc-link-arg=` 交给链接器。

## 两个非直觉的坑

**一、不能用重定位表。** 第一版给 `DataEntry.OffsetToData` 生成 `IMAGE_REL_AMD64_ADDR32NB` 重定位，让链接器自己算 RVA —— rust-lld 直接 `0xC0000005` 访问违例崩溃。所以改成纯数据对象：无符号表、无重定位，`OffsetToData` 先填段内偏移占位。

**二、资源目录树里的 offset 是「相对 .rsrc 段起点」的偏移，不是 RVA；只有 `DATA_ENTRY.OffsetToData` 是 RVA。** 这是回填脚本 `docs/fix-rsrc.ps1` 唯一出错的地方：三层都拿 `delta = 段文件偏移 - 段RVA` 去换算子目录，算出负数，报 `ToUInt16 Index was out of range`。正确写法是子目录用 `段文件偏移 + 段内偏移`，最后只对 `OffsetToData` 做 `段内偏移 + 段RVA`。

因为 `OffsetToData` 要等链接后知道段 RVA 才能定，回填放在 `build.ps1` 的 cargo build 之后、拷贝 exe 之前。脚本幂等：只改 `值 < 段RVA` 的条目，重复跑 `rsrc-fixed=0`。

## 后果

- 每次 cargo 重新链接后**必须**跑一次 `fix-rsrc.ps1`，已固化进 `build.ps1`；单独 cargo build 出来的 exe 图标是坏的（资源头在，数据指针错）。
- 换图标只需替换 `docs/file-tags.ico`，`build.rs` 重新索引，无需改代码。
- 窗口图标和 HTML 里的小 logo 是另一条路（`src/icon.rgba` 走 `with_window_icon`、内联 SVG），与资源节互不影响。