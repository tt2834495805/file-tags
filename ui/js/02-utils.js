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

/* ---------------- 全程序字体缩放 ---------------- */
function normalizedFontScale(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 100;
  return Math.max(80, Math.min(150, Math.round(n / 5) * 5));
}

function applyFontScale(v) {
  const pct = normalizedFontScale(v === undefined ? (S.settings && S.settings.fontScale) : v);
  document.documentElement.style.setProperty('--fs', String(pct / 100));
  const val = document.getElementById('fontVal');
  if (val) val.textContent = pct + '%';
  const dec = document.getElementById('fontDec');
  const inc = document.getElementById('fontInc');
  if (dec) dec.disabled = pct <= 80;
  if (inc) inc.disabled = pct >= 150;
  if (typeof refreshMiniLayout === 'function') refreshMiniLayout();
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

/** S.files 被整体替换或内容变化后调用：让 visibleFiles 缓存与列表签名一起失效 */
function bumpFiles() {
  S.filesRev = (S.filesRev || 0) + 1;
  S._vf = null;
}

/** S.tags 变化后调用：详情面板据此判断是否需要重建历史标签 */
function bumpTags() {
  S.tagsRev = (S.tagsRev || 0) + 1;
}

/** 取文件扩展名（小写）；无后缀返回空串 */
function extOfFile(f) {
  const name = (f && (f.name || baseName(f.path || ''))) || '';
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : '';
}

/** 关键词 / 筛选标签 / 已标记筛选后的基础结果（未套扩展名筛选，供列表与扩展名统计共用） */
function baseFiles() {
  const tagsKey = (S.filterTags || []).join('\u0001');
  const wordsKey = (S.searchWords || []).join('\u0001');
  const localKey = S.localActive ? (S.localQuery || '') : '';
  const key = [
    S.filesRev, S.filter, S.filterMode, tagsKey, wordsKey, localKey,
    S.settings && S.settings.withPath ? 1 : 0,
    S.files.length,
  ].join('|');
  if (S._vfb && S._vfb.key === key) return S._vfb.list;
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
  // 当前结果内二次筛选：纯前端过滤，不重新请求 Everything
  if (S.localActive && S.localQuery) {
    const terms = S.localQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length) {
      list = list.filter((f) => {
        const hay = (((S.settings && S.settings.withPath) ? f.path : f.name) || '')
          + '\n' + (f.tags || []).join(' ');
        const low = hay.toLowerCase();
        return terms.every((t) => {
          const neg = t[0] === '-' || t[0] === '!';
          const w = neg ? t.slice(1) : t;
          if (!w) return true;
          return neg ? !low.includes(w) : low.includes(w);
        });
      });
    }
  }
  S._vfb = { key, list };
  return list;
}

/** 过滤 + 排序后的可见文件列表。结果按输入签名缓存，render 里多处调用只算一次 */
function visibleFiles() {
  const tagsKey = (S.filterTags || []).join('\u0001');
  const wordsKey = (S.searchWords || []).join('\u0001');
  const localKey = S.localActive ? (S.localQuery || '') : '';
  const key = [
    S.filesRev, S.filter, S.filterMode, tagsKey, wordsKey, localKey,
    S.sort.key, S.sort.dir, S.settings && S.settings.withPath ? 1 : 0,
    S.files.length, S.extFilter || '',
  ].join('|');
  if (S._vf && S._vf.key === key) return S._vf.list;
  let list = baseFiles().slice();
  if (S.extFilter) list = list.filter((f) => extOfFile(f) === S.extFilter);
  const { key: k, dir } = S.sort;
  list.sort((a, b) => {
    let r = 0;
    if (k === 'name') r = a.name.localeCompare(b.name, 'zh');
    else if (k === 'size') r = (a.size || 0) - (b.size || 0);
    else if (k === 'modified') r = (a.modified || 0) - (b.modified || 0);
    return r * dir;
  });
  S._vf = { key, list };
  return list;
}
