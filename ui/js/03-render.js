/* ---------------- 渲染 ---------------- */
function render() {
  renderNavCounts();
  renderPageHead();
  renderFilterBar();
  if (S.view === 'files') { rebuildViewsIfNeeded(); renderRows(); }
  else if (S.view === 'tags') renderTagView();
  renderArchivePop();
  renderDetail();
  renderStatus();
  renderSimple();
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
      ? `${list.length} 项${S.searching ? ' · 搜索中' : S.truncated ? ' · 已达显示上限' : ''}`
      : (S.searching ? '搜索中…' : '暂无结果');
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
    const filtered = !!(S.query || (S.filterTags && S.filterTags.length));
    box.innerHTML = S.searching
      ? `<div class="empty">正在搜索…</div>`
      : filtered
        ? `<div class="empty">没有找到匹配的文件<br /><span>换个关键词，或检查 Everything 是否在索引这个位置</span></div>`
        : `<div class="empty">还没有结果<br /><span>输入关键词搜索，或先在资源管理器 / Arke 里选中文件后打开监听</span></div>`;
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

  $('historyTags').innerHTML = S.tags.map(([t, n, py]) =>
    `<span class="chip" data-add-tag="${esc(t)}" data-tag="${esc(t)}" data-py="${esc(py || '')}">${esc(t)}<b>${n}</b></span>`).join('')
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
  $('smHistory').innerHTML = S.tags.slice(0, 40).map(([t, n, py]) =>
    `<span class="chip" data-add-tag="${esc(t)}" data-tag="${esc(t)}" data-py="${esc(py || '')}">${esc(t)}<b>${n}</b></span>`).join('')
    || '<span class="cell-muted">暂无历史标签</span>';
  // 文件名/标签换行会改变内容高度，mini 下跟着重贴窗口
  requestAnimationFrame(syncMiniHeight);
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

/* ---- 标签输入：自动补全 ---- */
let SUG = { items: [], idx: -1 };

function currentToken() {
  const parts = ($('tagInput').value || '').split(/[\s,，、]+/);
  return (parts[parts.length - 1] || '').trim();
}

/** 前缀 → 拼音首字母 → 包含，三档排序，同档按使用次数 */
function suggestFor(token) {
  const q = token.toLowerCase();
  if (!q) return [];
  const out = [];
  for (const [t, n, py] of S.tags) {
    const lt = (t || '').toLowerCase();
    const lp = (py || '').toLowerCase();
    let rank = -1;
    if (lt.startsWith(q)) rank = 0;
    else if (lp.startsWith(q)) rank = 1;
    else if (lt.includes(q)) rank = 2;
    if (rank < 0) continue;
    out.push({ t, n, py, rank });
  }
  out.sort((a, b) => a.rank - b.rank || b.n - a.n);
  return out.slice(0, 8);
}

function renderSuggest() {
  const box = $('tagSuggest');
  if (!box) return;
  const items = suggestFor(currentToken());
  SUG = { items, idx: items.length ? 0 : -1 };
  if (!items.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = items.map((it, i) =>
    `<div class="sug${i === SUG.idx ? ' on' : ''}" data-sg="${i}">
       <span>${esc(it.t)}</span><span class="py">${esc(it.py || '')}</span><b>${it.n}</b>
     </div>`).join('');
}

function moveSuggest(d) {
  if (!SUG.items.length) return;
  SUG.idx = (SUG.idx + d + SUG.items.length) % SUG.items.length;
  box().querySelectorAll('.sug').forEach((el, i) => el.classList.toggle('on', i === SUG.idx));
}

function box() { return $('tagSuggest'); }

function pickSuggest(i) {
  const it = SUG.items[i];
  if (!it) return;
  const parts = ($('tagInput').value || '').split(/[\s,，、]+/).filter(Boolean);
  parts.pop();
  parts.push(it.t);
  $('tagInput').value = parts.join(' ');
  hideSuggest();
  renderTagTokens();
  validateTagInput();
  filterHistory();
  $('tagInput').focus();
}

function hideSuggest() {
  const b = $('tagSuggest');
  if (b) { b.hidden = true; b.innerHTML = ''; }
  SUG = { items: [], idx: -1 };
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
