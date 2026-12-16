# 0015 全拼补全、历史标签匹配统一、便携模式

日期：2026-12-16

## 全拼补全与历史标签匹配规则

- 后端 `tagcore::full_pinyin(tag)`：汉字取无声调全拼，ASCII 字母数字原样小写，其余字符跳过（`社保` → `shebao`）。
- `history_json` 每项从 `[tag, count, initials]` 扩成 `[tag, count, initials, full]`，前端 history chip 多带 `data-full`。
- 统一匹配函数 `tagMatchRank(tag, initials, full, q)`（输入小写化后）：
  0. 标签前缀（`tag.startsWith(q)`）
  1. 首字母前缀（`initials.startsWith(q)`，`sb` → 社保）
  2. 全拼前缀（`full.startsWith(q)`，`shebao` → 社保）
  3. 标签包含（中文片段 `保` → 社保）
  4. 全拼包含（`bao` → 社保）
- 输入补全下拉按 rank 升序、同档按次数降序取前 8；历史标签 chip 过滤只看 rank >= 0，只做显隐不改顺序，清空输入恢复全部。
- 输入 token 仍取输入框按空格 / 逗号 / 顿号切分后的最后一段，末尾带分隔符时 token 为空 → 显示全部历史标签。
- 字母栏分组不变：`head_letter` 汉字取拼音首字母大写、ASCII 字母数字取大写首位字符、其余归 `*`；后端 `top_tags` 里 `*` 是通配（全部标签）。

## 便携模式

- `store::data_dir()` 先检查 exe 同级是否存在 `portable.txt` 或 `portable` 文件 / 目录；存在则把 `store.json` 放到 `<exe 目录>\data\`，否则仍用 `%APPDATA%\file-tags\`。
- 整个程序目录拷走即可带走配置、历史标签与固定标签；视频转码缓存本来就在 exe 同级 `cache\`。