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
