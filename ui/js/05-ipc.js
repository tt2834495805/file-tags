/* ---------------- 与 Rust 通信 ---------------- */
let originalListMarkup = '';

/* 流式搜索时每来一批都重绘会抖，合并到下一帧、最多 ~120ms 一次 */
let searchPaint = 0;
function scheduleSearchRender() {
  if (searchPaint) return;
  searchPaint = setTimeout(() => {
    searchPaint = 0;
    if (S.view === 'files') render();
  }, 120);
}

/** 搜索回包按后端搜索代号（seq）过滤：旧请求的慢回包不能覆盖新请求的结果 */
function acceptSearchMsg(msg) {
  const seq = Number(msg.seq || 0);
  if (!seq) return true;
  if (seq < (S.searchSeq || 0)) return false;
  if (seq === (S.searchSeq || 0) && S.searchWaiting) return false;
  S.searchSeq = seq;
  S.searchWaiting = false;
  return true;
}

window.__ft_receive = function (raw) {
  let msg;
  try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch (e) { return; }
  switch (msg.type) {
    case 'state': applyState(msg); break;
    case 'search':
      if (!acceptSearchMsg(msg)) break;
      if (S.view === 'files' && !document.querySelector('.list-card .tbody')) rebuildViewsIfNeeded();
      S.files = msg.items || [];
      bumpFiles();
      if (msg.error) toast(msg.error, 'error');
      // 注意：新搜索的翻页 / 清选择由前端 doSearch() 主动做；
      // 这里不再清，目录变化后的自动重搜才能保住多选与当前页
      S.searching = false;
      render();
      break;
    /* 流式结果：第一批到就把旧列表清掉，后面几批往里追加 */
    case 'search_chunk':
      if (!acceptSearchMsg(msg)) break;
      if (S.view === 'files' && !document.querySelector('.list-card .tbody')) rebuildViewsIfNeeded();
      if (msg.first) {
        S.files = [];
        bumpFiles();
        S.searching = true;
      }
      if (msg.items && msg.items.length) {
        // 不用展开运算符：几万条时会爆栈，concat 走的是内部批量拷贝
        S.files = S.files.concat(msg.items);
        bumpFiles();
        scheduleSearchRender();
      }
      break;
    case 'search_done':
      if (!acceptSearchMsg(msg)) break;
      S.searching = false;
      S.truncated = !!msg.truncated;
      // 自动重搜完成后只保留仍存在的勾选项
      if (S.multi.size) {
        const alive = new Set(S.files.map((f) => f.path));
        for (const p of [...S.multi]) if (!alive.has(p)) S.multi.delete(p);
      }
      scheduleSearchRender();
      // 搜完才把展示结果所在目录交给后端监听（外部改动时自动重搜）
      if (typeof syncWatchDirs === 'function') syncWatchDirs();
      break;
    case 'file':
      S.current = msg.file || null;
      render();
      // 放大预览里点左右翻看：等新文件的 preview 回来再重新打开预览层
      if (typeof pendingViewOpen !== 'undefined' && pendingViewOpen) {
        pendingViewOpen = false;
        if (S.current) openView();
      }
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
        // 简洁模式里暂存的那批文件也跟着换路径，否则打完一批标签暂存就指向旧名字了
        if (S.simpleStash && S.simpleStash.length) {
          S.simpleStash = S.simpleStash.map((p) => {
            const hit = msg.changes.find(([o]) => o === p);
            return hit ? hit[1] : p;
          });
        }
      }
      if (msg.history) { S.tags = msg.history; bumpTags(); }
      if (msg.file) S.current = msg.file;
      if (msg.changes && msg.changes.length) bumpFiles();
      render();
      if (msg.text) toast(msg.text, msg.level || 'ok');
      break;
    case 'tags': S.tags = msg.items || []; S.head = msg.head || S.head; bumpTags(); render(); break;
    case 'fixedTags': S.fixedTags = msg.tags || []; render(); break;
    case 'archive': S.archivePaths = msg.paths || []; render(); break;
    case 'settings': {
        const before = { oneLayer: !!S.settings.oneLayer, withPath: !!S.settings.withPath };
        S.settings = Object.assign(S.settings, msg.settings || {});
        syncGridFromSettings();
        applyFontScale(S.settings.fontScale);
        render();
        // 搜索相关的开关切换后立刻重搜，免得用户以为开关没反应
        const changed = before.oneLayer !== !!S.settings.oneLayer || before.withPath !== !!S.settings.withPath;
        if (changed && S.query && S.view === 'files') { setTimeout(doSearch, 30); }
        break;
      }
    case 'detected':
      if (msg.path) {
        S.source = msg.source || '';
        // 传过来的是文件夹（右键菜单「搜索此文件夹」）：直接按路径搜索
        if (msg.dir) {
          const dir = msg.path.replace(/[\\/]+$/, '') + '\\';
          S.view = 'files';
          if (typeof resetLocalFilter === 'function') resetLocalFilter(false);
          $('searchInput').value = dir;
          toggleSearchHist(false);
          render();
          doSearch();
          break;
        }
        S.current = S.files.find((f) => f.path === msg.path) || { path: msg.path, name: baseName(msg.path), tags: [], size: 0, modified: 0 };
        if (document.body.classList.contains('float-on')) {
          S.floatAnchorPending = true;
          S.floatAnchorPath = msg.path;
        }
        send({ cmd: 'select', path: msg.path });
        render();
      }
      break;
    case 'restored': {
      const before = { oneLayer: !!S.settings.oneLayer, withPath: !!S.settings.withPath };
      S.settings = Object.assign(S.settings, msg.settings || {});
      syncGridFromSettings();
      applyFontScale(S.settings.fontScale);
      S.fixedTags = msg.fixedTags || [];
      S.archivePaths = msg.archivePaths || [];
      S.searchHistory = msg.searchHistory || [];
      S.tags = msg.history || S.tags;
      bumpTags();
      render();
      const changed = before.oneLayer !== !!S.settings.oneLayer || before.withPath !== !!S.settings.withPath;
      if (changed && S.query && S.view === 'files') setTimeout(doSearch, 30);
      break;
    }
    case 'searchHistory':
      S.searchHistory = msg.items || [];
      if (!$('searchHistPop').hidden) renderSearchHist();
      break;
    case 'ctxMenu': S.ctxMenu = !!msg.on; renderStatus(); break;
    case 'status': S.esReady = !!msg.esReady; S.watching = !!msg.watching; S.port = msg.port || S.port;
      if (msg.esInstance) $('instText').textContent = msg.esInstance;
      render(); break;
    case 'simple': setSimple(!!msg.on); break;
    case 'float': setFloat(!!msg.on); break;
    case 'simpleMini': applyMini(!!msg.on); break;
    case 'toast': toast(msg.text, msg.level || 'info'); break;
    case 'backup':
      S.backup = msg.backup || S.backup;
      renderBackupBox();
      break;

    // 视频兜底：准备进度 / 就绪 / 失败
    case 'videoState': {
      const c = V(msg.path);
      c.state = msg.state;
      c.pct = msg.pct || 0;
      c.text = msg.text || '';
      const box = pvBox();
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
            showProgress(box);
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
      if (typeof signalGridThumbDone === 'function') signalGridThumbDone(msg.path);
      if (typeof updateGridThumb === 'function') updateGridThumb(msg.path, msg.url);
      if (document.body.classList.contains('simple-on')) {
        if (S.current && S.current.path === msg.path) renderSimplePreview();
        break;
      }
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
  S.grid = !!S.settings.gridMode;
  applyFontScale(S.settings.fontScale);
  S.fixedTags = msg.fixedTags || [];
  S.searchHistory = msg.searchHistory || [];
  S.ctxMenu = !!msg.ctxMenu;
  S.archivePaths = msg.archivePaths || [];
  S.esReady = !!msg.esReady;
  S.port = msg.port || 0;
  S.watching = !!msg.watching;
  S.tags = msg.history || [];
  bumpTags();
  if (msg.ui && typeof syncUiPrefsFromState === 'function') syncUiPrefsFromState(msg.ui);
  if (msg.backup) { S.backup = msg.backup; if (typeof renderBackupBox === 'function') renderBackupBox(); }
  S.size = msg.pageSize || 100;
  $('esPathText').textContent = msg.esPath || '未找到 es.exe';
  if (msg.esInstance) $('instText').textContent = msg.esInstance;
  const arg = (msg.argv && msg.argv.length > 1) ? msg.argv[1] : '';
  if (arg && !/^-{1,2}/.test(arg)) {
    if (typeof resetLocalFilter === 'function') resetLocalFilter(false);
    $('searchInput').value = arg;
    S.query = arg;
    doSearch();
  } else {
    render();
  }
  if (msg.settings && msg.settings.floatMode) {
    setSimple(true);
    setFloat(true);
  } else if (msg.settings && msg.settings.simpleMode) setSimple(true);
}

/* 悬浮跟随是简洁 / mini 模式上的叠加效果：保留当前形态、尺寸与可见状态，不强制切布局 */
function setFloat(on) {
  const was = document.body.classList.contains('float-on');
  document.body.classList.toggle('float-on', on);
  document.documentElement.classList.toggle('float-on', on);
  if (on) {
    S.settings.floatMode = true;
    if (!document.body.classList.contains('simple-on')) setSimple(true);
    renderSimple();
  } else if (was || S.settings.floatMode) {
    S.settings.floatMode = false;
    S.floatAnchorPending = false;
    if (S._floatTimer) { clearTimeout(S._floatTimer); S._floatTimer = 0; }
    renderSimple();
  }
  syncFloatBtn();
}

function scheduleFloatAnchor() {
  if (!document.body.classList.contains('float-on')) return;
  const path = S.floatAnchorPath;
  if (!path) return;
  if (S._floatTimer) clearTimeout(S._floatTimer);
  S._floatTimer = setTimeout(() => {
    S._floatTimer = 0;
    if (!document.body.classList.contains('float-on') || S.floatAnchorPath !== path) return;
    const chip = document.querySelector('#smHistory .chip');
    const el = chip || document.getElementById('smHistory');
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    S.floatAnchorPending = false;
    send({ cmd: 'float_anchor', path, x, y, vw: window.innerWidth, vh: window.innerHeight });
  }, 60);
}

function setSimple(on) {
  // 切换模式前先停掉正在播的内嵌视频，避免播放器留在隐藏的预览块里
  if ($('preview').dataset.mode === 'playing' || ($('smPreview') && $('smPreview').dataset.mode === 'playing')) stopInline();
  document.body.classList.toggle('simple-on', on);
  if (on) {
    S.settings.simpleMode = true;
    renderSimple();
    // 上次在简洁模式里是 mini，就直接回到 mini
    applyMini(!!S.settings.simpleMini);
  } else {
    S.settings.simpleMode = false;
    S.settings.floatMode = false;
    S.floatAnchorPending = false;
    if (S._floatTimer) { clearTimeout(S._floatTimer); S._floatTimer = 0; }
    document.body.classList.remove('float-on');
    document.documentElement.classList.remove('float-on');
    S.simpleStash = [];
    // 退出简洁模式高度由后端按进入前几何还原，这里不要抢着发高度
    applyMini(false, false);
    render();
    syncFloatBtn();
  }
}
