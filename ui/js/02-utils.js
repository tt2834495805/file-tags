/* ---------------- 工具函数 ---------------- */
const KIND_MAP = {
  img: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico', 'tif', 'tiff', 'psd'],
  vid: ['mp4', 'm4v', 'webm', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'ts', 'mpg', 'mpeg', 'rmvb', '3gp'],
  txt: ['txt', 'log', 'md', 'json', 'xml', 'csv', 'ini', 'bat', 'cmd', 'yml', 'yaml', 'toml'],
  doc: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'wps', 'rtf'],
  zip: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'],
};

function kindOf(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  for (const k in KIND_MAP) if (KIND_MAP[k].includes(ext)) return k;
  return 'file';
}

function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + units[i];
}

function fmtTime(sec) {
  if (!sec) return '-';
  const diff = Date.now() / 1000 - sec;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
  if (diff < 86400 * 30) return Math.floor(diff / 86400) + ' 天前';
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function baseName(p) {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i >= 0 ? p.slice(i + 1) : p;
}

function visibleFiles() {
  let list = S.files.slice();
  // 搜索框里的多个关键词在客户端做 AND：这台机器的 Everything 开着「匹配短语」，
  // 空格分隔会被当成一句话（`报告 2025` 直接 0 条），所以只把词的 OR 交给它查。
  if (S.searchWords && S.searchWords.length) {
    list = list.filter((f) => {
      const hay = ((S.settings.withPath ? f.path : f.name) || '').toLowerCase();
      return S.searchWords.every((w) => hay.includes(w));
    });
  }
  // 筛选标签在客户端做：同样绕开 Everything 的短语模式
  if (S.filterTags && S.filterTags.length) {
    list = list.filter((f) => {
      const t = f.tags || [];
      return S.filterMode === 'and'
        ? S.filterTags.every((x) => t.includes(x))
        : S.filterTags.some((x) => t.includes(x));
    });
  }
  if (S.filter === 'tagged') list = list.filter((f) => f.tags && f.tags.length);
  if (S.filter === 'untagged') list = list.filter((f) => !f.tags || !f.tags.length);
  const { key, dir } = S.sort;
  list.sort((a, b) => {
    let r = 0;
    if (key === 'name') r = a.name.localeCompare(b.name, 'zh');
    else if (key === 'size') r = (a.size || 0) - (b.size || 0);
    else if (key === 'modified') r = (a.modified || 0) - (b.modified || 0);
    return r * dir;
  });
  return list;
}
