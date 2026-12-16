/* ---------------- 交互 ---------------- */

let checkboxAnchor = '';

/** 当前页的文件列表（分页后的切片） */
function pageSlice() {
  return visibleFiles().slice((S.page - 1) * S.size, S.page * S.size);
}

/** 复选框点击：普通点击 = 单个；按住 Shift = 从上一个点过的行连选/连取消 */
function onCheckClick(e) {
  const check = e.target.closest('input[data-check]');
  if (!check) return false;
  const p = check.dataset.check;
  const list = pageSlice();
  if (e.shiftKey && checkboxAnchor && checkboxAnchor !== p) {
    const a = list.findIndex((f) => f.path === checkboxAnchor);
    const b = list.findIndex((f) => f.path === p);
    if (a >= 0 && b >= 0) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (let i = lo; i <= hi; i++) {
        if (check.checked) S.multi.add(list[i].path);
        else S.multi.delete(list[i].path);
      }
      checkboxAnchor = p;
      render();
      return true;
    }
  }
  check.checked ? S.multi.add(p) : S.multi.delete(p);
  checkboxAnchor = p;
  render();
  return true;
}

/* 打字时按当前这一段筛历史标签：标签片段 / 拼音首字母 / 全拼（sb、shebao 都能命中「社保」），
   匹配规则与输入框补全下拉共用 tagMatchRank */
function filterHistory() {
  const active = document.activeElement;
  let token = '';
  if (active && (active.id === 'tagInput' || active.id === 'smInput')) {
    token = active.value.split(/[\s,，、]+/).pop().trim().toLowerCase();
  }
  document.querySelectorAll('#historyTags .chip, #smHistory .chip').forEach((c) => {
    const hit = !token || tagMatchRank(c.dataset.tag || '', c.dataset.py || '', c.dataset.full || '', token) >= 0;
    c.classList.toggle('hide', !hit);
  });
}

/** 发给 Everything 的查询：标签部分用无空格的 | 连（空格 AND 在这台机器上不可用），
    真正的 AND/OR 由 visibleFiles() 在客户端算。
    注意：标签在文件名里是一个方括号组、空格分隔（如 `[标签A 标签B]`），
    不能拿 `[标签A]` 去精确匹配，否则多标签文件会被全部漏掉；
    这里只做普通关键词粗筛（可能顺带命中路径/文件名），最终由客户端按 f.tags 精确过滤。 */
function effectiveQuery(base) {
  const tags = S.filterTags.join('|');
  if (!tags) return base;
  return base ? base + '|' + tags : tags;
}

/** 搜索框内容拆词：只拆纯关键词（不含路径和 Everything 语法字符），拆不开就原样交给 ES */
function splitQueryWords(raw) {
  if (!raw) return null;
  if (/[\\/:*?"<>|()!]/.test(raw)) return null;
  const words = raw.split(/\s+/).filter(Boolean);
  return words.length >= 2 ? words.map((w) => w.toLowerCase()) : null;
}

let searchTimer = null;
let localFilterTimer = null;
let searchComposing = false;

function cancelSearchTimer() {
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
}

function cancelLocalFilterTimer() {
  if (localFilterTimer) { clearTimeout(localFilterTimer); localFilterTimer = null; }
}

/** 清掉结果内二次筛选状态；restoreInput=true 时把搜索框恢复成原始 Everything 关键词 */
function resetLocalFilter(restoreInput) {
  cancelLocalFilterTimer();
  const had = S.localActive || !!S.localQuery;
  S.localActive = false;
  S.localQuery = '';
  if (restoreInput) {
    const inp = $('searchInput');
    if (inp) inp.value = S.query || '';
  }
  return had;
}

function enterLocalFilter() {
  if (!S.files.length) {
    toast('先完成一次搜索，再在当前结果内筛选', 'info');
    return;
  }
  cancelSearchTimer();
  cancelLocalFilterTimer();
  toggleSearchHist(false);
  S.localActive = true;
  S.localQuery = '';
  const inp = $('searchInput');
  if (inp) {
    inp.value = '';
    inp.focus();
  }
  syncLocalFilterUI();
  render();
}

function exitLocalFilter(restoreInput) {
  resetLocalFilter(restoreInput !== false);
  syncLocalFilterUI();
  render();
}

/** 结果内筛选：纯前端过滤，停顿一下合并连续输入，避免大列表频繁重建 */
function scheduleLocalFilter() {
  cancelLocalFilterTimer();
  localFilterTimer = setTimeout(() => {
    localFilterTimer = null;
    const inp = $('searchInput');
    if (inp && S.localActive) S.localQuery = inp.value.trim();
    S.page = 1;
    render();
  }, 120);
}

/** 即时搜索：停顿一小会儿没继续敲就自动搜；中文输入法组词期间不触发 */
function scheduleSearch() {
  if (S.localActive) return;
  cancelSearchTimer();
  searchTimer = setTimeout(() => {
    searchTimer = null;
    const raw = $('searchInput').value.trim();
    if (raw === S.query) return;
    doSearch(false);
  }, 250);
}

/** commit=true 表示用户明确提交（回车 / 点搜索 / 点历史），才把关键词记进搜索历史 */
function doSearch(commit) {
  cancelSearchTimer();
  if (S.localActive) resetLocalFilter(true);
  else { cancelLocalFilterTimer(); S.localQuery = ''; }
  const raw = $('searchInput').value.trim();
  const words = splitQueryWords(raw);
  S.searchWords = words || [];
  const q = effectiveQuery(words ? words.join('|') : raw);
  const prevRaw = S.query;
  S.query = raw;
  if (raw !== prevRaw) S.extFilter = '';
  S.page = 1;
  if (S.view !== 'files') { S.view = 'files'; render(); }
  if (!q) {
    S.files = [];
    bumpFiles();
    S.scope = '';
    S.searching = false;
    S.truncated = false;
    S.searchWaiting = true;
    // 通知后端作废还在跑的旧搜索，免得旧结果晚到把空列表又填回来
    send({ cmd: 'search', q: '' });
    send({ cmd: 'watch_dirs', dirs: [] });
    render();
    return;
  }
  // 只搜一层需要基准目录：搜索词里写了路径就不用管，否则取当前选中文件所在目录
  let scope = '';
  if (S.settings.oneLayer && !/[A-Za-z]:\\|\\\\/.test(raw)) {
    scope = dirOf(S.current && S.current.path);
    if (!scope) {
      toast('只搜一层：先在左侧选中一个文件，或在搜索框里写目录路径', 'error');
    }
  }
  S.scope = scope;
  // 立刻清掉上一轮结果：否则这次 0 条时会继续显示旧的列表，看着像没搜
  S.files = [];
  bumpFiles();
  S.page = 1;
  S.multi.clear();
  S.searching = true;
  S.truncated = false;
  S.searchWaiting = true;
  renderStatus();
  $('rows').innerHTML = '<div class="empty">正在搜索…</div>';
  send({
    cmd: 'search', q,
    raw: commit === false ? '' : raw,
    withPath: !!S.settings.withPath,
    oneLayer: !!S.settings.oneLayer,
    scope,
  });
}

/** 把当前展示结果所在的目录交给后端监听：外部增删改 → 自动重搜刷新列表 */
function syncWatchDirs() {
  const dirs = [];
  const add = (p) => {
    if (!p) return;
    const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    if (i > 2) {
      const d = p.slice(0, i);
      if (!dirs.includes(d)) dirs.push(d);
    }
  };
  visibleFiles().slice(0, 400).forEach((f) => add(f.path));
  if (S.current) add(S.current.path);
  if (S.scope) add(S.scope.replace(/[\\/]+$/, '') + '\\x');
  send({ cmd: 'watch_dirs', dirs: dirs.slice(0, 24) });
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

/** 简洁模式（含 mini）：默认只改当前这一个文件；如果按空格暂存了一批，就改这一批 */
function addTagsSimple(tags) {
  if (!tags || !tags.length) return;
  const stash = S.simpleStash || [];
  const paths = stash.length ? stash.slice() : (S.current ? [S.current.path] : []);
  if (!paths.length) { toast('先选中一个文件', 'error'); return; }
  send({ cmd: 'add_tags', paths, tags });
}

/** 简洁模式里按空格：把当前文件放进/移出「已暂存」，凑一批一次打标签 */
function toggleSimpleStash() {
  if (!S.current) { toast('先选中一个文件', 'error'); return; }
  const p = S.current.path;
  const i = S.simpleStash.indexOf(p);
  if (i >= 0) S.simpleStash.splice(i, 1);
  else S.simpleStash.push(p);
  renderSimple();
}

/** 点标签 → 回填搜索框（多个标签按空格叠加），并立刻切回文件视图搜索 */
/** 点标签 → 加到筛选条（再点一次取消），比往搜索框里敲词可靠：
     Everything 的裸词会把路径也匹配进来，加方括号就只认标签本身 */
function toggleFilterTag(tag) {
  if (!tag) return;
  const i = S.filterTags.indexOf(tag);
  if (i >= 0) S.filterTags.splice(i, 1);
  else S.filterTags.push(tag);
  S.view = 'files';
  S.page = 1;
  S.filter = 'all';
  render();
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
    b.onclick = () => {
      S.view = 'files';
      S.filter = b.dataset.filter;
      S.page = 1;
      render();
    };
  });

  $('btnArchive').onclick = () => toggleArchivePop();
  $('btnGrid') && ($('btnGrid').onclick = () => {
    S.grid = !S.grid;
    const box = $('rows');
    if (box) box.dataset.sig = '';
    send({ cmd: 'toggle', key: 'gridView', value: S.grid });
    render();
  });
  // 点面板外 / 按 Esc 关掉收藏路径面板
  document.addEventListener('click', (e) => {
    const box = $('archivePop');
    if (!box || box.hidden) return;
    if (box.contains(e.target) || e.target.closest('#btnArchive')) return;
    toggleArchivePop(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleArchivePop(false); });

  $('btnSearch').onclick = () => {
    if (S.localActive) { exitLocalFilter(true); $('searchInput').focus(); return; }
    cancelSearchTimer(); toggleSearchHist(false); doSearch(true);
  };
  $('btnLocalFilter') && ($('btnLocalFilter').onclick = () => {
    if (S.localActive) exitLocalFilter(true);
    else enterLocalFilter();
  });
  $('btnClear').onclick = () => {
    cancelSearchTimer();
    if (S.localActive) {
      if ($('searchInput').value) {
        cancelLocalFilterTimer();
        $('searchInput').value = '';
        S.localQuery = '';
        S.page = 1;
        render();
      } else {
        exitLocalFilter(true);
      }
      return;
    }
    $('searchInput').value = '';
    S.current = null;
    S.multi.clear();
    toggleSearchHist(false);
    doSearch(true);
  };
  $('btnRescan').onclick = () => {
    if (S.localActive) exitLocalFilter(true);
    doSearch(true);
  };
  $('searchInput').addEventListener('keydown', (e) => {
    if (S.localActive) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        exitLocalFilter(true);
        $('searchInput').blur();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        cancelLocalFilterTimer();
        S.localQuery = $('searchInput').value.trim();
        S.page = 1;
        render();
        $('searchInput').blur();
        return;
      }
      return;
    }
    if (e.key === 'Enter') { cancelSearchTimer(); toggleSearchHist(false); doSearch(true); }
  });
  $('searchInput').addEventListener('compositionstart', () => {
    searchComposing = true;
    cancelSearchTimer();
    cancelLocalFilterTimer();
  });
  $('searchInput').addEventListener('compositionend', () => {
    searchComposing = false;
    if (S.localActive) scheduleLocalFilter();
    else scheduleSearch();
  });
  // 搜索历史：聚焦时展示最近搜索词；输入时即时搜索 + 同步过滤历史
  $('searchInput').addEventListener('focus', () => {
    if (S.localActive) { toggleSearchHist(false); return; }
    if ((S.searchHistory || []).length) toggleSearchHist(true);
  });
  $('searchInput').addEventListener('input', () => {
    if (S.localActive) {
      S.localQuery = $('searchInput').value.trim();
      if (!searchComposing) scheduleLocalFilter();
      return;
    }
    if (!$('searchHistPop').hidden) renderSearchHist();
    else if ((S.searchHistory || []).length) toggleSearchHist(true);
    if (!searchComposing) scheduleSearch();
  });
  // 点搜索历史面板外面就收起
  document.addEventListener('click', (e) => {
    const pop = $('searchHistPop');
    if (!pop || pop.hidden) return;
    if (pop.contains(e.target) || e.target.closest('#searchBox') || e.target.closest('#btnSearch')) return;
    toggleSearchHist(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleSearchHist(false); });

  $('btnExport').onclick = () => openExportModal();
  $('btnImport').onclick = () => openImportModal();
  $('btnCtxMenu').onclick = () => send({ cmd: 'ctx_menu', on: !S.ctxMenu });

  $('rows').addEventListener('click', (e) => {
    if (onCheckClick(e)) return;
    const op = e.target.closest('[data-op]');
    const row = e.target.closest('.row, .gcard');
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
    pageSlice().forEach((f) => e.target.checked ? S.multi.add(f.path) : S.multi.delete(f.path));
    checkboxAnchor = '';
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
    if (validateTagInput()) { toast('标签里有文件名不能用的字符', 'error'); return; }
    const raw = $('tagInput').value;
    const tags = raw.replace(/[\[\]]/g, ' ').split(/[\s,，、]+/).filter(Boolean);
    $('tagInput').value = '';
    renderTagTokens();
    validateTagInput();
    hideSuggest();
    addTags(tags);
    $('tagInput').focus();
  };
  $('tagInput').addEventListener('keydown', (e) => {
    const open = !$('tagSuggest').hidden && SUG.items.length > 0;
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      moveSuggest(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (open && (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey))) {
      e.preventDefault();
      pickSuggest(SUG.idx);
      return;
    }
    if (e.key === 'Escape' && open) { e.preventDefault(); hideSuggest(); return; }
    if (e.key === 'Enter') { e.preventDefault(); $('btnAddTag').click(); }
  });
  $('tagInput').addEventListener('input', () => {
    filterHistory();
    renderTagTokens();
    validateTagInput();
    renderSuggest();
  });
  $('tagInput').addEventListener('blur', () => setTimeout(hideSuggest, 120));
  $('tagInput').addEventListener('focus', () => { if (currentToken()) renderSuggest(); });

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
  if ($('viewPrev')) $('viewPrev').onclick = () => openViewAt(-1);
  if ($('viewNext')) $('viewNext').onclick = () => openViewAt(1);
  $('viewVideo').onerror = () => {
    const v = $('viewVideo');
    if (!v.getAttribute('src')) return;
    $('viewTip').textContent = '这个视频的编码 WebView2 解不了（常见于 mkv / avi / rmvb），点「系统程序」交给本地播放器。';
  };
  $('viewLayer').addEventListener('click', (e) => {
    if (e.target.id === 'viewLayer' || e.target.classList.contains('view-stage')) closeView();
  });
  document.addEventListener('keydown', (e) => {
    if ($('viewLayer').hidden) return;
    if (e.key === 'Escape') { e.stopPropagation(); closeView(); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // 放大预览开着时 ← → 用来翻相邻预览，不移动背后的列表选中行
      e.preventDefault();
      e.stopPropagation();
      openViewAt(e.key === 'ArrowLeft' ? -1 : 1);
    }
  }, true);

  // Ctrl+Z 撤销上一次改名；焦点在输入框里就交给浏览器自己的文本撤销
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if ((e.key || '').toLowerCase() !== 'z') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault();
    send({ cmd: 'undo_rename' });
  });

  document.addEventListener('click', (e) => {
    // 搜索历史：点一条重搜，点「清空」清掉记录
    const hist = e.target.closest('[data-hist]');
    if (hist) {
      resetLocalFilter(false);
      $('searchInput').value = hist.dataset.hist;
      toggleSearchHist(false);
      doSearch();
      return;
    }
    if (e.target.closest('#histClear')) {
      send({ cmd: 'clear_search_history' });
      toggleSearchHist(false);
      return;
    }
    // 输入框里暂存的标签：点小叉叉只从输入框移除，不动文件
    const tok = e.target.closest('[data-tok]');
    if (tok) { removeInputToken(Number(tok.dataset.tok)); return; }
    // 固定标签编辑
    if (e.target.closest('[data-fixed-edit]')) { openFixedModal(); return; }
    // 简洁模式的「已暂存」清空
    if (e.target.closest('[data-stash-clear]')) { S.simpleStash = []; renderSimple(); return; }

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
        echoTagToInput(tag);
      } else {
        addTags([tag]);
      }
      return;
    }
    const del = e.target.closest('[data-del-tag]');
    if (del && S.current) { send({ cmd: 'del_tag', path: S.current.path, tag: del.dataset.delTag }); return; }
    const letter = e.target.closest('[data-letter]');
    if (letter) { S.head = letter.dataset.letter; send({ cmd: 'history', head: S.head }); return; }
    // 补全下拉（正常模式 / 简洁模式共用一个选择逻辑，SUG 里记着当前是哪个输入框）
    const sg = e.target.closest('.suggest .sug[data-sg]');
    if (sg) { e.preventDefault(); pickSuggest(Number(sg.dataset.sg)); return; }
    // 改名弹层里挑旧标签
    const pick = e.target.closest('[data-pick-tag]');
    if (pick) {
      $('tagFrom').value = pick.dataset.pickTag;
      renderTagModal();
      $('tagTo').focus();
      return;
    }
    // 筛选条
    const extBtn = e.target.closest('#extBar [data-ext]');
    if (extBtn) {
      const ext = extBtn.dataset.ext || '';
      S.extFilter = ext && S.extFilter === ext ? '' : ext;
      S.page = 1;
      render();
      return;
    }
    const fDel = e.target.closest('[data-filter-del]');
    if (fDel) { toggleFilterTag(fDel.dataset.filterDel); return; }
    if (e.target.closest('[data-filter-mode]')) {
      S.filterMode = S.filterMode === 'and' ? 'or' : 'and';
      render();
      doSearch();
      return;
    }
    if (e.target.closest('#filterClear')) {
      S.filterTags = [];
      render();
      doSearch();
      return;
    }
    const card = e.target.closest('[data-tag]');
    if (card) { toggleFilterTag(card.dataset.tag); return; }
    const aDel = e.target.closest('[data-archive-del]');
    if (aDel) { send({ cmd: 'archive_del', path: aDel.dataset.archiveDel }); return; }
    const aOpen = e.target.closest('[data-archive-open]');
    if (aOpen) { send({ cmd: 'open', path: aOpen.dataset.archiveOpen }); return; }
    const aSearch = e.target.closest('[data-archive-search]');
    const aRow = e.target.closest('[data-archive-row]');
    const dir = aSearch ? aSearch.dataset.archiveSearch : (aRow ? aRow.dataset.archiveRow : '');
    if (dir) {
      S.view = 'files';
      resetLocalFilter(false);
      // 尾斜杠用目录前缀匹配（带引号反而匹配不到，实测 es 里 "D:\dir" 是 0 条）
      $('searchInput').value = dir.replace(/[\\/]+$/, '') + '\\';
      toggleArchivePop(false);
      doSearch();
      return;
    }
  });

  $('swapHistory').onclick = () => send({ cmd: 'swap_history' });
  $('btnUndo').onclick = () => send({ cmd: 'undo_rename' });
  $('tagManage').onclick = openTagModal;
  $('tagModalClose').onclick = closeTagModal;
  $('tagRename').onclick = submitTagRename;
  $('tagTo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitTagRename(); } });
  $('tagModal').addEventListener('click', (e) => { if (e.target.id === 'tagModal') closeTagModal(); });
  $('fixedModalClose').onclick = closeFixedModal;
  $('fixedSave').onclick = saveFixedTags;
  $('fixedInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveFixedTags(); } });
  $('fixedModal').addEventListener('click', (e) => { if (e.target.id === 'fixedModal') closeFixedModal(); });
  $('btnWatch').onclick = () => send({ cmd: 'watch', on: !S.watching });
  $('btnSimple').onclick = () => send({ cmd: 'simple', on: true });
  const setFontScale = (pct) => {
    const next = normalizedFontScale(pct);
    if (next === normalizedFontScale(S.settings.fontScale)) return;
    S.settings.fontScale = next;
    applyFontScale(next);
    send({ cmd: 'set', key: 'fontScale', value: next });
  };
  $('fontDec').onclick = () => setFontScale(normalizedFontScale(S.settings.fontScale) - 5);
  $('fontInc').onclick = () => setFontScale(normalizedFontScale(S.settings.fontScale) + 5);
  $('fontVal').onclick = () => setFontScale(100);
  $('smExit').onclick = () => send({ cmd: 'simple', on: false });
  $('smPvToggle').onclick = () => {
    const on = !(S.settings.simplePreview !== false);
    S.settings.simplePreview = on;
    send({ cmd: 'set', key: 'simplePreview', value: on });
    renderSimplePreview();
  };
  $('smAuto').onclick = () => {
    const on = !(S.settings.simpleAutoplay !== false);
    S.settings.simpleAutoplay = on;
    send({ cmd: 'set', key: 'simpleAutoplay', value: on });
    renderSimplePreview(true);
  };
  $('smMini').onclick = () => {
    const on = !document.body.classList.contains('simple-mini');
    S.settings.simpleMini = on;
    applyMini(on);
    send({ cmd: 'simple_mini', on });
  };
  $('smFloat').onclick = () => {
    send({ cmd: 'float', on: !document.body.classList.contains('float-on') });
  };
  document.querySelectorAll('.opt-item').forEach((b) => {
    b.onclick = () => {
      const key = b.dataset.opt;
      const cur = key === 'tagOnHead' ? !!S.settings.tagOnHead
        : key === 'tagCache' ? !!S.settings.tagCache
        : key === 'openPreview' ? !!S.settings.openPreview
        : S.settings.simpleAutoplay !== false;
      send({ cmd: 'set', key, value: !cur });
      if (key === 'openPreview' && !cur && S.current) send({ cmd: 'select', path: S.current.path });
    };
  });

  $('smAdd').onclick = () => {
    const raw = $('smInput').value;
    const tags = raw.replace(/[\[\]]/g, ' ').split(/[\s,，、]+/).filter(Boolean);
    $('smInput').value = '';
    hideSuggest();
    addTagsSimple(tags);
  };
  $('smInput').addEventListener('keydown', (e) => {
    const open = $('smSuggest') && !$('smSuggest').hidden && SUG.inputId === 'smInput' && SUG.items.length > 0;
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      moveSuggest(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (open && (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey))) {
      e.preventDefault();
      pickSuggest(SUG.idx);
      return;
    }
    if (e.key === 'Escape' && open) { e.preventDefault(); hideSuggest(); return; }
    if (e.key === 'Enter') { $('smAdd').click(); return; }
    // 光标还在输入框里也能上下切换文件，预览跟着换
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      moveRow(e.key === 'ArrowDown' ? 1 : -1);
    }
  });
  $('smInput').addEventListener('input', () => {
    filterHistory();
    renderSmSuggest();
  });
  $('smInput').addEventListener('blur', () => setTimeout(hideSuggest, 120));
  $('smInput').addEventListener('focus', () => { if (lastTokenOf($('smInput'))) renderSmSuggest(); });

  document.querySelectorAll('[data-win]').forEach((b) => {
    b.onclick = () => send({ cmd: 'window', action: b.dataset.win });
  });
  $('titlebar').addEventListener('mousedown', (e) => {
    if (e.button === 0 && !e.target.closest('button, [data-win]')) send({ cmd: 'window', action: 'drag' });
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    // Ctrl+A：全选当前页（再按一次取消本页全选）
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
      if (!document.body.classList.contains('simple-on') && S.view === 'files') {
        e.preventDefault();
        const list = pageSlice();
        if (list.length) {
          const allOn = list.every((f) => S.multi.has(f.path));
          list.forEach((f) => allOn ? S.multi.delete(f.path) : S.multi.add(f.path));
          checkboxAnchor = '';
          render();
        }
      }
      return;
    }
    // 简洁模式（含 mini）：空格 = 暂存/取消暂存当前文件，凑一批一起打标签
    if (document.body.classList.contains('simple-on') && (e.key === ' ' || e.key === 'Spacebar')) {
      if (tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      toggleSimpleStash();
      return;
    }
    // ↑↓ 在结果里连续走，边看边打标签不用碰鼠标
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); moveRow(1); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); moveRow(-1); return; }
    if (e.key === ' ' || e.key === 'Spacebar') {
      // 空格交给按钮/链接自己响应
      if (tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      toggleCurrentCheck();
      return;
    }
    if (e.key === 'Enter' && S.current) {
      e.preventDefault();
      $('tagInput').focus();
    }
  });

  $('btnSettings') && ($('btnSettings').onclick = () => send({ cmd: 'toggle', key: 'withPath' }));
  $('btnWithPath').onclick = () => send({ cmd: 'toggle', key: 'withPath' });
  $('btnOneLayer').onclick = () => send({ cmd: 'toggle', key: 'oneLayer' });
  if (typeof wireExtras === 'function') wireExtras();
}

function rebuildViewsIfNeeded() {
  const card = document.querySelector('.list-card');
  if (S.view === 'files' && !card.querySelector('.tbody')) {
    card.innerHTML = originalListMarkup;
    wireTable();
  }
}

/** 把某个文件设为当前选中：通知后端、同步所在分页、重绘并滚动到可见 */
function setCurrentFile(f) {
  if (!f) return;
  S.current = f;
  send({ cmd: 'select', path: f.path });
  const list = visibleFiles();
  const idx = list.findIndex((x) => x.path === f.path);
  if (idx >= 0) {
    const page = Math.floor(idx / S.size) + 1;
    if (page !== S.page) S.page = page;
  }
  render();
  const el = document.querySelector(`.row[data-path="${CSS.escape(f.path)}"], .gcard[data-path="${CSS.escape(f.path)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

/** 键盘上下移动当前行：没有选中时从第一条开始 */
function moveRow(delta) {
  const list = visibleFiles();
  if (!list.length) return;
  let idx = S.current ? list.findIndex((f) => f.path === S.current.path) : -1;
  let next;
  if (idx < 0) {
    next = list[0];
    idx = 0;
  } else {
    idx += delta;
    if (idx < 0 || idx >= list.length) return;
    next = list[idx];
  }
  S.current = next;
  send({ cmd: 'select', path: next.path });
  // 第 idx 条所属页：0-based 索引除以每页条数，别用 idx+1（正好压页边界时会多跳一页）
  const page = Math.floor(idx / S.size) + 1;
  if (page !== S.page) S.page = page;
  render();
  const el = document.querySelector(`.row[data-path="${CSS.escape(next.path)}"], .gcard[data-path="${CSS.escape(next.path)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

/** 空格：勾选/取消当前行（多选打标签用） */
function toggleCurrentCheck() {
  if (!S.current) return;
  const p = S.current.path;
  if (S.multi.has(p)) S.multi.delete(p);
  else S.multi.add(p);
  render();
  const el = document.querySelector(`.row[data-path="${CSS.escape(p)}"], .gcard[data-path="${CSS.escape(p)}"]`);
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
    if (onCheckClick(e)) return;
    const op = e.target.closest('[data-op]');
    const row = e.target.closest('.row, .gcard');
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
    pageSlice().forEach((f) => e.target.checked ? S.multi.add(f.path) : S.multi.delete(f.path));
    checkboxAnchor = '';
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
