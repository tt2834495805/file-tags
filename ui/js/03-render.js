/* ---------------- 渲染 ---------------- */
function render() {
  renderNavCounts();
  renderPageHead();
  syncViewToggle();
  syncLocalFilterUI();
  renderFilterBar();
  renderExtBar();
  if (typeof renderBatchBar === 'function') renderBatchBar();
  if (S.view === 'files') { rebuildViewsIfNeeded(); renderRows(); }
  else { disconnectGridObserver(); if (S.view === 'tags') renderTagView(); }
  renderArchivePop();
  renderDetail();
  renderStatus();
  renderSimple();
}

/** 后端存档里的网格视图偏好同步到本地状态 */
function syncGridFromSettings() {
  const want = !!(S.settings && S.settings.gridMode);
  if (want === !!S.grid) return;
  S.grid = want;
  const box = $('rows');
  if (box) box.dataset.sig = '';
}

/** 结果内二次筛选控件状态：搜索框高亮、按钮文案、占位提示 */
function syncLocalFilterUI() {
  const btn = $('btnLocalFilter');
  const box = $('searchBox');
  const inp = $('searchInput');
  const on = !!S.localActive;
  if (btn) {
    btn.hidden = S.view !== 'files' || (!S.files.length && !on);
    btn.classList.toggle('on', on);
    btn.title = on ? '退出结果内筛选，恢复完整结果' : '在当前结果内二次筛选（不重新搜索）';
    const txt = btn.querySelector('.sbl-text');
    if (txt) txt.textContent = on ? '退出筛选' : '结果内';
  }
  if (box) box.classList.toggle('local-mode', on);
  if (inp) {
    inp.placeholder = on
      ? (S.files.length ? `在当前 ${S.files.length} 条结果中筛选，空格分多个词，-词排除` : '在当前结果中筛选…')
      : '搜索文件，Everything 语法，如 *.mp4 或 报告';
  }
}

/** 顶部列表 / 缩略图视图切换按钮：只在文件视图显示，并记住上次选择 */
function syncViewToggle() {
  const btn = $('btnGrid');
  if (!btn) return;
  btn.hidden = S.view !== 'files';
  const grid = !!S.grid;
  btn.innerHTML = icon(grid ? 'list' : 'grid');
  btn.title = grid ? '切换回列表视图' : '切换到缩略图视图';
  btn.setAttribute('aria-pressed', grid ? 'true' : 'false');
  btn.classList.toggle('active', grid);
}

/** 活动筛选标签条：点标签累加到这里，× 移除，可切 AND / OR */
function renderFilterBar() {
  const bar = $('filterBar');
  if (!bar) return;
  if (!S.filterTags.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML = S.filterTags
    .map((t) => `<span class="chip on">${esc(t)}<button class="x" data-filter-del="${esc(t)}" title="移除筛选">×</button></span>`)
    .join('')
    + `<span class="fb-mode">
        <button class="btn ghost sm" data-filter-mode="1">${S.filterMode === 'and' ? '同时满足' : '任一满足'}</button>
        <button class="btn ghost sm" id="filterClear">清除</button>
      </span>`;
}

/** 扩展名快速筛选条：统计基础结果里实际出现的扩展名，点击只看某类，再点取消 */
function renderExtBar() {
  const bar = $('extBar');
  if (!bar) return;
  if (S.view !== 'files') { bar.hidden = true; bar.innerHTML = ''; return; }
  const base = baseFiles();
  const map = new Map();
  for (const f of base) {
    const ext = extOfFile(f);
    if (!ext) continue;
    map.set(ext, (map.get(ext) || 0) + 1);
  }
  const items = [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (S.extFilter && !map.has(S.extFilter)) items.push([S.extFilter, 0]);
  // 只有一种类型且没开筛选就不占位置了
  if (!items.length || (items.length <= 1 && !S.extFilter)) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.innerHTML = `<span class="ext-label">类型</span>`
    + `<button class="ext-chip${!S.extFilter ? ' on' : ''}" data-ext="">全部<b>${base.length}</b></button>`
    + items.map(([ext, n]) =>
      `<button class="ext-chip${S.extFilter === ext ? ' on' : ''}" data-ext="${esc(ext)}" title="只看 .${esc(ext)} 文件">${esc(ext)}<b>${n}</b></button>`
    ).join('');
}

function renderNavCounts() {
  const total = S.files.length;
  const tagged = S.files.filter((f) => f.tags && f.tags.length).length;
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  set('cntTags', S.tags.length);
  set('cntArchive', S.archivePaths.length);
  set('segAll', total);
  set('segTagged', tagged);
  set('segUntagged', total - tagged);
  document.querySelectorAll('#segFilter .seg-item').forEach((b) =>
    b.classList.toggle('active', S.view === 'files' && b.dataset.filter === S.filter));
  document.querySelectorAll('.nav-item[data-view]').forEach((b) => {
    const sameView = b.dataset.view === S.view;
    const sameFilter = !b.dataset.filter || b.dataset.filter === S.filter;
    b.classList.toggle('active', sameView && sameFilter);
  });
}

function renderPageHead() {
  // 没有独立页头：搜索栏常显，筛选分段与搜索框同行
  const sf = $('segFilter');
  if (sf) { sf.hidden = false; sf.style.display = ''; }
  const tb = $('toolbar');
  if (tb) tb.hidden = false;
  const lbl = $('archiveLbl');
  if (lbl) lbl.textContent = '收藏路径';
}

function renderRows() {
  const list = visibleFiles();
  const pages = Math.max(1, Math.ceil(list.length / S.size));
  if (S.page > pages) S.page = pages;
  const start = (S.page - 1) * S.size;
  const slice = list.slice(start, start + S.size);
  const box = $('rows');
  const grid = !!S.grid;
  const head = $('tableHead');
  if (head) head.hidden = grid;
  box.classList.toggle('grid', grid);

  // 行 / 卡片内容签名：路径 + 标签 + 查询词。没变就只补选中 / 勾选状态，不重建整表 DOM
  let sig = grid ? 'g\u0004' : 'l\u0004';
  for (let i = 0; i < slice.length; i++) {
    const f = slice[i];
    sig += f.path + '\u0002' + (f.tags || []).join('\u0001') + '\u0003';
  }
  sig = S.query + '\u0004' + (S.localActive ? (S.localQuery || '') : '') + '\u0004' + (S.searching ? '1' : '0') + '\u0004' + slice.length + '\u0004' + sig;

  if (slice.length && sig === box.dataset.sig) {
    patchRowStates(box, slice);
    if (grid) observeGridThumbs(box);
  } else {
    box.dataset.sig = sig;
    disconnectGridObserver();
    if (!slice.length) {
      const localFiltered = !!(S.localActive && S.localQuery);
      const filtered = !!(S.query || (S.filterTags && S.filterTags.length));
      box.innerHTML = S.searching
        ? `<div class="empty">正在搜索…</div>`
        : localFiltered
          ? `<div class="empty">当前结果里没有匹配的文件<br /><span>换个筛选词，或点搜索框里的「退出筛选」恢复完整结果</span></div>`
          : S.extFilter && baseFiles().length
            ? `<div class="empty">当前扩展名筛选下没有文件<br /><span>点上方「全部」或再点一次扩展名取消筛选</span></div>`
            : filtered
              ? `<div class="empty">没有找到匹配的文件<br /><span>换个关键词，或检查 Everything 是否在索引这个位置</span></div>`
              : `<div class="empty">还没有结果<br /><span>输入关键词搜索，或先在资源管理器 / Arke 里选中文件后打开监听</span></div>`;
    } else if (grid) {
      box.innerHTML = slice.map(gridCardHtml).join('');
      observeGridThumbs(box);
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
            <div class="fname" title="${esc(f.path)}">${highlight(f.name, highlightQuery())}</div>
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
  }

  $('pgInfo').textContent = `共 ${list.length} 项${S.localActive && S.localQuery ? '（结果内筛选）' : ''}${S.multi.size ? ` · 已选 ${S.multi.size}` : ''}`;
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

function mediaUrl(path) {
  if (!S.port) return '';
  return `http://127.0.0.1:${S.port}/file?path=${encodeURIComponent(path)}`;
}

/** 缩略图网格里的单个文件卡片 */
function gridCardHtml(f) {
  const kind = kindOf(f.name);
  const c = kind === 'vid' ? V(f.path) : null;
  const tags = f.tags || [];
  const shown = tags.slice(0, 2).map((t) => `<span class="tag-mini">${esc(t)}</span>`).join('');
  const more = tags.length > 2 ? `<span class="more">+${tags.length - 2}</span>` : '';
  const isCur = S.current && S.current.path === f.path ? ' current' : '';
  const checked = S.multi.has(f.path) ? ' checked' : '';
  let media = '';
  let hasThumb = false;
  if (kind === 'img') {
    const u = mediaUrl(f.path);
    hasThumb = !!u;
    media = u
      ? `<div class="gplaceholder img">${icon('image')}</div><img loading="lazy" decoding="async" src="${esc(u)}" alt="" />`
      : `<div class="gplaceholder img">${icon('image')}</div>`;
  } else if (kind === 'vid') {
    if (c && c.thumb) {
      hasThumb = true;
      media = `<div class="gplaceholder vid">${icon('video')}</div><img loading="lazy" decoding="async" src="${esc(c.thumb)}" alt="" />`;
    } else {
      media = `<div class="gplaceholder vid">${icon('video')}</div>`;
    }
  } else {
    const ico = kind === 'file' ? 'file' : kind;
    media = `<div class="gplaceholder ${kind}">${icon(ico)}</div>`;
  }
  const need = kind === 'vid' && !hasThumb ? ' data-need-thumb="1"' : '';
  const play = kind === 'vid' ? `<span class="gplay">▶</span>` : '';
  const ext = (extOfFile(f) || '文件').toUpperCase();
  return `<div class="gcard${isCur}" data-path="${esc(f.path)}" data-kind="${kind}"${need}>
    <div class="gthumb${hasThumb ? ' has-thumb' : ''}">
      <div class="gthumb-media">${media}</div>
      ${play}
      <input class="gcheck" type="checkbox" data-check="${esc(f.path)}"${checked} title="勾选" />
      <div class="gops">
        <button class="gop" data-op="open" title="打开">${icon('play')}</button>
        <button class="gop" data-op="reveal" title="在资源管理器中显示">${icon('folder-open')}</button>
        <button class="gop" data-op="strip" title="清空标签">${icon('trash')}</button>
      </div>
    </div>
    <div class="gname" title="${esc(f.path)}">${highlight(f.name, highlightQuery())}</div>
    <div class="gtags">${shown}${more}</div>
    <div class="gmeta"><span>${esc(ext)}</span><span>${fmtSize(f.size)}</span></div>
  </div>`;
}

/* 视频缩略图懒加载：只给滚进可视区的卡片抽帧，最多同时 2 个，避免一次拉起一堆 ffmpeg */
let gridIO = null;
let gridThumbQueue = [];
let gridThumbBusy = 0;
const GRID_THUMB_LIMIT = 2;
const GRID_THUMB_TIMEOUT = 9000;

function disconnectGridObserver() {
  if (gridIO) { gridIO.disconnect(); gridIO = null; }
}

function observeGridThumbs(box) {
  if (!box || !S.grid) return;
  // 缩略图加载失败时移除 img，露出底下的占位图标
  box.querySelectorAll('.gthumb-media img').forEach((img) => {
    if (img.dataset.bound) return;
    img.dataset.bound = '1';
    img.addEventListener('error', () => img.remove(), { once: true });
  });
  const nodes = box.querySelectorAll('.gcard[data-need-thumb="1"]:not([data-thumb-obs])');
  if (!nodes.length) return;
  if (!('IntersectionObserver' in window)) {
    [...nodes].slice(0, 12).forEach((el) => { el.dataset.thumbObs = '1'; requestGridThumb(el.dataset.path); });
    return;
  }
  if (!gridIO || gridIO.__box !== box) {
    disconnectGridObserver();
    gridIO = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        const el = en.target;
        gridIO && gridIO.unobserve(el);
        el.dataset.thumbObs = '1';
        requestGridThumb(el.dataset.path);
      });
    }, { root: box, rootMargin: '160px' });
    gridIO.__box = box;
  }
  nodes.forEach((el) => { el.dataset.thumbObs = '1'; gridIO.observe(el); });
}

function requestGridThumb(path) {
  if (!path) return;
  const c = V(path);
  if (c.thumb || c.thumbAsked || c.thumbQueued) return;
  c.thumbQueued = true;
  gridThumbQueue.push(path);
  pumpGridThumbs();
}

function pumpGridThumbs() {
  while (gridThumbBusy < GRID_THUMB_LIMIT && gridThumbQueue.length) {
    const path = gridThumbQueue.shift();
    const c = V(path);
    c.thumbQueued = false;
    if (c.thumb || c.thumbAsked) continue;
    c.thumbAsked = true;
    c.thumbInFlight = true;
    gridThumbBusy++;
    send({ cmd: 'video_thumb', path });
    c.thumbTimer = setTimeout(() => {
      if (!c.thumbInFlight) return;
      c.thumbInFlight = false;
      gridThumbBusy = Math.max(0, gridThumbBusy - 1);
      pumpGridThumbs();
    }, GRID_THUMB_TIMEOUT);
  }
}

function signalGridThumbDone(path) {
  const c = V(path);
  if (c.thumbTimer) { clearTimeout(c.thumbTimer); c.thumbTimer = null; }
  if (c.thumbInFlight) {
    c.thumbInFlight = false;
    gridThumbBusy = Math.max(0, gridThumbBusy - 1);
  }
  pumpGridThumbs();
}

function updateGridThumb(path, url) {
  document.querySelectorAll('.gcard').forEach((el) => {
    if (el.dataset.path !== path) return;
    const thumb = el.querySelector('.gthumb');
    if (!thumb) return;
    thumb.classList.add('has-thumb');
    const media = thumb.querySelector('.gthumb-media');
    if (media) {
      media.querySelectorAll('img').forEach((x) => x.remove());
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = '';
      img.src = url;
      img.addEventListener('error', () => img.remove(), { once: true });
      media.appendChild(img);
    }
    el.removeAttribute('data-need-thumb');
  });
}

/** 行内容没变时只同步「当前行 / 勾选」两个状态，避免整表 innerHTML 重建 */
function patchRowStates(box, slice) {
  const rows = box.children;
  for (let i = 0; i < slice.length; i++) {
    const f = slice[i];
    const el = rows[i];
    if (!el || !el.classList || !(el.classList.contains('row') || el.classList.contains('gcard'))) continue;
    const cur = !!(S.current && S.current.path === f.path);
    if (el.classList.contains('current') !== cur) el.classList.toggle('current', cur);
    const cb = el.querySelector('input[data-check]');
    if (cb) {
      const on = S.multi.has(f.path);
      if (cb.checked !== on) cb.checked = on;
    }
  }
}

/** 文件名高亮用：合并原始搜索词和当前结果内筛选词（排除 -词 这类否定词） */
function highlightQuery() {
  const parts = [];
  if (S.query) parts.push(S.query);
  if (S.localActive && S.localQuery) {
    S.localQuery.split(/\s+/).forEach((w) => {
      if (w && w[0] !== '-' && w[0] !== '!') parts.push(w);
    });
  }
  return parts.join(' ');
}

/** 高亮命中：多词逐个匹配（大小写不敏感），Everything 语法字符当普通文本不参与高亮 */
function highlight(name, q) {
  if (!q) return esc(name);
  const words = q
    .split(/\s+/)
    .map((w) => w.replace(/^[!^]+/, '').replace(/\$$/, ''))
    .filter((w) => w.length > 0 && !/[\\/:*?"<>|()]/.test(w));
  if (!words.length) return esc(name);
  const lower = name.toLowerCase();
  const marks = new Array(name.length).fill(false);
  words.forEach((w) => {
    const wl = w.toLowerCase();
    let from = 0;
    while (from <= lower.length - wl.length) {
      const idx = lower.indexOf(wl, from);
      if (idx < 0) break;
      for (let k = idx; k < idx + wl.length; k++) marks[k] = true;
      from = idx + wl.length;
    }
  });
  let out = '';
  let i = 0;
  while (i < name.length) {
    const on = marks[i];
    let j = i;
    while (j < name.length && marks[j] === on) j++;
    out += on ? '<b>' + esc(name.slice(i, j)) + '</b>' : esc(name.slice(i, j));
    i = j;
  }
  return out;
}

/** 搜索框下拉的最近搜索词 */
function renderSearchHist() {
  const box = $('searchHistPop');
  if (!box) return;
  const raw = ($('searchInput').value || '').trim().toLowerCase();
  const all = S.searchHistory || [];
  const list = all.filter((q) => !raw || q.toLowerCase().includes(raw)).slice(0, 10);
  if (!all.length) {
    box.innerHTML = `<div class="hp-head"><span>最近搜索</span><span class="hp-empty">还没有记录</span></div>`;
  } else if (!list.length) {
    box.innerHTML = `<div class="hp-head"><span>最近搜索</span><span class="hp-empty">没有匹配的记录</span></div>`;
  } else {
    box.innerHTML =
      `<div class="hp-head"><span>最近搜索</span><button class="link" id="histClear">清空</button></div>` +
      list
        .map(
          (q) =>
            `<div class="hp-row" data-hist="${esc(q)}" title="${esc(q)}">${icon('search')}<span>${esc(q)}</span></div>`
        )
        .join('');
  }
}

function toggleSearchHist(open) {
  const box = $('searchHistPop');
  if (!box) return;
  const on = open === undefined ? box.hidden : !!open;
  box.hidden = !on;
  if (on) renderSearchHist();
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
  if ($('ctxMenuDot')) $('ctxMenuDot').classList.toggle('on', !!S.ctxMenu);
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

  const none = S.detailMode === 'none';
  $('detailEmpty').style.display = none ? '' : 'none';
  $('detailMain').hidden = none;
  // 没选中文件也保留历史标签区，方便直接查看 / 切换 / 改名标签
  $('histBlock').hidden = false;
  $('detailBody').classList.toggle('none', none);
  renderSwitches();

  if (none) {
    $('detailTitle').textContent = '文件详情';
    renderDetailHistory();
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
  if (batch) { $('preview').className = 'preview'; $('previewWrap').classList.remove('has-pv'); }

  if (!batch) {
    // 换文件时若正在内嵌播放，先停下再重建预览
    if ($('preview').dataset.mode === 'playing' && $('preview').dataset.path !== file.path) stopInline();
    $('nameInput').value = file.name;
    if (S.settings.openPreview) renderPreview(file.preview || null);
    else { $('preview').className = 'preview'; $('previewWrap').classList.remove('has-pv'); }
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

  // 固定标签只随 S.fixedTags 变化；字母排只随首字母变化；历史标签只随标签列表变化。
  // 每次渲染都重建几百个 chip 的 innerHTML 是之前列表卡顿的主要来源之一。
  const fixedSig = (S.fixedTags || []).join('\u0001');
  if ($('fixedTags').dataset.sig !== fixedSig) {
    $('fixedTags').dataset.sig = fixedSig;
    $('fixedTags').innerHTML = S.fixedTags.map((t) => `<span class="chip ghost" data-add-tag="${esc(t)}">${esc(t)}</span>`).join('')
      + `<span class="chip ghost" data-add-tag="__today__">日期</span>`;
  }

  renderDetailHistory();
  renderSwitches();
}

function renderDetailHistory() {
  const lettersSig = S.head || '*';
  if ($('letters').dataset.sig !== lettersSig) {
    $('letters').dataset.sig = lettersSig;
    $('letters').innerHTML = '*ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) =>
      `<button class="letter${l === S.head ? ' active' : ''}" data-letter="${l}">${l}</button>`).join('');
  }

  const histSig = (S.tagsRev || 0) + '|' + (S.head || '*') + '|' + (S.tags || []).length;
  if ($('historyTags').dataset.sig !== histSig) {
    $('historyTags').dataset.sig = histSig;
    $('historyTags').innerHTML = S.tags.map(([t, n, py, full]) =>
      `<span class="chip" data-add-tag="${esc(t)}" data-tag="${esc(t)}" data-py="${esc(py || '')}" data-full="${esc(full || '')}">${esc(t)}<b>${n}</b></span>`).join('')
      || '<span class="cell-muted">暂无历史标签</span>';
  }
}

/** 三个配置开关与选中状态无关，空态也要显示真实状态 */
function renderSwitches() {
  const vals = {
    tagOnHead: !!S.settings.tagOnHead,
    tagCache: !!S.settings.tagCache,
    openPreview: !!S.settings.openPreview,
    simpleAutoplay: S.settings.simpleAutoplay !== false,
  };
  document.querySelectorAll('.opt-item').forEach((b) => {
    const on = !!vals[b.dataset.opt];
    b.classList.toggle('on', on);
    const dot = b.querySelector('.dot');
    if (dot) dot.className = 'dot ' + (on ? 'green' : 'gray');
    b.title = `${b.textContent.trim()}：${on ? '开' : '关'}`;
  });
}

/** 切换预览块的显示状态，并同步高度拖拽条（只有预览在显示时才露出） */
function setPreviewShown(box, on, cls) {
  box.className = 'preview' + (on ? ' on' + (cls ? ' ' + cls : '') : '');
  const wrap = $('previewWrap');
  if (wrap) wrap.classList.toggle('has-pv', !!on);
  if (!on) box.innerHTML = '';
}

const normalAuto = { last: '', done: '' };

function renderPreview(pv) {
  const box = $('preview');
  const curPath = (S.current && S.current.path) || '';
  if (curPath && curPath !== normalAuto.last) { normalAuto.last = curPath; normalAuto.done = ''; }
  // 正在内嵌播放时不重建，否则一打标签视频就断了
  if (box.dataset.mode === 'playing') return;
  if (!pv) {
    // 预览开着就保持占位，不因切到不可预览 / 尚未取回的文件而塌陷抖动
    setPreviewShown(box, true, '');
    box.title = '';
    box.innerHTML = `<div class="pv-note">正在加载预览…</div>`;
    return;
  }
  if (!pv.url) { setPreviewShown(box, true, ''); box.title = ''; box.innerHTML = `<div class="pv-note">这个文件没有内置预览</div>`; return; }
  if (pv.kind === 'image') {
    setPreviewShown(box, true, 'image');
    box.title = '点击放大查看';
    box.innerHTML = `<img src="${pv.url}" alt="" />`;
  } else if (pv.kind === 'video') {
    // 缩略图不放控制条，点一下在详情卡片上直接播
    const path = (S.current && S.current.path) || '';
    const c = V(path);
    setPreviewShown(box, true, '');
    box.title = '点击在程序内播放';
    const cover = `<div class="pv-play"><i>▶</i></div><span class="pv-badge">点击播放</span>`;
    if (c.thumb) {
      // 原生渲染不出首帧（mkv/avi/wmv/hevc…）：用 ffmpeg 抽的封面顶上
      box.innerHTML = `<img src="${c.thumb}" alt="" />` + cover;
    } else {
      box.innerHTML = `<video src="${pv.url}" muted preload="auto" playsinline></video>` + cover;
      watchFrame(box, path);
    }
    // 自动播放（与简洁模式共用设置）：切换到视频时自动内嵌起播
    if (S.settings.simpleAutoplay !== false && normalAuto.done !== path) {
      normalAuto.done = path;
      playInline();
    }
  } else if (pv.kind === 'text') {
    setPreviewShown(box, true, pv.ext === 'md' ? 'md' : 'text');
    box.title = '点击放大查看';
    renderTextPreview(box, (S.current && S.current.path) || '', pv);
  } else {
    // 不可预览的类型也用同高占位，切换文件时详情区不跳动
    setPreviewShown(box, true, '');
    box.title = '';
    box.innerHTML = `<div class="pv-note">这个文件没有内置预览</div>`;
  }
}

/* ---- 文本 / Markdown 预览 ---- */
function T(path) {
  if (!path) return {};
  if (!S.tcache[path]) S.tcache[path] = {};
  return S.tcache[path];
}

/* 大文本预览上限：预览服务只发前 512KB，前端再按行数 / 字符数截断，避免超大日志卡住渲染 */
const PREVIEW_TEXT_BYTES = 512 * 1024;
const PREVIEW_TEXT_LINES = 2000;
const PREVIEW_TEXT_MAX = 200000;

/** 截断文本并给出「已截断」提示；totalBytes 是服务端返回的文件总大小 */
function cutPreviewText(raw, totalBytes, receivedBytes) {
  const bytesCut = totalBytes > 0 && totalBytes > receivedBytes;
  let text = raw.replace(/\r\n?/g, '\n');
  let cutLine = false;
  let cutChar = false;
  const lines = text.split('\n');
  if (lines.length > PREVIEW_TEXT_LINES) {
    text = lines.slice(0, PREVIEW_TEXT_LINES).join('\n');
    cutLine = true;
  }
  if (text.length > PREVIEW_TEXT_MAX) {
    text = text.slice(0, PREVIEW_TEXT_MAX);
    cutChar = true;
  }
  const truncated = bytesCut || cutLine || cutChar;
  let note = '';
  if (truncated) {
    let scope;
    if (cutChar) scope = `仅预览前 ${PREVIEW_TEXT_MAX / 10000} 万字符`;
    else if (cutLine) scope = `仅预览前 ${PREVIEW_TEXT_LINES} 行`;
    else scope = `仅预览前 ${Math.round(PREVIEW_TEXT_BYTES / 1024)} KB`;
    note = `已截断：${scope}${totalBytes > 0 ? `（文件共 ${fmtSize(totalBytes)}）` : ''}`;
  }
  return { text, note, truncated };
}

function truncBanner(note) {
  return note ? `<div class="pv-trunc">${esc(note)}</div>` : '';
}

/** 取文本内容（带缓存）；cb 收 null 表示加载失败 */
function ensureText(path, pv, cb) {
  const c = T(path);
  if (c.text !== undefined) { cb(c.text); return; }
  if (c.error) { cb(null); return; }
  if (c.loading) { setTimeout(() => ensureText(path, pv, cb), 60); return; }
  c.loading = true;
  fetch(pv.url)
    .then((r) => {
      if (!r.ok && r.status !== 206) throw new Error('http ' + r.status);
      const cr = r.headers.get('Content-Range') || '';
      const m = cr.match(/\/(\d+)\s*$/);
      const total = m ? Number(m[1]) : 0;
      return r.arrayBuffer().then((buf) => {
        const bytes = new Uint8Array(buf);
        // 512KB 边界可能切断一个多字节字符，去掉末尾的替换符
        const raw = new TextDecoder('utf-8').decode(bytes).replace(/\uFFFD+$/, '');
        const shaped = cutPreviewText(raw, total, bytes.length);
        c.text = shaped.text;
        c.note = shaped.note;
        c.loading = false;
        cb(c.text);
      });
    })
    .catch(() => { c.loading = false; c.error = true; cb(null); });
}

function renderTextPreview(box, path, pv) {
  ensureText(path, pv, (t) => {
    if (!S.current || S.current.path !== path) return;
    if (box.dataset.mode === 'playing') return;
    if (t == null) {
      box.innerHTML = `<div class="pv-note-light">无法读取文本预览，点右侧「打开」用系统程序查看</div>`;
      return;
    }
    const note = T(path).note || '';
    if (pv.ext === 'md') {
      box.innerHTML = truncBanner(note) + `<div class="pv-md">${renderMarkdown(t)}</div>`;
    } else {
      box.innerHTML = truncBanner(note) + `<pre class="pv-text"></pre>`;
      box.querySelector('.pv-text').textContent = t;
    }
  });
}

/** 极简 Markdown 渲染：按行判断块级语法，行内文本统一转义后再拼固定白名单标签 */
function renderMarkdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  let html = '';
  let inCode = false;
  let listTag = '';
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      if (inCode) { html += '</code></pre>'; inCode = false; }
      else {
        if (listTag) { html += `</${listTag}>`; listTag = ''; }
        html += '<pre><code>';
        inCode = true;
      }
      continue;
    }
    if (inCode) { html += esc(raw) + '\n'; continue; }
    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      if (listTag) { html += `</${listTag}>`; listTag = ''; }
      const lv = Math.min(3, h[1].length);
      html += `<h${lv}>${inline(h[2])}</h${lv}>`;
      continue;
    }
    const lm = raw.match(/^\s*([-*+]|\d+\.)\s+(.*)$/);
    if (lm) {
      const want = /\d/.test(lm[1]) ? 'ol' : 'ul';
      if (listTag && listTag !== want) { html += `</${listTag}>`; listTag = ''; }
      if (!listTag) { listTag = want; html += `<${want}>`; }
      html += `<li>${inline(lm[2])}</li>`;
      continue;
    }
    if (listTag) { html += `</${listTag}>`; listTag = ''; }
    if (/^\s*>\s?/.test(raw)) { html += `<blockquote>${inline(raw.replace(/^\s*>\s?/, ''))}</blockquote>`; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(raw)) { html += '<hr>'; continue; }
    if (!raw.trim()) continue;
    html += `<p>${inline(raw)}</p>`;
  }
  if (inCode) html += '</code></pre>';
  if (listTag) html += `</${listTag}>`;
  return html;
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

/* 当前可见的预览块：普通模式用 #preview，简洁模式用 #smPreview */
function pvBox() {
  return document.body.classList.contains('simple-on') ? $('smPreview') : $('preview');
}

/* 视频：就在预览块里播，尺寸跟着卡片走，不遮挡下面的标签 */
function playInline() {
  const f = S.current;
  if (!f || !f.preview || !f.preview.url || f.preview.kind !== 'video') return;
  const box = pvBox();
  const c = V(f.path);
  box.dataset.mode = 'playing';
  box.dataset.path = f.path;
  // 直接钉死 class：避免残留 empty / image 等样式给预览块加上 padding，导致视频只占中间一小块
  box.className = 'sm-pv video playing';
  box.title = '';
  // 进度条单独放在画面下方：只保留一条可拖动的进度条，画面不再叠其它控件
  box.innerHTML = `<video class="pv-video" playsinline preload="auto"></video>`
    + `<div class="pv-center" hidden><i>▶</i></div>`
    + `<div class="pv-ctl">`
    + `<div class="pv-track"><i class="pv-buf"></i><i class="pv-fill"></i><i class="pv-knob"></i>`
    + `<span class="pv-hint" hidden></span></div>`
    + `</div>`
    + `<button class="pv-stop" title="停止，回到首帧">×</button>`;
  const v = box.querySelector('video');
  box.querySelector('.pv-stop').onclick = stopInline;
  PL = { path: f.path, base: 0, dur: 0, live: false, dragging: false };
  bindVideoMem(f.path, v);
  bindCtl(box, v);
  const resumeSec = getVideoPos(f.path);

  // 已经换过容器 / 整片转完过：成品能随意拖，仍然用下方独立进度条，不叠原生控制条
  if (c.ready) {
    PL.live = false;
    showProgress(box);
    v.src = c.ready;
    applyResume(v, f.path);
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
    // 有上次播放位置：流起来后从该点重新起一条（边转边播也支持跳）
    if (resumeSec > 3) setTimeout(() => {
      if (PL && PL.path === f.path && !PL.jumped) { PL.jumped = true; jumpTo(resumeSec); }
    }, 400);
    return;
  }
  c.live = null;
  c.liveBase = 0;
  c.asked = false;

  // 先赌一把：浏览器自己就能播（mp4/h264 之类），那就用原生控制条
  v.src = f.preview.url;
  applyResume(v, f.path);
  let ok = false;
  // 有些 HEVC 之类的文件浏览器能解出音轨、但画面是空的（videoWidth 一直是 0），
  // 不能只等 loadeddata/error 判断，否则会一直只有声音不触发 ffmpeg 兜底
  const fallback = () => {
    if (ok) return;
    if (c.wd) { clearTimeout(c.wd); c.wd = null; }
    try { v.pause(); } catch (e) {}
    askPrepare(f.path, box, 0);
  };
  v.addEventListener('loadedmetadata', () => {
    if (!v.videoWidth) fallback();
  });
  // 画面出来之前先不显示进度条，免得和底部的准备进度条叠在一起
  v.addEventListener('loadeddata', () => {
    if (!v.videoWidth) { fallback(); return; }
    ok = true;
    if (PL && PL.live) return;
    showProgress(box);
    hidePrep();
  });
  c.wd = setTimeout(() => { c.wd = null; if (!ok) fallback(); }, 2500);
  v.onerror = fallback;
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
  const mute = ctl.querySelector('.pv-mute');
  const vol = ctl.querySelector('.pv-vol');

  // 音量 / 静音按钮与滑块：状态由 bindVideoMem 的 volumechange 统一写进 store.json
  const paintVol = () => {
    if (mute) {
      mute.classList.toggle('off', !!v.muted);
      mute.title = v.muted ? '取消静音' : '静音';
    }
    if (vol) vol.value = v.muted ? 0 : (isFinite(v.volume) ? v.volume : 1);
  };
  if (mute) mute.addEventListener('click', (e) => {
    e.stopPropagation();
    if (v.muted) {
      v.muted = false;
      if (!(v.volume > 0.001)) v.volume = (+S.vmem.vol > 0.001 ? +S.vmem.vol : 0.8);
    } else {
      v.muted = true;
    }
    paintVol();
  });
  if (vol) vol.addEventListener('input', () => {
    const x = Math.max(0, Math.min(1, +vol.value || 0));
    v.volume = x;
    v.muted = x <= 0.001;
    paintVol();
  });
  v.addEventListener('volumechange', paintVol);
  paintVol();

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
    if (time) time.textContent = fmtDur(cur) + ' / ' + (dur > 0 ? fmtDur(dur) : '--:--');
    center.hidden = !v.paused;
    if (tog) tog.textContent = v.paused ? '▶' : '❚❚';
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
  if (center) center.onclick = toggle;
  if (tog) tog.onclick = (e) => { e.stopPropagation(); toggle(); };
  v.addEventListener('click', toggle);
}

/* 直接可播 / 转码完成：禁用原生控制条，统一显示画面下方的独立进度条 */
function showProgress(box) {
  const v = box && box.querySelector('video');
  const ctl = box && box.querySelector('.pv-ctl');
  if (v) v.controls = false;
  if (ctl) ctl.hidden = false;
  if (PL && PL.paint) PL.paint();
}

/* 拖到某个位置：成品直接 seek；还在转的流让后端从该点重新起转 */
function jumpTo(sec) {
  const f = S.current;
  const box = pvBox();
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
      showProgress(box);
      v.src = c.ready;
      try { v.load(); } catch (e) {}
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    }
    return;
  }
  // 续播：兜底转码流不支持原生 seek，直接让后端从上次位置起转
  if (!(seek > 0.05) && !c.live) {
    const rp = getVideoPos(path);
    if (rp > 3) seek = rp;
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
  const box = pvBox();
  if (!box || box.dataset.mode !== 'playing') { toast(text, 'error'); return; }
  const el = prepLayer(box);
  el.classList.add('err');
  el.querySelector('.t').textContent = text + '；可以用「打开」交给系统播放器';
  el.querySelector('.bar').style.display = 'none';
}

function hidePrep() {
  const el = pvBox().querySelector('.pv-prep');
  if (el) el.remove();
}

function stopInline() {
  const box = pvBox();
  const stoppedPath = box.dataset.path || '';
  const c = S.current ? V(S.current.path) : null;
  if (c && c.wd) { clearTimeout(c.wd); c.wd = null; }
  box.dataset.mode = '';
  delete box.dataset.path;
  box.classList.remove('playing');
  const v = box.querySelector('video');
  if (v) {
    try { if (typeof v._savePos === 'function') v._savePos(); } catch (e) {}
    try { v.pause(); } catch (e) {}
    v.removeAttribute('src');
    try { v.load(); } catch (e) {}
  }
  PL = null;
  if (document.body.classList.contains('simple-on')) {
    // 手动停止 / 离开当前文件后，别在同一文件上自动重播；切到别的文件仍会正常自动播
    simpleAuto.last = stoppedPath;
    simpleAuto.done = stoppedPath;
    renderSimplePreview();
  } else {
    normalAuto.last = stoppedPath;
    normalAuto.done = stoppedPath;
    if (S.current && S.current.preview) renderPreview(S.current.preview);
    else setPreviewShown(box, false);
  }
}

/* 图片 / 文本：铺满详情卡片放大看 */
function openView() {
  const f = S.current;
  if (!f || !f.preview || !f.preview.url || f.preview.kind === 'none') {
    toast('这个文件没有内置预览', 'error');
    return;
  }
  if (f.preview.kind === 'video') { playInline(); return; }
  const img = $('viewImg');
  const vid = $('viewVideo');
  const txt = $('viewText');
  $('viewName').textContent = f.name;
  vid.hidden = true;
  try { vid.pause(); } catch (e) {}
  img.hidden = true;
  img.removeAttribute('src');
  txt.hidden = true;
  txt.className = '';
  txt.innerHTML = '';
  $('viewLayer').dataset.path = f.path;
  $('viewLayer').hidden = false;

  if (f.preview.kind === 'text') {
    const md = f.preview.ext === 'md';
    txt.hidden = false;
    txt.className = md ? 'pv-md' : '';
    txt.innerHTML = `<div class="pv-note-light">正在读取…</div>`;
    const path = f.path;
    ensureText(path, f.preview, (t) => {
      if ($('viewLayer').hidden || $('viewLayer').dataset.path !== path) return;
      if (t == null) { txt.innerHTML = `<div class="pv-note-light">无法读取这个文本文件</div>`; return; }
      const note = T(path).note || '';
      if (md) txt.innerHTML = truncBanner(note) + renderMarkdown(t);
      else {
        txt.innerHTML = truncBanner(note) + `<pre class="pv-text-wrap"></pre>`;
        txt.querySelector('.pv-text-wrap').textContent = t;
      }
    });
    $('viewTip').textContent = md
      ? 'Markdown 渲染预览；← → 切换相邻文件；「系统程序」可用外部编辑器打开原文件。'
      : '纯文本预览；← → 切换相邻文件；「系统程序」可用外部编辑器打开原文件。';
    syncViewNav();
    return;
  }

  img.hidden = false;
  img.src = f.preview.url;
  $('viewTip').textContent = '原比例缩放显示；← → 切换相邻文件；「系统程序」可用外部看图工具打开。';
  syncViewNav();
}

/** 放大预览里可以左右翻看的文件：当前可见列表中能内置放大预览的图片 / 文本文件。
    搜索结果项里没有 preview 字段（只有选中后才下发），这里按后缀 / 大小判断，与后端 preview_json 保持一致。 */
const PV_IMG_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'];
const PV_TXT_EXT = ['txt', 'log', 'md', 'json', 'xml', 'csv', 'ini', 'bat', 'cmd', 'rs', 'js', 'css', 'html', 'py', 'java', 'toml', 'yml', 'yaml'];
function canLayerPreview(f) {
  if (f.preview) return f.preview.kind === 'image' || f.preview.kind === 'text';
  const name = f.name || baseName(f.path) || '';
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (PV_IMG_EXT.includes(ext)) return true;
  if (PV_TXT_EXT.includes(ext)) return true;
  return false;
}

function previewNavList() {
  return visibleFiles().filter(canLayerPreview);
}

/** 等待新选中的文件详情回来后再打开放大预览（避免拿到还没带 preview 的旧对象） */
let pendingViewOpen = false;

/** 同步放大预览的「上一个 / 下一个」按钮可用状态和序号 */
function syncViewNav() {
  const list = previewNavList();
  const idx = list.findIndex((f) => S.current && f.path === S.current.path);
  const prev = $('viewPrev');
  const next = $('viewNext');
  if (prev) prev.disabled = idx <= 0;
  if (next) next.disabled = idx < 0 || idx >= list.length - 1;
  if ($('viewPos')) $('viewPos').textContent = idx >= 0 ? `${idx + 1} / ${list.length}` : '';
}

/** 放大预览里切到上一个 / 下一个可预览文件（保持预览层打开） */
function openViewAt(delta) {
  if ($('viewLayer').hidden) return false;
  const list = previewNavList();
  const idx = list.findIndex((f) => S.current && f.path === S.current.path);
  if (idx < 0) return false;
  const ni = idx + delta;
  if (ni < 0 || ni >= list.length) return false;
  closeView();
  pendingViewOpen = true;
  setCurrentFile(list[ni]);
  return true;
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
  const txt = $('viewText');
  if (txt) { txt.innerHTML = ''; txt.hidden = true; txt.className = ''; }
  delete $('viewLayer').dataset.path;
  $('viewLayer').hidden = true;
}

const PV_TIP = 'mp4 / m4v / webm 可直接播放；mkv、avi 等封装 WebView2 解不了，请用「系统程序」交给本地播放器。';

function renderSimple() {
  const file = S.current;
  $('smFile').textContent = file ? file.name : '等待资源管理器 / Arke 选中文件…';
  $('smFile').title = '按空格把当前文件暂存 / 取消暂存；暂存后打的标签会一起加到它们身上';
  if ($('smSrc')) $('smSrc').textContent = file ? (S.source || '') : '';
  const stash = S.simpleStash || [];
  const st = $('smStash');
  if (st) {
    st.hidden = !stash.length;
    if (stash.length) {
      const cur = file && stash.indexOf(file.path) >= 0;
      st.innerHTML = `<span>已暂存 ${stash.length} 个文件${cur ? '（当前已在内，空格取消）' : ''}</span><button class="btn ghost sm" data-stash-clear>清空</button>`;
    }
  }
  $('smTags').innerHTML = file ? (file.tags || []).map((t) =>
    `<span class="chip">${esc(t)}<button class="x" data-del-tag="${esc(t)}">×</button></span>`).join('') : '';
  $('smFixed').innerHTML = S.fixedTags.map((t) => `<span class="chip ghost" data-add-tag="${esc(t)}">${esc(t)}</span>`).join('')
    + `<span class="chip ghost" data-add-tag="__today__">日期</span>`;
  $('smHistory').innerHTML = S.tags.slice(0, 40).map(([t, n, py, full]) =>
    `<span class="chip" data-add-tag="${esc(t)}" data-tag="${esc(t)}" data-py="${esc(py || '')}" data-full="${esc(full || '')}">${esc(t)}<b>${n}</b></span>`).join('')
    || '<span class="cell-muted">暂无历史标签</span>';
  // 文件名/标签换行会改变内容高度，mini 下跟着重贴窗口
  renderSimplePreview();
  requestAnimationFrame(() => {
    if (typeof refreshMiniLayout === 'function') refreshMiniLayout();
    else syncMiniHeight();
  });
  if (document.body.classList.contains('float-on') && S.floatAnchorPending) {
    scheduleFloatAnchor();
  }
  syncFloatBtn();
}

function syncFloatBtn() {
  const b = $('smFloat');
  if (!b) return;
  const on = document.body.classList.contains('float-on');
  b.classList.toggle('active', on);
  b.title = on
    ? '取消悬浮跟随：窗口固定在当前位置'
    : '悬浮跟随：保留当前简洁 / mini 样式，选中新文件时在鼠标旁弹出';
}

let simpleAuto = { last: '', done: '' };

/** 简洁模式（非 mini）的预览区：图片 / 文本直接看，视频点一下就在卡片里播 */
function renderSimplePreview(forceAuto) {
  if (forceAuto) simpleAuto.done = '';
  const box = $('smPreview');
  if (!box) return;
  const toggle = $('smPvToggle');
  const want = S.settings.simplePreview !== false;
  if (toggle) toggle.classList.toggle('off', !want);
  const auto = S.settings.simpleAutoplay !== false;
  const autoBtn = $('smAuto');
  if (autoBtn) {
    autoBtn.classList.toggle('off', !auto);
    autoBtn.title = '切换文件自动播放：' + (auto ? '开' : '关');
  }
  const inMini = document.body.classList.contains('simple-mini');
  if (!want || inMini || !document.body.classList.contains('simple-on')) {
    if (box.dataset.mode === 'playing') stopInline();
    box.hidden = true;
    box.innerHTML = '';
    box.dataset.mode = '';
    delete box.dataset.path;
    return;
  }
  const f = S.current;
  if (f && f.path !== simpleAuto.last) { simpleAuto.last = f.path; simpleAuto.done = ''; }
  // 正在播当前文件：打标签触发的重绘不打断播放
  if (box.dataset.mode === 'playing') {
    if (f && box.dataset.path === f.path) return;
    // 打标签会改名（[标签]xxx）：同一个文件继续播，别打断
    const strip = (p) => p.replace(/[^\\/]*$/, (m) => m.replace(/^(?:\[[^\]]*\])+/, ''));
    if (f && f.preview && f.preview.kind === 'video' && box.dataset.path && strip(box.dataset.path) === strip(f.path)) {
      box.dataset.path = f.path;
      return;
    }
    stopInline();
    return;
  }
  box.hidden = false;
  box.onclick = null;
  if (!f || !f.preview) {
    box.className = 'sm-pv';
    box.innerHTML = `<div class="sm-pv-empty">${f ? '正在加载预览…' : '选中文件后在这里预览'}</div>`;
    return;
  }
  if (!f.preview.url || f.preview.kind === 'none') {
    box.className = 'sm-pv';
    box.innerHTML = `<div class="sm-pv-empty">这个文件没有内置预览</div>`;
    return;
  }
  const pv = f.preview;
  if (pv.kind === 'image') {
    box.className = 'sm-pv image';
    box.innerHTML = `<img src="${pv.url}" alt="" />`;
  } else if (pv.kind === 'text') {
    box.className = 'sm-pv ' + (pv.ext === 'md' ? 'md' : 'text');
    box.innerHTML = `<div class="sm-pv-empty">正在读取…</div>`;
    const path = f.path;
    ensureText(path, pv, (t) => {
      if (!S.current || S.current.path !== path || box.hidden || box.dataset.mode === 'playing') return;
      if (t == null) { box.innerHTML = `<div class="sm-pv-empty">无法读取文本预览</div>`; return; }
      const note = T(path).note || '';
      if (pv.ext === 'md') box.innerHTML = truncBanner(note) + `<div class="pv-md">${renderMarkdown(t)}</div>`;
      else {
        box.innerHTML = truncBanner(note) + `<pre class="pv-text"></pre>`;
        box.querySelector('.pv-text').textContent = t;
      }
      box.scrollTop = 0;
    });
  } else if (pv.kind === 'video') {
    const c = V(f.path);
    box.className = 'sm-pv video';
    const cover = `<div class="pv-play"><i>▶</i></div><span class="pv-badge">点击播放</span>`;
    if (c.thumb) box.innerHTML = `<img src="${c.thumb}" alt="" />${cover}`;
    else {
      box.innerHTML = `<video src="${pv.url}" muted preload="metadata" playsinline></video>${cover}`;
      watchFrame(box, f.path);
    }
    box.onclick = (e) => {
      if (e.target.closest('.pv-stop')) return;
      if (box.dataset.mode === 'playing') return;
      playInline();
    };
    // 切换文件自动播放（默认开）：只对刚切过来的文件自动起播一次
    if (auto && simpleAuto.done !== f.path) {
      simpleAuto.done = f.path;
      playInline();
    }
  }
}

/* ---- 输入框里暂存的标签：可点叉移除 ---- */
function inputTokens() {
  const v = ($('tagInput').value || '').replace(/[\[\]]/g, ' ');
  return v.split(/[\s,，、]+/).filter(Boolean);
}

function renderTagTokens() {
  const box = $('tagTokens');
  if (!box) return;
  const toks = inputTokens();
  if (!toks.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = toks
    .map((t, i) => `<span class="chip tok">${esc(t)}<button class="x" data-tok="${i}" title="从输入框移除">×</button></span>`)
    .join('');
}

function removeInputToken(i) {
  const toks = inputTokens();
  if (!(i >= 0 && i < toks.length)) return;
  toks.splice(i, 1);
  $('tagInput').value = toks.join(' ');
  renderTagTokens();
  filterHistory();
  $('tagInput').focus();
}

/** 点击历史标签回显到标签输入框：
    - 最后一段是正在输入的拼音 / 片段（能模糊匹配到这个标签）时替换它，而不是拼成「sb 社保」；
    - 已在输入框里的标签不重复追加；
    - 其余情况追加，并留一个空格方便继续打下一个标签。 */
function echoTagToInput(tag) {
  const input = $('tagInput');
  if (!input || !tag) return;
  const parts = (input.value || '').split(/[\s,，、]+/).filter(Boolean);
  const last = parts.length ? parts[parts.length - 1] : '';
  if (!parts.includes(tag)) {
    const entry = (S.tags || []).find((x) => x[0] === tag);
    const isPartial = last && tagMatchRank(tag, entry ? entry[2] : '', entry ? entry[3] : '', last.toLowerCase()) >= 0;
    if (isPartial) parts.pop();
    parts.push(tag);
  }
  input.value = parts.join(' ') + ' ';
  renderTagTokens();
  validateTagInput();
  filterHistory();
  hideSuggest();
  input.focus();
}

/* ---- 标签输入：非法字符校验 ---- */
/* 标签会拼进文件名，这些字符 Windows 不允许，输入时就挡掉，别等到改名失败 */
const BAD_TAG_CHARS = /[\\/:*?"<>|]/;

function tagError() {
  for (const t of inputTokens()) {
    const m = t.match(BAD_TAG_CHARS);
    if (m) return { tag: t, ch: m[0] };
  }
  return null;
}

function validateTagInput() {
  const bad = tagError();
  const input = $('tagInput');
  const warn = $('tagWarn');
  if (!input) return null;
  input.classList.toggle('bad', !!bad);
  if (warn) {
    warn.hidden = !bad;
    warn.textContent = bad ? `「${bad.tag}」里有 ${bad.ch}，文件名不能包含它（可换成全角符号）` : '';
  }
  const btn = $('btnAddTag');
  if (btn) btn.disabled = !!bad;
  return bad;
}

/* ---- 标签输入：自动补全（正常模式 + 简洁模式共用） ---- */
let SUG = { items: [], idx: -1, inputId: 'tagInput', boxId: 'tagSuggest' };

function lastTokenOf(input) {
  const parts = ((input && input.value) || '').split(/[\s,，、]+/);
  return (parts[parts.length - 1] || '').trim();
}
function currentToken() { return lastTokenOf($('tagInput')); }

/** 标签匹配统一规则（历史标签过滤与输入补全共用）：
    0 标签前缀 > 1 首字母前缀 > 2 全拼前缀 > 3 标签包含 > 4 全拼包含，-1 不匹配 */
function tagMatchRank(tag, py, full, q) {
  if (!q) return -1;
  const lt = (tag || '').toLowerCase();
  const lp = (py || '').toLowerCase();
  const lf = (full || '').toLowerCase();
  if (lt.startsWith(q)) return 0;
  if (lp.startsWith(q)) return 1;
  if (lf.startsWith(q)) return 2;
  if (lt.includes(q)) return 3;
  if (lf.includes(q)) return 4;
  return -1;
}

function suggestFor(token, exclude) {
  const q = token.toLowerCase();
  if (!q) return [];
  const out = [];
  for (const [t, n, py, full] of S.tags) {
    if (exclude && exclude.has(t)) continue;   // 当前文件已经有的标签不用再补
    const rank = tagMatchRank(t, py, full, q);
    if (rank < 0) continue;
    out.push({ t, n, py, full, rank });
  }
  out.sort((a, b) => a.rank - b.rank || b.n - a.n);
  return out.slice(0, 8);
}

/** 把标签名里命中的那一段标出来，一眼看清补的是哪 */
function hlTag(name, token) {
  const i = token ? name.toLowerCase().indexOf(token.toLowerCase()) : -1;
  if (i < 0) return esc(name);
  return esc(name.slice(0, i)) + '<mark>' + esc(name.slice(i, i + token.length)) + '</mark>' + esc(name.slice(i + token.length));
}

function renderSuggestFor(inputId, boxId) {
  const input = $(inputId);
  const box = $(boxId);
  if (!input || !box) return;
  const token = lastTokenOf(input);
  const exclude = new Set((S.current && S.current.tags) || []);
  const items = suggestFor(token, exclude);
  SUG = { items, idx: items.length ? 0 : -1, inputId, boxId };
  if (!items.length) {
    box.hidden = true;
    box.innerHTML = '';
  } else {
    box.hidden = false;
    box.innerHTML = items.map((it, i) =>
      `<div class="sug${i === SUG.idx ? ' on' : ''}" data-sg="${i}">
         <span>${hlTag(it.t, token)}</span><span class="py">${esc(it.py || '')}</span><b>${it.n}</b>
       </div>`).join('');
  }
  if (boxId === 'smSuggest' && document.body.classList.contains('simple-mini') && typeof syncMiniHeight === 'function') {
    requestAnimationFrame(syncMiniHeight);
  }
}

function renderSuggest() { renderSuggestFor('tagInput', 'tagSuggest'); }
function renderSmSuggest() { renderSuggestFor('smInput', 'smSuggest'); }

function moveSuggest(d) {
  if (!SUG.items.length) return;
  SUG.idx = (SUG.idx + d + SUG.items.length) % SUG.items.length;
  const b = $(SUG.boxId || 'tagSuggest');
  if (!b) return;
  b.querySelectorAll('.sug').forEach((el, i) => el.classList.toggle('on', i === SUG.idx));
  const cur = b.querySelector('.sug.on');
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
}

function pickSuggest(i) {
  const it = SUG.items[i];
  if (!it) return;
  const inputId = SUG.inputId || 'tagInput';
  const input = $(inputId);
  if (!input) return;
  const parts = (input.value || '').split(/[\s,，、]+/).filter(Boolean);
  parts.pop();
  parts.push(it.t);
  input.value = parts.join(' ') + ' ';
  hideSuggest();
  if (inputId === 'smInput') {
    filterHistory();
    if (document.body.classList.contains('simple-mini') && typeof syncMiniHeight === 'function') {
      requestAnimationFrame(syncMiniHeight);
    }
  } else {
    renderTagTokens();
    validateTagInput();
    filterHistory();
  }
  input.focus();
  const n = input.value.length;
  try { input.setSelectionRange(n, n); } catch (_) {}
}

function hideSuggest() {
  for (const id of ['tagSuggest', 'smSuggest']) {
    const b = $(id);
    if (b) { b.hidden = true; b.innerHTML = ''; }
  }
  SUG = { items: [], idx: -1, inputId: 'tagInput', boxId: 'tagSuggest' };
  if (document.body.classList.contains('simple-mini') && typeof syncMiniHeight === 'function') {
    requestAnimationFrame(syncMiniHeight);
  }
}

/* ---- 标签改名 / 合并弹层 ---- */
function openTagModal() {
  $('tagFrom').value = '';
  $('tagTo').value = '';
  $('tagModal').hidden = false;
  renderTagModal();
}

function closeTagModal() { $('tagModal').hidden = true; }

function renderTagModal() {
  $('tagModalList').innerHTML = S.tags.map(([t, n]) =>
    `<span class="chip${$('tagFrom').value === t ? ' on' : ''}" data-pick-tag="${esc(t)}">${esc(t)}<b>${n}</b></span>`).join('')
    || '<span class="cell-muted">还没有历史标签</span>';
  updateTagModalCount();
}

function updateTagModalCount() {
  const from = $('tagFrom').value;
  const foot = $('tagModalCount');
  if (!foot) return;
  if (!from) { foot.textContent = ''; return; }
  const n = S.files.filter((f) => (f.tags || []).includes(from)).length;
  foot.textContent = `当前结果里有 ${n} 个文件带「${from}」`;
}

function submitTagRename() {
  const from = $('tagFrom').value.trim();
  const to = $('tagTo').value.trim();
  if (!from) { toast('先在上面选一个旧标签', 'error'); return; }
  if (!to) { toast('填一下新标签', 'error'); $('tagTo').focus(); return; }
  const bad = to.match(BAD_TAG_CHARS);
  if (bad) { toast(`新标签里有文件名的非法字符 ${bad[0]}`, 'error'); return; }
  if (to === from) { toast('新旧标签一样', 'info'); return; }
  const paths = S.files.filter((f) => (f.tags || []).includes(from)).map((f) => f.path);
  if (!paths.length) { toast('当前结果里没有带这个标签的文件', 'error'); return; }
  send({ cmd: 'rename_tag', from, to, paths });
  closeTagModal();
}

/* ---- 固定标签编辑弹层 ---- */
function openFixedModal() {
  $('fixedInput').value = (S.fixedTags || []).join(' ');
  $('fixedWarn').textContent = '';
  $('fixedModal').hidden = false;
  $('fixedInput').focus();
}

function closeFixedModal() { $('fixedModal').hidden = true; }

function saveFixedTags() {
  const raw = $('fixedInput').value.replace(/[\[\]]/g, ' ');
  const tags = [];
  raw.split(/[\s,，、]+/).filter(Boolean).forEach((t) => {
    if (!tags.includes(t)) tags.push(t);
  });
  const bad = tags.find((t) => BAD_TAG_CHARS.test(t));
  if (bad) {
    $('fixedWarn').textContent = `「${bad}」里有文件名不能用的字符`;
    return;
  }
  if (tags.length > 12) {
    $('fixedWarn').textContent = '最多 12 个，多余的没保存';
    tags.length = 12;
  }
  send({ cmd: 'set_fixed_tags', tags });
  closeFixedModal();
}
