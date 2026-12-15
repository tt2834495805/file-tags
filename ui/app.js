/* FileTags 前端：只负责渲染与交互，全部文件操作都在 Rust 端完成 */

const S = {
  view: 'files',
  filter: 'all',
  files: [],
  query: '',
  scope: '',           // 只搜一层时的基准目录
  current: null,        // 当前单选文件
  multi: new Set(),     // 复选的文件
  page: 1,
  size: 100,
  sort: { key: 'name', dir: 1 },
  tags: [],
  head: '*',
  settings: {},
  fixedTags: [],
  archivePaths: [],
  esReady: false,
  port: 0,
  watching: false,
  source: '',           // 选中项来源：资源管理器 / Arke
  detailMode: 'none',
  vcache: {},           // 视频兜底缓存：path -> {thumb, ready, state, pct, asked, thumbAsked}
  miniH: 0,             // mini 形态下已上报的窗口高度，避免重复发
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
  sort: '<path d="M5 6.5L3 4.5 1 6.5M3 4.5v7M11 9.5l2 2 2-2M13 11.5v-7"/>',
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

/* ---------------- 渲染 ---------------- */
function render() {
  renderNavCounts();
  renderPageHead();
  if (S.view === 'files') { rebuildViewsIfNeeded(); renderRows(); }
  else if (S.view === 'tags') renderTagView();
  renderArchivePop();
  renderDetail();
  renderStatus();
  renderSimple();
}

function renderNavCounts() {
  const total = S.files.length;
  const tagged = S.files.filter((f) => f.tags && f.tags.length).length;
  $('cntAll').textContent = total;
  $('cntTagged').textContent = tagged;
  $('cntUntagged').textContent = total - tagged;
  $('cntTags').textContent = S.tags.length;
  $('cntArchive').textContent = S.archivePaths.length;
  $('segAll').textContent = total;
  $('segTagged').textContent = tagged;
  $('segUntagged').textContent = total - tagged;
  document.querySelectorAll('#segFilter .seg-item').forEach((b) => b.classList.toggle('active', b.dataset.filter === S.filter));
  document.querySelectorAll('.nav-item[data-view]').forEach((b) => {
    const sameView = b.dataset.view === S.view;
    const sameFilter = !b.dataset.filter || b.dataset.filter === S.filter;
    b.classList.toggle('active', sameView && sameFilter);
  });
}

function renderPageHead() {
  const title = { files: '文件', tags: '历史标签' }[S.view] || '文件';
  $('pageTitle').textContent = title;
  if (S.view === 'files') {
    const list = visibleFiles();
    $('pageSub').textContent = list.length
      ? (list.length >= 4000 ? `${list.length} 项 · 已达显示上限` : `${list.length} 项`)
      : '暂无结果';
  } else {
    $('pageSub').textContent = `${S.tags.length} 个标签`;
  }
  const isFiles = S.view === 'files';
  $('segFilter').hidden = !isFiles;
  // 搜索栏一直在：选标签时也能直接输入关键词
  $('toolbar').hidden = false;
  $('archiveLbl').textContent = '收藏路径';
}

function renderRows() {
  const list = visibleFiles();
  const pages = Math.max(1, Math.ceil(list.length / S.size));
  if (S.page > pages) S.page = pages;
  const start = (S.page - 1) * S.size;
  const slice = list.slice(start, start + S.size);
  const box = $('rows');

  if (!slice.length) {
    box.innerHTML = `<div class="empty">还没有结果<br /><span>输入关键词搜索，或先在资源管理器 / Arke 里选中文件后打开监听</span></div>`;
  } else {
    box.innerHTML = slice.map((f) => {
      const kind = kindOf(f.name);
      const tags = (f.tags || []);
      const shown = tags.slice(0, 3).map((t) => `<span class="tag-mini">${esc(t)}</span>`).join('');
      const more = tags.length > 3 ? `<span class="more">+${tags.length - 3}</span>` : '';
      const isCur = S.current && S.current.path === f.path ? ' current' : '';
      const checked = S.multi.has(f.path) ? ' checked' : '';
      return `<div class="row${isCur}" data-path="${esc(f.path)}">
        <div class="check"><input type="checkbox" data-check="${esc(f.path)}"${checked} /></div>
        <div class="file-cell">
          <div class="ftile ${kind}">${icon(kind === 'file' ? 'file' : kind)}</div>
          <div class="fname" title="${esc(f.path)}">${highlight(f.name, S.query)}</div>
        </div>
        <div class="tags">${shown}${more}</div>
        <div class="cell-dim">${fmtSize(f.size)}</div>
        <div class="cell-muted">${fmtTime(f.modified)}</div>
        <div class="ops-cell">
          <button class="op-btn open" data-op="open" title="打开">${icon('play')}</button>
          <button class="op-btn reveal" data-op="reveal" title="在资源管理器中显示">${icon('folder-open')}</button>
          <button class="op-btn del" data-op="strip" title="清空标签">${icon('trash')}</button>
        </div>
      </div>`;
    }).join('');
  }

  $('pgInfo').textContent = `共 ${list.length} 项${S.multi.size ? ` · 已选 ${S.multi.size}` : ''}`;
  $('pgCur').textContent = `${S.page} / ${pages}`;
  $('pgPrev').disabled = S.page <= 1;
  $('pgNext').disabled = S.page >= pages;
  $('checkAll').checked = slice.length > 0 && slice.every((f) => S.multi.has(f.path));

  document.querySelectorAll('.th.sortable').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.sort === S.sort.key);
    const ico = th.querySelector('.sort-ico');
    if (ico) ico.textContent = th.dataset.sort === S.sort.key ? (S.sort.dir > 0 ? '↑' : '↓') : '';
  });
}

function highlight(name, q) {
  if (!q) return esc(name);
  const plain = esc(name);
  const idx = name.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0 || q.length === 0) return plain;
  return esc(name.slice(0, idx)) + '<b>' + esc(name.slice(idx, idx + q.length)) + '</b>' + esc(name.slice(idx + q.length));
}

function renderTagView() {
  const card = document.querySelector('.list-card');
  const keep = `<div class="thead"><div class="th" style="grid-column:1/-1">标签 <span style="color:#b9b7c7">点击用标签搜索，悬停点 ＋ 加到当前文件</span></div></div>`;
  const letters = '*ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) =>
    `<button class="letter${l === S.head ? ' active' : ''}" data-letter="${l}">${l}</button>`).join('');
  const list = S.tags.map(([t, n]) => `<div class="tag-card" data-tag="${esc(t)}" title="点击用「${esc(t)}」搜索">
      <span>${esc(t)}</span><b>${n}</b>
      <button class="tag-plus" data-add-tag="${esc(t)}" title="加到当前文件">＋</button>
    </div>`).join('')
    || `<div class="empty">还没有历史标签<br /><span>给文件打标签后会自动出现在这里</span></div>`;
  card.innerHTML = `<div class="grid-wrap">
      <div class="letters" style="margin-bottom:12px">${letters}</div>
      <div class="tag-grid">${list}</div>
    </div>`;
}

/* 收藏路径：点"收藏路径"按钮在下方弹一个悬浮面板，不切视图 */
function renderArchivePop() {
  const box = $('archivePop');
  if (!box || box.hidden) return;
  const rows = S.archivePaths.map((p) => {
    const leaf = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
    return `<div class="pop-row" data-archive-row="${esc(p)}" title="点击在该目录搜索">
      <span class="pr-ico">${icon('folder')}</span>
      <span class="pr-text">
        <div class="pr-name" title="${esc(p)}">${esc(leaf)}</div>
        <div class="pr-path">${esc(p)}</div>
      </span>
      <span class="pr-acts">
        <button class="icon-btn" title="在此搜索" data-archive-search="${esc(p)}">${icon('search')}</button>
        <button class="icon-btn" title="打开目录" data-archive-open="${esc(p)}">${icon('folder-open')}</button>
        <button class="icon-btn" title="移出收藏" data-archive-del="${esc(p)}">${icon('trash')}</button>
      </span>
    </div>`;
  }).join('');
  box.innerHTML = `<div class="pop-head">
      <span class="pop-title">收藏路径<b>${S.archivePaths.length}</b></span>
      <button class="btn primary sm" id="btnArchiveAdd">${icon('plus')} 添加目录</button>
    </div>
    <div class="pop-body">${rows || `<div class="pop-hint">还没有收藏路径<br />点右上角「添加目录」挑一个常用文件夹</div>`}</div>`;
  $('btnArchiveAdd').onclick = () => send({ cmd: 'archive_add' });
}

function toggleArchivePop(force) {
  const box = $('archivePop');
  if (!box) return;
  const open = force === undefined ? box.hidden : !!force;
  box.hidden = !open;
  $('btnArchive').classList.toggle('active', open);
  if (open) renderArchivePop();
}

function renderStatus() {
  $('esStatus').textContent = S.esReady ? '已连接' : '未就绪';
  $('esPulse').classList.toggle('on', !!S.esReady);
  $('sbEsDot').classList.toggle('green', !!S.esReady);
  $('sbEs').textContent = S.esReady ? 'Everything 已连接' : 'Everything 未连接';
  $('portText').textContent = S.port ? ':' + S.port : '-';
  $('sbPort').textContent = '预览服务 :' + (S.port || 0);
  $('barFill').style.width = S.esReady ? '68%' : '8%';
  $('watchDot').classList.toggle('on', !!S.watching);
  $('sbWatchDot').classList.toggle('on', !!S.watching);
  $('sbWatch').textContent = S.watching ? '正在监听 资源管理器 / Arke' : '未监听';
  $('withPathDot').classList.toggle('on', !!S.settings.withPath);
  $('oneLayerDot').classList.toggle('on', !!S.settings.oneLayer);
  $('oneLayerHint').textContent = S.settings.oneLayer
    ? '· ' + (S.scope
        ? baseName(S.scope)
        : (/[A-Za-z]:\\|\\\\/.test(S.query || '') ? '按路径' : '需选中文件'))
    : '';
  $('sbSelected').textContent = S.current ? baseName(S.current.path) : '未选中文件';
}

function renderDetail() {
  const hasMulti = S.multi.size > 0;
  const file = S.current;
  S.detailMode = hasMulti ? 'batch' : (file ? 'single' : 'none');

  // 换文件时关掉正在看的预览层
  if (!$('viewLayer').hidden && (S.detailMode !== 'single' || !file || $('viewLayer').dataset.path !== file.path)) {
    closeView();
  }

  $('detailEmpty').style.display = S.detailMode === 'none' ? '' : 'none';
  $('detailMain').hidden = S.detailMode === 'none';
  // 没选中文件时不占底部空间，把整块还给空态
  $('histBlock').hidden = S.detailMode === 'none';
  renderSwitches();

  if (S.detailMode === 'none') {
    $('detailTitle').textContent = '文件详情';
    return;
  }

  const batch = S.detailMode === 'batch';
  $('detailTitle').textContent = batch ? `批量操作 · ${S.multi.size} 个文件` : '文件详情';
  $('fileTagsTitle').textContent = batch ? '选中文件' : '文件标签';
  $('batchHint').hidden = !batch;
  $('batchHint').textContent = batch ? '标签会加到每个选中文件' : '';
  $('nameInput').parentElement.style.display = batch ? 'none' : '';
  $('btnReveal').style.display = batch ? 'none' : '';
  $('btnOpen').style.display = batch ? 'none' : '';
  if (batch) $('preview').className = 'preview';

  if (!batch) {
    // 换文件时若正在内嵌播放，先停下再重建预览
    if ($('preview').dataset.mode === 'playing' && $('preview').dataset.path !== file.path) stopInline();
    $('nameInput').value = file.name;
    if (S.settings.openPreview && file.preview) renderPreview(file.preview);
    else $('preview').className = 'preview';
  }

  const tagsBox = $('fileTags');
  if (batch) {
    tagsBox.innerHTML = [...S.multi].slice(0, 12).map((p) => `<span class="chip ghost">${esc(baseName(p))}</span>`).join('')
      + (S.multi.size > 12 ? `<span class="chip ghost">+${S.multi.size - 12}</span>` : '');
  } else {
    tagsBox.innerHTML = (file.tags || []).map((t) =>
      `<span class="chip">${esc(t)}<button class="x" data-del-tag="${esc(t)}">×</button></span>`
    ).join('') || '<span class="cell-muted">暂无标签</span>';
  }

  $('fixedTags').innerHTML = S.fixedTags.map((t) => `<span class="chip ghost" data-add-tag="${esc(t)}">${esc(t)}</span>`).join('')
    + `<span class="chip ghost" data-add-tag="__today__">日期</span>`;

  const letters = '*ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) =>
    `<button class="letter${l === S.head ? ' active' : ''}" data-letter="${l}">${l}</button>`).join('');
  $('letters').innerHTML = letters;

  $('historyTags').innerHTML = S.tags.map(([t, n]) =>
    `<span class="chip" data-add-tag="${esc(t)}">${esc(t)}<b>${n}</b></span>`).join('')
    || '<span class="cell-muted">暂无历史标签</span>';

  renderSwitches();
}

/** 三个配置开关与选中状态无关，空态也要显示真实状态 */
function renderSwitches() {
  $('swHead').checked = !!S.settings.tagOnHead;
  $('swCache').checked = !!S.settings.tagCache;
  $('swPreview').checked = !!S.settings.openPreview;
}

function renderPreview(pv) {
  const box = $('preview');
  // 正在内嵌播放时不重建，否则一打标签视频就断了
  if (box.dataset.mode === 'playing') return;
  if (!pv || !pv.url) { box.className = 'preview'; box.innerHTML = ''; return; }
  if (pv.kind === 'image') {
    box.className = 'preview on';
    box.title = '点击放大查看';
    box.innerHTML = `<img src="${pv.url}" alt="" />`;
  } else if (pv.kind === 'video') {
    // 缩略图不放控制条，点一下在详情卡片上直接播
    const path = (S.current && S.current.path) || '';
    const c = V(path);
    box.className = 'preview on';
    box.title = '点击在程序内播放';
    const cover = `<div class="pv-play"><i>▶</i></div><span class="pv-badge">点击播放</span>`;
    if (c.thumb) {
      // 原生渲染不出首帧（mkv/avi/wmv/hevc…）：用 ffmpeg 抽的封面顶上
      box.innerHTML = `<img src="${c.thumb}" alt="" />` + cover;
    } else {
      box.innerHTML = `<video src="${pv.url}" muted preload="auto" playsinline></video>` + cover;
      watchFrame(box, path);
    }
  } else {
    // 文本等类型不再占位，避免把标签区往下挤
    box.className = 'preview';
    box.innerHTML = '';
  }
}

/* 视频兜底状态表 */
function V(path) {
  if (!path) return {};
  if (!S.vcache[path]) S.vcache[path] = {};
  return S.vcache[path];
}

/* 预览里的 <video> 出不来首帧时，让 Rust 抽一张封面 */
function watchFrame(box, path) {
  const v = box.querySelector('video');
  if (!v || !path) return;
  let settled = false;
  const fallback = () => {
    if (settled) return;
    settled = true;
    const c = V(path);
    if (c.thumb || c.thumbAsked) return;
    c.thumbAsked = true;
    send({ cmd: 'video_thumb', path });
  };
  v.addEventListener('loadeddata', () => { settled = true; });
  v.addEventListener('error', fallback);
  setTimeout(fallback, 2000);
}

/* 视频：就在预览块里播，尺寸跟着卡片走，不遮挡下面的标签 */
function playInline() {
  const f = S.current;
  if (!f || !f.preview || !f.preview.url || f.preview.kind !== 'video') return;
  const box = $('preview');
  const c = V(f.path);
  box.dataset.mode = 'playing';
  box.dataset.path = f.path;
  box.classList.add('playing');
  box.title = '';
  box.innerHTML = `<video class="pv-video" playsinline preload="auto"></video>`
    + `<div class="pv-center" hidden><i>▶</i></div>`
    + `<div class="pv-ctl" hidden>`
    + `<button class="pv-tog" title="播放/暂停">❚❚</button>`
    + `<span class="pv-time">--:--</span>`
    + `<div class="pv-track"><i class="pv-buf"></i><i class="pv-fill"></i><i class="pv-knob"></i>`
    + `<span class="pv-hint" hidden></span></div>`
    + `</div>`
    + `<button class="pv-stop" title="停止，回到首帧">×</button>`;
  const v = box.querySelector('video');
  box.querySelector('.pv-stop').onclick = stopInline;
  PL = { path: f.path, base: 0, dur: 0, live: false, dragging: false };
  bindCtl(box, v);

  // 已经换过容器 / 整片转完过：成品能随意拖，交给原生控制条
  if (c.ready) {
    PL.live = false;
    v.controls = true;
    v.src = c.ready;
    const p0 = v.play();
    if (p0 && p0.catch) p0.catch(() => {});
    return;
  }

  // 上次起过流：从 0 起的那条直接接着用；从中途起过的，重开就从头
  if (c.live && (c.liveBase || 0) <= 0.05) {
    PL.base = 0;
    enterLive(box);
    v.src = c.live;
    const p1 = v.play();
    if (p1 && p1.catch) p1.catch(() => {});
    showLive(box, '转码中', c.pct || 0);
    return;
  }
  c.live = null;
  c.liveBase = 0;
  c.asked = false;

  // 先赌一把：浏览器自己就能播（mp4/h264 之类），那就用原生控制条
  v.src = f.preview.url;
  let ok = false;
  // 画面出来之前不挂原生控制条，免得和底部的准备进度条叠在一起
  v.addEventListener('loadeddata', () => {
    ok = true;
    if (PL && PL.live) return;
    v.controls = true;
    hidePrep();
  });
  c.wd = setTimeout(() => { c.wd = null; if (!ok) askPrepare(f.path, box, 0); }, 2500);
  v.onerror = () => { if (!ok) askPrepare(f.path, box, 0); };
  const p = v.play();
  if (p && p.catch) p.catch(() => {});
}

/* 兜底流 / 自绘进度条共用的状态栏与拖动逻辑 */
function bindCtl(box, v) {
  const ctl = box.querySelector('.pv-ctl');
  const center = box.querySelector('.pv-center');
  const tog = ctl.querySelector('.pv-tog');
  const time = ctl.querySelector('.pv-time');
  const track = ctl.querySelector('.pv-track');
  const fill = ctl.querySelector('.pv-fill');
  const buf = ctl.querySelector('.pv-buf');
  const knob = ctl.querySelector('.pv-knob');
  const hint = ctl.querySelector('.pv-hint');

  PL.paint = () => {
    if (!PL || !v) return;
    const dur = PL.dur || (isFinite(v.duration) ? v.duration : 0) || 0;
    const cur = Math.max(0, Math.min(dur || 1e9, PL.base + (v.currentTime || 0)));
    const pct = dur > 0 ? Math.max(0, Math.min(100, cur / dur * 100)) : 0;
    let bp = pct;
    if (PL.live && dur > 0) {
      try {
        if (v.buffered.length) {
          bp = Math.max(pct, Math.min(100,
            (PL.base + v.buffered.end(v.buffered.length - 1)) / dur * 100));
        }
      } catch (e) {}
    }
    if (!PL.dragging) {
      fill.style.width = pct + '%';
      knob.style.left = pct + '%';
    }
    buf.style.width = bp + '%';
    time.textContent = fmtDur(cur) + ' / ' + (dur > 0 ? fmtDur(dur) : '--:--');
    center.hidden = !v.paused;
    tog.textContent = v.paused ? '▶' : '❚❚';
  };
  ['timeupdate', 'progress', 'play', 'pause', 'ended', 'loadedmetadata'].forEach((ev) => {
    v.addEventListener(ev, PL.paint);
  });

  const durNow = () => PL.dur || (isFinite(v.duration) ? v.duration : 0) || 0;
  const at = (e) => {
    const r = track.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    const d = durNow();
    return { x, sec: d > 0 && r.width > 0 ? x / r.width * d : 0, w: r.width, d };
  };
  const showAt = (x, sec) => {
    const d = durNow();
    hint.hidden = false;
    hint.textContent = fmtDur(sec);
    hint.style.left = x + 'px';
    const p = d > 0 ? Math.max(0, Math.min(100, sec / d * 100)) : 0;
    fill.style.width = p + '%';
    knob.style.left = p + '%';
  };

  track.addEventListener('pointerdown', (e) => {
    if (durNow() <= 0) return;
    PL.dragging = true;
    try { track.setPointerCapture(e.pointerId); } catch (err) {}
    const a = at(e);
    showAt(a.x, a.sec);
    e.preventDefault();
  });
  track.addEventListener('pointermove', (e) => {
    if (!PL.dragging) return;
    const a = at(e);
    showAt(a.x, a.sec);
  });
  track.addEventListener('pointerup', (e) => {
    if (!PL.dragging) return;
    PL.dragging = false;
    hint.hidden = true;
    const a = at(e);
    jumpTo(a.sec);
  });
  track.addEventListener('pointercancel', () => {
    PL.dragging = false;
    hint.hidden = true;
  });

  const toggle = () => { if (v.paused) v.play().catch(() => {}); else v.pause(); };
  center.onclick = toggle;
  tog.onclick = (e) => { e.stopPropagation(); toggle(); };
  v.addEventListener('click', toggle);
}

/* 拖到某个位置：成品直接 seek；还在转的流让后端从该点重新起转 */
function jumpTo(sec) {
  const f = S.current;
  const box = $('preview');
  if (!PL || !f) return;
  const v = box.querySelector('video');
  const dur = PL.dur || (v && isFinite(v.duration) ? v.duration : 0) || 0;
  sec = Math.max(0, Math.min(dur > 0 ? dur - 0.2 : sec, sec));
  if (sec < 0.2) sec = 0;

  if (!PL.live) {
    if (v) v.currentTime = sec;
    return;
  }
  const c = V(f.path);
  c.live = null;
  c.liveBase = sec;
  c.asked = true;
  PL.base = sec;
  if (PL.paint) PL.paint();
  showLive(box, '跳到 ' + fmtDur(sec), 0);
  send({ cmd: 'video_prepare', path: f.path, seek: sec });
}

/* 切到"流"模式：藏掉原生控制条，露出自己画的那条（能拖） */
function enterLive(box) {
  const v = box.querySelector('video');
  const ctl = box.querySelector('.pv-ctl');
  if (v) v.controls = false;
  if (ctl) ctl.hidden = false;
  if (PL) PL.live = true;
  if (PL && PL.paint) PL.paint();
}

/* 播放进度用的 mm:ss 格式（列表里的"修改时间"另有一个相对时间函数，别混） */
function fmtDur(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}

/* 请后端换容器 / 转码，转好之前先占着预览块显示进度。
   `seek` > 0 表示用户拖到了某个时间点，要从那里起转。 */
function askPrepare(path, box, seek) {
  const c = V(path);
  // 已经转好过：直接换到缓存产物，别让 watchdog 再请求一遍
  if (c.ready && !(seek > 0.05)) {
    const v = box && box.querySelector('video');
    if (v && v.getAttribute('src') !== c.ready) {
      hidePrep();
      if (PL) PL.live = false;
      v.controls = true;
      const ctl = box.querySelector('.pv-ctl');
      if (ctl) ctl.hidden = true;
      v.src = c.ready;
      try { v.load(); } catch (e) {}
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    }
    return;
  }
  // 主动跳转：不管现在有没有在转，直接让后端从目标位置起一条新流
  if (seek > 0.05) {
    c.asked = true;
    send({ cmd: 'video_prepare', path, seek });
    return;
  }
  if (c.live) {
    // 已经在边转边播了：watchdog 别把胶囊换成底部大进度条
    showLive(box, '转码中', c.pct || 0);
    return;
  }
  if (c.asked) { showPrep(box, c.text || '准备中', c.pct || 0); return; }
  c.asked = true;
  showPrep(box, '准备中', 0);
  send({ cmd: 'video_prepare', path, seek: 0 });
}

function prepLayer(box) {
  let el = box.querySelector('.pv-prep');
  if (!el) {
    el = document.createElement('div');
    el.className = 'pv-prep';
    el.innerHTML = '<span class="t"></span><span class="bar"><i></i></span>';
    box.appendChild(el);
  }
  return el;
}

function showPrep(box, text, pct) {
  if (!box || box.dataset.mode !== 'playing') return;
  const el = prepLayer(box);
  el.classList.remove('err', 'live');
  el.querySelector('.bar').style.display = '';
  el.querySelector('.t').textContent = pct > 0 ? `${text} ${pct}%` : text;
  el.querySelector('.bar i').style.width = Math.max(3, pct) + '%';
}

/* 边转边播：画面已经在放了，只在左上角挂一个小胶囊，不挡画面 */
function showLive(box, text, pct) {
  if (!box || box.dataset.mode !== 'playing') return;
  const el = prepLayer(box);
  el.classList.add('live');
  el.classList.remove('err');
  el.querySelector('.bar').style.display = 'none';
  el.querySelector('.t').textContent = pct > 0 ? `${text} ${pct}%` : text;
}

function showPrepErr(text) {
  const box = $('preview');
  if (!box || box.dataset.mode !== 'playing') { toast(text, 'error'); return; }
  const el = prepLayer(box);
  el.classList.add('err');
  el.querySelector('.t').textContent = text + '；可以用「打开」交给系统播放器';
  el.querySelector('.bar').style.display = 'none';
}

function hidePrep() {
  const el = $('preview').querySelector('.pv-prep');
  if (el) el.remove();
}

function stopInline() {
  const box = $('preview');
  const c = S.current ? V(S.current.path) : null;
  if (c && c.wd) { clearTimeout(c.wd); c.wd = null; }
  box.dataset.mode = '';
  delete box.dataset.path;
  box.classList.remove('playing');
  const v = box.querySelector('video');
  if (v) { try { v.pause(); } catch (e) {} v.removeAttribute('src'); try { v.load(); } catch (e) {} }
  PL = null;
  if (S.current && S.current.preview) renderPreview(S.current.preview);
  else { box.className = 'preview'; box.innerHTML = ''; }
}

/* 图片：铺满详情卡片放大看 */
function openView() {
  const f = S.current;
  if (!f || !f.preview || !f.preview.url || f.preview.kind === 'none') {
    toast('这个文件没有内置预览', 'error');
    return;
  }
  if (f.preview.kind === 'video') { playInline(); return; }
  const img = $('viewImg');
  const vid = $('viewVideo');
  $('viewName').textContent = f.name;
  img.hidden = false;
  vid.hidden = true;
  img.removeAttribute('src');
  img.src = f.preview.url;
  $('viewTip').textContent = '原比例缩放显示；「系统程序」可用外部看图工具打开。';
  $('viewLayer').dataset.path = f.path;
  $('viewLayer').hidden = false;
}

function closeView() {
  const v = $('viewVideo');
  if (v) {
    try { v.pause(); } catch (e) {}
    v.removeAttribute('src');
    delete v.dataset.path;
    try { v.load(); } catch (e) {}
  }
  const img = $('viewImg');
  if (img) img.removeAttribute('src');
  delete $('viewLayer').dataset.path;
  $('viewLayer').hidden = true;
}

const PV_TIP = 'mp4 / m4v / webm 可直接播放；mkv、avi 等封装 WebView2 解不了，请用「系统程序」交给本地播放器。';

function renderSimple() {
  const file = S.current;
  $('smFile').textContent = file ? file.name : '等待资源管理器 / Arke 选中文件…';
  if ($('smSrc')) $('smSrc').textContent = file ? (S.source || '') : '';
  $('smTags').innerHTML = file ? (file.tags || []).map((t) =>
    `<span class="chip">${esc(t)}<button class="x" data-del-tag="${esc(t)}">×</button></span>`).join('') : '';
  $('smFixed').innerHTML = S.fixedTags.map((t) => `<span class="chip ghost" data-add-tag="${esc(t)}">${esc(t)}</span>`).join('')
    + `<span class="chip ghost" data-add-tag="__today__">日期</span>`;
  $('smHistory').innerHTML = S.tags.slice(0, 40).map(([t, n]) =>
    `<span class="chip" data-add-tag="${esc(t)}">${esc(t)}<b>${n}</b></span>`).join('')
    || '<span class="cell-muted">暂无历史标签</span>';
  // 文件名/标签换行会改变内容高度，mini 下跟着重贴窗口
  requestAnimationFrame(syncMiniHeight);
}

/* ---------------- 交互 ---------------- */
function doSearch() {
  const q = $('searchInput').value.trim();
  S.query = q;
  S.page = 1;
  if (S.view !== 'files') { S.view = 'files'; render(); }
  if (!q) { S.files = []; render(); return; }
  // 只搜一层需要基准目录：搜索词里写了路径就不用管，否则取当前选中文件所在目录
  let scope = '';
  if (S.settings.oneLayer && !/[A-Za-z]:\\|\\\\/.test(q)) {
    scope = dirOf(S.current && S.current.path);
    if (!scope) {
      toast('只搜一层：先在左侧选中一个文件，或在搜索框里写目录路径', 'error');
    }
  }
  S.scope = scope;
  renderStatus();
  $('rows').innerHTML = '<div class="empty">正在搜索…</div>';
  send({ cmd: 'search', q, withPath: !!S.settings.withPath, oneLayer: !!S.settings.oneLayer, scope });
}

/** 取路径的父目录（Windows 反斜杠） */
function dirOf(path) {
  if (!path) return '';
  const i = path.lastIndexOf('\\');
  return i > 2 ? path.slice(0, i) : '';
}

function addTags(tags) {
  if (!tags.length) return;
  const paths = S.multi.size ? [...S.multi] : (S.current ? [S.current.path] : []);
  if (!paths.length) { toast('先选中一个文件', 'error'); return; }
  send({ cmd: 'add_tags', paths, tags });
}

/** 简洁模式只认「当前这一个文件」：不走 S.multi，免得把正常模式里勾选的一堆文件一起改了 */
function addTagsSimple(tags) {
  if (!tags || !tags.length) return;
  if (!S.current) { toast('先选中一个文件', 'error'); return; }
  send({ cmd: 'add_tags', paths: [S.current.path], tags });
}

/** 点标签 → 回填搜索框（多个标签按空格叠加），并立刻切回文件视图搜索 */
function searchByTag(tag) {
  if (!tag) return;
  const cur = $('searchInput').value.trim();
  const words = cur ? cur.split(/\s+/).filter(Boolean) : [];
  if (!words.includes(tag)) words.push(tag);
  S.view = 'files';
  S.page = 1;
  S.filter = 'all';
  render();
  $('searchInput').value = words.join(' ');
  doSearch();
}

function wireEvents() {
  document.querySelectorAll('.nav-item[data-view]').forEach((b) => {
    b.onclick = () => {
      S.view = b.dataset.view;
      if (b.dataset.filter) S.filter = b.dataset.filter;
      S.page = 1;
      if (S.view === 'tags') send({ cmd: 'history', head: S.head });
      render();
      rebuildViewsIfNeeded();
    };
  });

  document.querySelectorAll('#segFilter .seg-item').forEach((b) => {
    b.onclick = () => { S.filter = b.dataset.filter; S.page = 1; render(); };
  });

  $('btnArchive').onclick = () => toggleArchivePop();
  // 点面板外 / 按 Esc 关掉收藏路径面板
  document.addEventListener('click', (e) => {
    const box = $('archivePop');
    if (!box || box.hidden) return;
    if (box.contains(e.target) || e.target.closest('#btnArchive')) return;
    toggleArchivePop(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleArchivePop(false); });

  $('btnSearch').onclick = doSearch;
  $('btnClear').onclick = () => { $('searchInput').value = ''; S.query = ''; S.files = []; S.current = null; S.multi.clear(); render(); };
  $('btnRescan').onclick = doSearch;
  $('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

  $('rows').addEventListener('click', (e) => {
    const check = e.target.closest('input[data-check]');
    if (check) {
      const p = check.dataset.check;
      check.checked ? S.multi.add(p) : S.multi.delete(p);
      render();
      return;
    }
    const op = e.target.closest('[data-op]');
    const row = e.target.closest('.row');
    if (!row) return;
    const path = row.dataset.path;
    if (op) {
      const action = op.dataset.op;
      if (action === 'open') send({ cmd: 'open', path });
      else if (action === 'reveal') send({ cmd: 'reveal', path });
      else send({ cmd: 'strip', path });
      return;
    }
    S.current = S.files.find((f) => f.path === path) || null;
    send({ cmd: 'select', path });
    render();
  });

  $('checkAll').onchange = (e) => {
    const list = visibleFiles().slice((S.page - 1) * S.size, S.page * S.size);
    list.forEach((f) => e.target.checked ? S.multi.add(f.path) : S.multi.delete(f.path));
    render();
  };

  document.querySelectorAll('.th.sortable').forEach((th) => {
    th.onclick = () => {
      const key = th.dataset.sort;
      S.sort = { key, dir: S.sort.key === key ? -S.sort.dir : 1 };
      render();
    };
  });

  bindPager();

  $('btnAddTag').onclick = () => {
    const raw = $('tagInput').value;
    const tags = raw.replace(/[\[\]]/g, ' ').split(/[\s,，、]+/).filter(Boolean);
    $('tagInput').value = '';
    addTags(tags);
    $('tagInput').focus();
  };
  $('tagInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnAddTag').click(); } });

  $('nameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && S.current) {
      const name = $('nameInput').value.trim();
      if (name && name !== S.current.name) send({ cmd: 'rename', path: S.current.path, name });
    }
  });

  $('btnOpen').onclick = () => S.current && send({ cmd: 'open', path: S.current.path });
  $('btnReveal').onclick = () => S.current && send({ cmd: 'reveal', path: S.current.path });
  $('preview').onclick = (e) => {
    if (e.target.closest('.pv-stop')) return;
    if ($('preview').dataset.mode === 'playing') return;
    openView();
  };
  $('viewClose').onclick = closeView;
  $('viewSys').onclick = () => S.current && send({ cmd: 'open', path: S.current.path });
  $('viewVideo').onerror = () => {
    const v = $('viewVideo');
    if (!v.getAttribute('src')) return;
    $('viewTip').textContent = '这个视频的编码 WebView2 解不了（常见于 mkv / avi / rmvb），点「系统程序」交给本地播放器。';
  };
  $('viewLayer').addEventListener('click', (e) => {
    if (e.target.id === 'viewLayer' || e.target.classList.contains('view-stage')) closeView();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('viewLayer').hidden) { e.stopPropagation(); closeView(); }
  }, true);

  document.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add-tag]');
    if (add) {
      let tag = add.dataset.addTag;
      if (tag === '__today__') {
        const d = new Date();
        tag = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      if (!tag) return;
      // 简洁模式是「一边看一边打标签」，点一下就该落到当前文件上。
      // 以前这里不分场景一律写进 #tagInput —— 那是正常模式里的隐藏输入框，
      // 在简洁模式下点完毫无反应（既看不到回显，也没加到文件）。
      if (document.body.classList.contains('simple-on')) {
        addTagsSimple([tag]);
        return;
      }
      if (S.settings.tagCache) {
        const input = $('tagInput');
        input.value = (input.value ? input.value + ' ' : '') + tag;
        input.focus();
      } else {
        addTags([tag]);
      }
      return;
    }
    const del = e.target.closest('[data-del-tag]');
    if (del && S.current) { send({ cmd: 'del_tag', path: S.current.path, tag: del.dataset.delTag }); return; }
    const letter = e.target.closest('[data-letter]');
    if (letter) { S.head = letter.dataset.letter; send({ cmd: 'history', head: S.head }); return; }
    const card = e.target.closest('[data-tag]');
    if (card) { searchByTag(card.dataset.tag); return; }
    const aDel = e.target.closest('[data-archive-del]');
    if (aDel) { send({ cmd: 'archive_del', path: aDel.dataset.archiveDel }); return; }
    const aOpen = e.target.closest('[data-archive-open]');
    if (aOpen) { send({ cmd: 'open', path: aOpen.dataset.archiveOpen }); return; }
    const aSearch = e.target.closest('[data-archive-search]');
    const aRow = e.target.closest('[data-archive-row]');
    const dir = aSearch ? aSearch.dataset.archiveSearch : (aRow ? aRow.dataset.archiveRow : '');
    if (dir) {
      S.view = 'files';
      // 尾斜杠用目录前缀匹配（带引号反而匹配不到，实测 es 里 "D:\dir" 是 0 条）
      $('searchInput').value = dir.replace(/[\\/]+$/, '') + '\\';
      toggleArchivePop(false);
      doSearch();
      return;
    }
  });

  $('swapHistory').onclick = () => send({ cmd: 'swap_history' });
  $('btnWatch').onclick = () => send({ cmd: 'watch', on: !S.watching });
  $('btnSimple').onclick = () => send({ cmd: 'simple', on: true });
  $('smExit').onclick = () => send({ cmd: 'simple', on: false });
  $('smMini').onclick = () => {
    const on = !document.body.classList.contains('simple-mini');
    S.settings.simpleMini = on;
    applyMini(on);
    send({ cmd: 'simple_mini', on });
  };
  $('swHead').onchange = (e) => send({ cmd: 'set', key: 'tagOnHead', value: e.target.checked });
  $('swCache').onchange = (e) => send({ cmd: 'set', key: 'tagCache', value: e.target.checked });
  $('swPreview').onchange = (e) => { send({ cmd: 'set', key: 'openPreview', value: e.target.checked }); if (e.target.checked && S.current) send({ cmd: 'select', path: S.current.path }); };

  $('smAdd').onclick = () => {
    const raw = $('smInput').value;
    const tags = raw.replace(/[\[\]]/g, ' ').split(/[\s,，、]+/).filter(Boolean);
    $('smInput').value = '';
    addTagsSimple(tags);
  };
  $('smInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('smAdd').click(); });

  document.querySelectorAll('[data-win]').forEach((b) => {
    b.onclick = () => send({ cmd: 'window', action: b.dataset.win });
  });
  $('titlebar').addEventListener('mousedown', (e) => {
    if (e.button === 0 && !e.target.closest('[data-win]')) send({ cmd: 'window', action: 'drag' });
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'ArrowRight') nextRow();
  });

  $('btnSettings') && ($('btnSettings').onclick = () => send({ cmd: 'toggle', key: 'withPath' }));
  $('btnWithPath').onclick = () => send({ cmd: 'toggle', key: 'withPath' });
  $('btnOneLayer').onclick = () => send({ cmd: 'toggle', key: 'oneLayer' });
}

function rebuildViewsIfNeeded() {
  const card = document.querySelector('.list-card');
  if (S.view === 'files' && !card.querySelector('.tbody')) {
    card.innerHTML = originalListMarkup;
    wireTable();
  }
}

function nextRow() {
  if (!S.current) return;
  const list = visibleFiles();
  const idx = list.findIndex((f) => f.path === S.current.path);
  if (idx < 0 || idx + 1 >= list.length) return;
  const next = list[idx + 1];
  S.current = next;
  send({ cmd: 'select', path: next.path });
  // 第 idx 条所属页：0-based 索引除以每页条数，别用 idx+1（正好压页边界时会多跳一页）
  const page = Math.floor(idx / S.size) + 1;
  if (page !== S.page) S.page = page;
  render();
  const el = document.querySelector(`.row[data-path="${CSS.escape(next.path)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

/** 翻页按钮。表格区被标签视图替换后会重建 DOM，必须能重新绑一次 */
function bindPager() {
  const prev = $('pgPrev');
  const next = $('pgNext');
  if (!prev || !next) return;
  prev.onclick = () => { if (S.page > 1) { S.page--; render(); } };
  next.onclick = () => { S.page++; render(); };
}

function wireTable() {
  // 表格区被标签/收藏视图替换后需要重新绑定
  bindPager();
  $('rows').addEventListener('click', (e) => {
    const op = e.target.closest('[data-op]');
    const row = e.target.closest('.row');
    if (!row) return;
    const path = row.dataset.path;
    if (op) {
      const action = op.dataset.op;
      if (action === 'open') send({ cmd: 'open', path });
      else if (action === 'reveal') send({ cmd: 'reveal', path });
      else send({ cmd: 'strip', path });
      return;
    }
    S.current = S.files.find((f) => f.path === path) || null;
    send({ cmd: 'select', path });
    render();
  });

  $('checkAll').onchange = (e) => {
    const list = visibleFiles().slice((S.page - 1) * S.size, S.page * S.size);
    list.forEach((f) => e.target.checked ? S.multi.add(f.path) : S.multi.delete(f.path));
    render();
  };

  document.querySelectorAll('.th.sortable').forEach((th) => {
    th.onclick = () => {
      const key = th.dataset.sort;
      S.sort = { key, dir: S.sort.key === key ? -S.sort.dir : 1 };
      render();
    };
  });
}

/* ---------------- 与 Rust 通信 ---------------- */
let originalListMarkup = '';

window.__ft_receive = function (raw) {
  let msg;
  try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch (e) { return; }
  switch (msg.type) {
    case 'state': applyState(msg); break;
    case 'search':
      if (S.view === 'files' && !document.querySelector('.list-card .tbody')) rebuildViewsIfNeeded();
      S.files = msg.items || [];
      if (msg.error) toast(msg.error, 'error');
      S.page = 1;
      S.multi.clear();
      render();
      break;
    case 'file':
      S.current = msg.file || null;
      render();
      break;
    case 'tagged':
    case 'renamed':
      if (msg.changes) {
        msg.changes.forEach(([oldP, newP]) => {
          const f = S.files.find((x) => x.path === oldP);
          if (f) {
            f.path = newP;
            f.name = baseName(newP);
            f.tags = taglistOf(newP);
            if (S.current && S.current.path === oldP) S.current.path = newP;
            if (S.current && S.current.path === newP) S.current.name = f.name;
          }
          if (S.multi.has(oldP)) { S.multi.delete(oldP); S.multi.add(newP); }
        });
      }
      if (msg.history) S.tags = msg.history;
      if (msg.file) S.current = msg.file;
      render();
      if (msg.text) toast(msg.text, msg.level || 'ok');
      break;
    case 'tags': S.tags = msg.items || []; S.head = msg.head || S.head; render(); break;
    case 'archive': S.archivePaths = msg.paths || []; render(); break;
    case 'settings': {
        const before = { oneLayer: !!S.settings.oneLayer, withPath: !!S.settings.withPath };
        S.settings = Object.assign(S.settings, msg.settings || {});
        render();
        // 搜索相关的开关切换后立刻重搜，免得用户以为开关没反应
        const changed = before.oneLayer !== !!S.settings.oneLayer || before.withPath !== !!S.settings.withPath;
        if (changed && S.query && S.view === 'files') { setTimeout(doSearch, 30); }
        break;
      }
    case 'detected':
      if (msg.path) {
        S.source = msg.source || '';
        S.current = S.files.find((f) => f.path === msg.path) || { path: msg.path, name: baseName(msg.path), tags: [], size: 0, modified: 0 };
        send({ cmd: 'select', path: msg.path });
        render();
      }
      break;
    case 'status': S.esReady = !!msg.esReady; S.watching = !!msg.watching; S.port = msg.port || S.port;
      if (msg.esInstance) $('instText').textContent = msg.esInstance;
      render(); break;
    case 'simple': setSimple(!!msg.on); break;
    case 'simpleMini': applyMini(!!msg.on); break;
    case 'toast': toast(msg.text, msg.level || 'info'); break;

    // 视频兜底：准备进度 / 就绪 / 失败
    case 'videoState': {
      const c = V(msg.path);
      c.state = msg.state;
      c.pct = msg.pct || 0;
      c.text = msg.text || '';
      const box = $('preview');
      const cur = S.current && S.current.path === msg.path;
      const live = cur && box.dataset.mode === 'playing';
      if (msg.dur && PL && cur) PL.dur = msg.dur;

      // 边转边播：流地址一到就换上去播，转码在后台继续
      if (msg.state === 'live') {
        c.live = msg.url;
        c.liveBase = msg.seek || 0;
        c.asked = true;
        if (c.wd) { clearTimeout(c.wd); c.wd = null; }
        if (live) {
          const v = box.querySelector('video');
          if (v && PL) {
            PL.base = msg.seek || 0;
            if (msg.dur) PL.dur = msg.dur;
            enterLive(box);
            v.src = msg.url + '&v=' + Date.now();
            try { v.load(); } catch (e) {}
            v.play().catch(() => {});
            if (PL.paint) PL.paint();
          }
          showLive(box, '转码中', 0);
        }
        break;
      }

      if (msg.state === 'ready') {
        c.ready = msg.url;
        c.asked = false;
        if (c.wd) { clearTimeout(c.wd); c.wd = null; }
        if (live) {
          const v = box.querySelector('video');
          if (v && v.getAttribute('src') !== msg.url) {
            hidePrep();
            if (PL) PL.live = false;
            v.controls = true;
            const ctl = box.querySelector('.pv-ctl');
            if (ctl) ctl.hidden = true;
            v.src = msg.url;
            try { v.load(); } catch (e) {}
            v.play().catch(() => {});
          } else {
            hidePrep();
          }
        }
      } else if (msg.state === 'done') {
        // 整片转完了：正在播的那条流不打断，只记下来给下次秒开
        c.ready = msg.url;
        c.asked = false;
        hidePrep();
      } else if (msg.state === 'working') {
        if (live) {
          if (c.live) showLive(box, '转码中', msg.pct || 0);
          else showPrep(box, msg.text || '准备中', msg.pct || 0);
        }
      } else {
        if (cur && box.dataset.mode === 'playing') showPrepErr(msg.text || '这个格式处理不了');
        else toast(msg.text || '视频准备失败', 'error');
      }
      break;
    }

    // ffmpeg 抽的封面到了：把黑着的 <video> 换成静帧
    case 'videoThumb': {
      const c = V(msg.path);
      c.thumb = msg.url;
      const box = $('preview');
      if (S.current && S.current.path === msg.path && box.dataset.mode !== 'playing'
        && S.current.preview && S.current.preview.kind === 'video') {
        renderPreview(S.current.preview);
      }
      break;
    }
  }
};

function taglistOf(path) {
  const name = baseName(path);
  const m = name.match(/^(?:\[[^\]]*\]\s*)+/) || name.match(/(?:\s*\[[^\]]*\])+$/);
  if (!m) return [];
  const out = [];
  (m[0].match(/\[([^\]]*)\]/g) || []).forEach((g) => {
    g.replace(/^\[|\]$/g, '').split(/\s+/).forEach((w) => {
      if (w && !out.includes(w)) out.push(w);
    });
  });
  return out;
}

function applyState(msg) {
  S.settings = msg.settings || {};
  S.fixedTags = msg.fixedTags || [];
  S.archivePaths = msg.archivePaths || [];
  S.esReady = !!msg.esReady;
  S.port = msg.port || 0;
  S.watching = !!msg.watching;
  S.tags = msg.history || [];
  S.size = msg.pageSize || 100;
  $('esPathText').textContent = msg.esPath || '未找到 es.exe';
  if (msg.esInstance) $('instText').textContent = msg.esInstance;
  const arg = (msg.argv && msg.argv.length > 1) ? msg.argv[1] : '';
  if (arg && !/^-{1,2}/.test(arg)) {
    $('searchInput').value = arg;
    S.query = arg;
    doSearch();
  } else {
    render();
  }
  if (msg.settings && msg.settings.simpleMode) setSimple(true);
}

function setSimple(on) {
  document.body.classList.toggle('simple-on', on);
  if (on) {
    S.settings.simpleMode = true;
    renderSimple();
    // 上次在简洁模式里是 mini，就直接回到 mini
    applyMini(!!S.settings.simpleMini);
  } else {
    S.settings.simpleMode = false;
    // 退出简洁模式高度由后端按进入前几何还原，这里不要抢着发高度
    applyMini(false, false);
    render();
  }
}

/* ---------------- mini 形态 ----------------
   只留 titlebar / 文件名 / 输入框 / 固定标签 / 两排历史标签；
   窗口高度由前端量内容后报给后端，CSS 里 .simple 是 height:auto 所以不会出现循环。 */
function applyMini(on, restoreHeight = true) {
  const was = document.body.classList.contains('simple-mini');
  document.body.classList.toggle('simple-mini', on);
  // html 那层底色也得一起摘掉，否则页面永远不透
  document.documentElement.classList.toggle('simple-mini', on);
  if (on) {
    S.miniH = 0;                 // 每次都重新量：窗口可能刚被还原过，高度不可信
    requestAnimationFrame(syncMiniHeight);
    // 页面已就绪，请后端采一张背后画面当毛玻璃底
    send({ cmd: 'frost' });
  } else {
    document.body.classList.remove('frost');
    if (was && restoreHeight) {
      S.miniH = 0;
      send({ cmd: 'simple_height', height: SIMPLE_HEIGHT });
    }
  }
}

/* Rust 采样完把 data URL 推过来；null 表示采样失败，退回整窗半透明 */
window.__ft_frost = function (url) {
  const el = document.getElementById('frost');
  if (!el) return;
  if (url && typeof url === 'string') {
    el.style.backgroundImage = `url("${url}")`;
    document.body.classList.add('frost');
  } else {
    el.style.backgroundImage = '';
    document.body.classList.remove('frost');
  }
};

function syncMiniHeight() {
  if (!document.body.classList.contains('simple-mini')) return;
  const tb = document.querySelector('.titlebar');
  const sm = document.querySelector('.simple');
  if (!tb || !sm) return;
  const h = Math.ceil(tb.getBoundingClientRect().height + sm.getBoundingClientRect().height + 2);
  if (h < 120 || h === S.miniH) return;
  S.miniH = h;
  send({ cmd: 'simple_height', height: h });
}

/* ---------------- 启动 ---------------- */
window.addEventListener('DOMContentLoaded', () => {
  hydrateIcons();
  originalListMarkup = document.querySelector('.list-card').innerHTML;
  wireEvents();
  render();
  send({ cmd: 'init' });
});