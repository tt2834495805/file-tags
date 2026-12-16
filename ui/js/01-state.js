/* FileTags 前端：只负责渲染与交互，全部文件操作都在 Rust 端完成 */

const S = {
  view: 'files',
  grid: false,          // 文件视图：缩略图网格 / 列表
  filter: 'all',
  files: [],
  query: '',
  localQuery: '',       // 当前结果内二次筛选关键词（不重新请求 Everything）
  localActive: false,   // 是否处于结果内二次筛选模式
  scope: '',           // 只搜一层时的基准目录
  current: null,        // 当前单选文件
  multi: new Set(),     // 复选的文件
  page: 1,
  size: 100,
  sort: { key: 'name', dir: 1 },
  tags: [],
  head: '*',
  filterTags: [],       // 点历史/文件标签累加的筛选条件
  filterMode: 'and',    // and：同时满足；or：任一满足
  extFilter: '',        // 扩展名快速筛选：空 = 全部
  searchWords: [],      // 搜索框里拆出来的关键词（客户端 AND 用）
  simpleStash: [],      // 简洁模式里按空格暂存的文件路径（一批一起打标签）
  settings: {},
  fixedTags: [],
  searchHistory: [],    // 最近搜索词（最新在前）
  ctxMenu: false,       // 资源管理器右键菜单是否已注册
  archivePaths: [],
  esReady: false,
  port: 0,
  watching: false,
  searching: false,     // 流式结果还没收完
  searchSeq: 0,         // 已接受的后端搜索代号，旧代号的回包直接丢弃
  searchWaiting: false, // 刚发起搜索，还没收到新代号的第一条回包
  truncated: false,     // 命中了后端上限
  source: '',           // 选中项来源：资源管理器 / Arke
  detailMode: 'none',
  vcache: {},           // 视频兜底缓存：path -> {thumb, ready, state, pct, asked, thumbAsked}
  tcache: {},           // 文本 / markdown 预览缓存：path -> {text} 或 {error}
  filesRev: 0,          // S.files 内容版本号（visibleFiles 缓存用）
  tagsRev: 0,           // S.tags 版本号（详情面板避免重复重建历史标签）
  ui: { detailW: 0, pvH: 0 }, // 可拖拽面板尺寸：详情面板宽度 / 预览高度（0 = 默认，存后端 store.json）
  vmem: { vol: 1, mute: false, pos: {} }, // 视频记忆：音量 / 静音 / 各文件上次播放位置（秒）
  miniH: 0,             // mini 形态下已上报的窗口高度，避免重复发
  floatAnchorPending: false, // 悬浮跟随模式：新文件渲染完后量第一个历史标签位置
  floatAnchorPath: '',  // 上次检测到的悬浮文件路径
  _floatTimer: 0,
  backup: { dir: '', keep: 10, last: '' }, // 自动备份状态：目录 / 保留份数 / 最近一次时间戳
};

/* 简洁模式窗口尺寸，跟 Rust 端 SIMPLE_WIDTH / SIMPLE_HEIGHT 保持一致 */
const SIMPLE_HEIGHT = 720;

/* 内嵌播放的进度状态：兜底转码流不支持原生 seek，
   所以自己画进度条，拖到哪儿就让后端从那儿起转。 */
let PL = null;

const ICONS = {
  search: '<circle cx="7.5" cy="7.5" r="4.5"/><path d="M11 11l3 3"/>',
  layers: '<path d="M8 2L2 5l6 3 6-3-6-3z"/><path d="M2 8.5L8 11.5l6-3"/><path d="M2 12l6 3 6-3"/>',
  stack: '<rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/>',
  tag: '<path d="M7.6 2.5H12a1.5 1.5 0 0 1 1.5 1.5v4.4a2 2 0 0 1-.6 1.4l-4.6 4.6a2 2 0 0 1-2.8 0l-3.4-3.4a2 2 0 0 1 0-2.8L6.2 3.1a2 2 0 0 1 1.4-.6z"/><circle cx="10.6" cy="5.4" r=".9"/>',
  hash: '<path d="M3.5 6h9M3 10h9M6.5 3l-1 10M10.5 3l-1 10"/>',
  folder: '<path d="M2.5 5.2a1.7 1.7 0 0 1 1.7-1.7h2.4l1.4 1.6h4.3a1.7 1.7 0 0 1 1.7 1.7v4.7a1.7 1.7 0 0 1-1.7 1.7H4.2a1.7 1.7 0 0 1-1.7-1.7z"/>',
  'folder-open': '<path d="M2.5 12.5V5.2a1.5 1.5 0 0 1 1.5-1.5h2.6l1.4 1.6h3.4a1.5 1.5 0 0 1 1.5 1.5v1"/><path d="M2.5 12.5l1.6-4.6a1.5 1.5 0 0 1 1.4-1h7.3a1 1 0 0 1 .95 1.3l-1.3 4.3z"/>',
  monitor: '<rect x="2" y="3" width="12" height="8.5" rx="1.6"/><path d="M6 14h4M8 11.5V14"/>',
  panel: '<rect x="2" y="3" width="12" height="10" rx="1.8"/><path d="M6.5 3v10"/>',
  gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.4M8 12.8v1.4M2.4 8H1M15 8h-1.4M4 4l1 1M11 11l1 1M12 4l-1 1M5 11l-1 1"/>',
  play: '<path d="M5.2 3.6l7 4.4-7 4.4z"/>',
  external: '<path d="M9.5 2.5H13a.5.5 0 0 1 .5.5v3.5"/><path d="M13 2.5L7.5 8"/><path d="M11.5 9.5v3A1.5 1.5 0 0 1 10 14H3.5A1.5 1.5 0 0 1 2 12.5V6a1.5 1.5 0 0 1 1.5-1.5h3"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2A1.3 1.3 0 0 0 6.4 14h3.2a1.3 1.3 0 0 0 1.3-1.3l.6-8.2"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  image: '<rect x="2" y="3" width="12" height="10" rx="1.8"/><circle cx="5.6" cy="6.4" r="1.1"/><path d="M2.6 11.4l3.3-3 2.4 2.2 2.2-2 3 2.8"/>',
  video: '<rect x="2" y="3.5" width="9" height="9" rx="1.8"/><path d="M11 7l3-1.8v5.6L11 9z"/>',
  txt: '<path d="M4 2.5h5l3 3v8h-8z"/><path d="M9 2.5v3h3"/><path d="M5.6 8.4h4.8M5.6 10.8h3.4"/>',
  doc: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  zip: '<path d="M4 2.5h8v11H4z"/><path d="M7.2 2.5v5M8.8 3.6v2"/>',
  file: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  expand: '<path d="M6 2.5H3.5A1 1 0 0 0 2.5 3.5V6M10 13.5h2.5a1 1 0 0 0 1-1V10M13.5 6V3.5a1 1 0 0 0-1-1H10M2.5 10v2.5a1 1 0 0 0 1 1H6"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.7-3.7"/><path d="M13.4 2.4v3h-3"/>',
  shrink: '<path d="M3.5 6L8 2.2 12.5 6M3.5 10L8 13.8 12.5 10"/>',
  float: '<path d="M8 2a4 4 0 0 0 6 6 6 6 0 1 1-6-6z"/><path d="M12.1 1.9l.48 1.22 1.22.48-1.22.48-.48 1.22-.48-1.22-1.22-.48 1.22-.48z"/>',
  sort: '<path d="M5 6.5L3 4.5 1 6.5M3 4.5v7M11 9.5l2 2 2-2M13 11.5v-7"/>',
  grid: '<rect x="2.2" y="2.2" width="5" height="5" rx="1.2"/><rect x="8.8" y="2.2" width="5" height="5" rx="1.2"/><rect x="2.2" y="8.8" width="5" height="5" rx="1.2"/><rect x="8.8" y="8.8" width="5" height="5" rx="1.2"/>',
  list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="3" cy="4" r=".8" fill="currentColor"/><circle cx="3" cy="8" r=".8" fill="currentColor"/><circle cx="3" cy="12" r=".8" fill="currentColor"/>',
  funnel: '<path d="M2.2 3h11.6l-4.4 5.3v4.4l-2.8 1.4V8.3z"/>',
};

function icon(name) { return `<svg viewBox="0 0 16 16">${ICONS[name] || ICONS.file}</svg>`; }

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-ico]').forEach((el) => {
    if (el.dataset.done) return;
    el.innerHTML = icon(el.dataset.ico);
    el.dataset.done = '1';
  });
}

const $ = (id) => document.getElementById(id);

function send(obj) {
  try { window.ipc.postMessage(JSON.stringify(obj)); }
  catch (e) { console.error('ipc 发送失败', e); }
}

function toast(text, level = 'info') {
  const box = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + level;
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}
