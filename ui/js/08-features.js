/* ---------------- 扩展功能：批量操作条 / 面板尺寸 / 视频记忆 / 帮助 / 导出导入 ---------------- */

/* ---------- 面板尺寸偏好（存后端 store.json，重启后还原；WebView 里 localStorage 不可用） ---------- */
function syncUiPrefsFromState(ui) {
  if (!ui) return;
  S.ui.detailW = +ui.detailW || 0;
  S.ui.pvH = +ui.pvH || 0;
  S.vmem.vol = typeof ui.vol === 'number' ? Math.max(0, Math.min(1, ui.vol)) : 1;
  S.vmem.mute = !!ui.mute;
  S.vmem.pos = ui.vpos || {};
  applyUiPrefs();
}

function persistUiPrefs() {
  send({
    cmd: 'ui_set',
    ui: {
      detailW: S.ui.detailW | 0,
      pvH: S.ui.pvH | 0,
      vol: S.vmem.vol,
      mute: !!S.vmem.mute,
    },
  });
}

function applyUiPrefs() {
  const root = document.documentElement;
  if (S.ui.detailW >= 300) root.style.setProperty('--detail-w', Math.round(S.ui.detailW) + 'px');
  if (S.ui.pvH >= 96) root.style.setProperty('--pv-h', Math.round(S.ui.pvH) + 'px');
}

function wireSplitters() {
  const split = $('splitCol');
  if (split) {
    split.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { split.setPointerCapture(e.pointerId); } catch (err) {}
      split.classList.add('dragging');
      document.body.classList.add('resizing-col');
      const move = (ev) => {
        const main = document.querySelector('.main').getBoundingClientRect();
        // 详情面板在右侧：右边缘 = main 右沿 - 12px 内边距
        const right = main.right - 12 - ev.clientX;
        const max = Math.min(window.innerWidth * 0.62, main.width - 360);
        const w = Math.max(300, Math.min(max, right));
        S.ui.detailW = Math.round(w);
        applyUiPrefs();
      };
      const up = () => {
        split.classList.remove('dragging');
        document.body.classList.remove('resizing-col');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        persistUiPrefs();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  const pv = $('pvResize');
  if (pv) {
    pv.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { pv.setPointerCapture(e.pointerId); } catch (err) {}
      const startY = e.clientY;
      const startH = $('preview').getBoundingClientRect().height || 152;
      const move = (ev) => {
        const h = Math.max(96, Math.min(520, startH + (ev.clientY - startY)));
        S.ui.pvH = Math.round(h);
        applyUiPrefs();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        persistUiPrefs();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }
}

/* ---------- 视频：记住音量 / 静音与上次播放位置 ---------- */
function getVideoPos(path) {
  return +(S.vmem.pos[path] || 0);
}

function setVideoPos(path, sec) {
  if (!path) return;
  const v = sec > 3 ? Math.round(sec * 10) / 10 : 0;
  if (v > 0) S.vmem.pos[path] = v;
  else delete S.vmem.pos[path];
  send({ cmd: 'video_pos', path, sec: v });
}

function clearVideoPos(path) {
  if (!path || !(path in S.vmem.pos)) return;
  delete S.vmem.pos[path];
  send({ cmd: 'video_pos', path, sec: 0 });
}

/** 新起的 <video> 统一在这里挂记忆：音量、静音、进度保存 */
function bindVideoMem(path, v) {
  if (!v || !path) return;
  const vol = +S.vmem.vol;
  v.volume = isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 1;
  v.muted = !!S.vmem.mute;
  v.addEventListener('volumechange', () => {
    S.vmem.vol = v.volume;
    S.vmem.mute = v.muted;
    persistUiPrefs();
  });
  let lastSave = 0;
  v._ended = false;
  const saveNow = () => {
    if (v._ended) return;
    const cur = (PL && PL.path === path ? PL.base || 0 : 0) + (v.currentTime || 0);
    setVideoPos(path, cur);
  };
  v._savePos = saveNow;
  v.addEventListener('timeupdate', () => {
    const now = Date.now();
    if (now - lastSave > 1000) { lastSave = now; saveNow(); }
  });
  v.addEventListener('ended', () => { v._ended = true; clearVideoPos(path); });
  v.addEventListener('play', () => { v._ended = false; });
  // 播完后又拖回去看：取消「已结束」标记，暂停 / 切换时照常记住新位置
  v.addEventListener('seeking', () => { v._ended = false; });
  v.addEventListener('pause', saveNow);
}

/** 原生可播或已转好的成品：元数据一到就跳到上次的位置 */
function applyResume(v, path) {
  const sec = getVideoPos(path);
  if (!(sec > 3)) return;
  const jump = () => {
    v.removeEventListener('loadedmetadata', jump);
    const dur = v.duration;
    // 距结尾不到 3 秒（短视频按 15% 算）就不续播了，让它从头 / 正常结束
    const tail = isFinite(dur) && dur > 0 ? Math.min(3, dur * 0.15) : 3;
    if (isFinite(dur) && dur > 0 && sec >= dur - tail) return;
    try { v.currentTime = sec; } catch (e) {}
  };
  v.addEventListener('loadedmetadata', jump);
}

/* ---------- 多选批量操作条 ---------- */
let _bbCommonSig = '';

/** S.files 内容版本不变时复用 path → file 的查找表 */
function fileByPath(p) {
  if (!S._fmap || S._fmapRev !== S.filesRev) {
    S._fmap = new Map(S.files.map((f) => [f.path, f]));
    S._fmapRev = S.filesRev;
  }
  return S._fmap.get(p);
}

function batchCommonTags() {
  if (!S.multi.size) return [];
  let common = null;
  for (const p of S.multi) {
    const f = fileByPath(p);
    if (!f) continue;
    const t = f.tags || [];
    common = common ? common.filter((x) => t.includes(x)) : t.slice();
    if (!common.length) break;
  }
  return common || [];
}

function batchUnionTags() {
  const out = new Set();
  for (const p of S.multi) {
    const f = fileByPath(p);
    if (f && f.tags) f.tags.forEach((t) => out.add(t));
  }
  return [...out];
}

function renderBatchBar() {
  const bar = $('batchBar');
  if (!bar) return;
  const on = S.multi.size > 0;
  bar.hidden = !on;
  if (!on) { _bbCommonSig = ''; return; }
  $('bbCount').textContent = S.multi.size;
  const common = batchCommonTags();
  const sig = common.join('\u0001');
  if (sig !== _bbCommonSig) {
    _bbCommonSig = sig;
    $('bbCommon').innerHTML = common.length
      ? `<span class="bb-lbl">共有</span>`
        + common.slice(0, 8).map((t) => `<span class="chip">${esc(t)}<button class="x" data-bb-del="${esc(t)}" title="从所有选中文件移除">×</button></span>`).join('')
        + (common.length > 8 ? `<span class="cell-muted">+${common.length - 8}</span>` : '')
      : '';
  }
}

function submitBatchTags() {
  const input = $('bbInput');
  const tags = (input.value || '').replace(/[\[\]]/g, ' ').split(/[\s,，、]+/).filter(Boolean);
  if (!tags.length) return;
  const badT = tags.find((t) => BAD_TAG_CHARS.test(t));
  if (badT) { toast(`标签「${badT}」里有文件名不能用的字符（可换成全角符号）`, 'error'); return; }
  if (!S.multi.size) return;
  send({ cmd: 'add_tags', paths: [...S.multi], tags });
  input.value = '';
}

function stripBatchTags() {
  if (!S.multi.size) return;
  const tags = batchUnionTags();
  if (!tags.length) { toast('选中的文件都没有标签', 'info'); return; }
  send({ cmd: 'del_tag_many', paths: [...S.multi], tags });
}

/* ---------- 快捷键帮助面板 ---------- */
const HELP_SECTIONS = [
  { title: '列表', rows: [
    [['↑', '↓'], '切换当前文件（← → 同样可用）'],
    [['空格'], '勾选 / 取消当前行'],
    [['Enter'], '聚焦下方标签输入框'],
    [['Ctrl', 'A'], '全选当前页；再按一次取消本页全选'],
    [['Shift', '点击复选框'], '从上次点击的行连选到当前行'],
  ] },
  { title: '标签', rows: [
    [['Enter'], '添加输入框里的标签（补全展开时先采用补全）'],
    [['↑', '↓'], '在补全建议里上下选择（正常 / 简洁模式都可用）'],
    [['Tab'], '采用当前补全建议'],
    [['Ctrl', 'Z'], '撤销上一次改名（焦点不在输入框时）'],
    [['点击标签'], '点固定 / 历史标签直接加到文件；开启「暂存标签」时回填输入框'],
  ] },
  { title: '预览', rows: [
    [['点击预览'], '图片 / 文本放大查看，视频在卡片内直接播放'],
    [['←', '→'], '放大预览时切换到上一个 / 下一个可预览文件'],
    [['拖动边缘'], '拖预览下方横条调整预览高度；拖列表与详情之间的缝隙调整详情宽度'],
    [['Esc'], '关闭放大预览或弹层'],
  ] },
  { title: '简洁 / mini 模式', rows: [
    [['空格'], '暂存 / 取消暂存当前文件（凑一批一起打标签）'],
    [['Enter'], '添加输入框里的标签'],
  ] },
  { title: '其他', rows: [
    [['?'], '打开 / 关闭快捷键一览'],
    [['Ctrl', 'A'], '批量操作条出现后可直接批量加标签 / 移除共有标签'],
  ] },
];

function renderHelpModal() {
  const box = $('helpList');
  if (!box) return;
  box.innerHTML = HELP_SECTIONS.map((sec) =>
    `<div class="help-sec"><h4>${esc(sec.title)}</h4>`
    + sec.rows.map(([keys, desc]) =>
      `<div class="help-row"><span class="help-keys">`
      + keys.map((k) => `<kbd>${esc(k)}</kbd>`).join('<span class="hk-or">+</span>')
      + `</span><span>${esc(desc)}</span></div>`).join('')
    + `</div>`).join('');
}

function openHelpModal() {
  renderHelpModal();
  $('helpModal').hidden = false;
}

function closeHelpModal() { $('helpModal').hidden = true; }

/* ---------- 导出 / 导入方式选择弹层 ---------- */
function openExportModal() {
  const sub = $('exportFilteredSub');
  if (sub) sub.textContent = `把当前列表里的 ${visibleFiles().length} 个文件（含未打标签）导出为 CSV：路径、文件名、标签、大小、修改时间`;
  renderBackupBox();
  $('exportModal').hidden = false;
}

/** 自动备份区：展示目录 / 最近备份时间，切换按钮显隐 */
function fmtBackupStamp(s) {
  if (!s) return '';
  if (/^\d{8}-\d{6}Z$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(9, 11)}:${s.slice(11, 13)} UTC`;
  return s;
}

function renderBackupBox() {
  const st = $('bkStatus');
  if (!st) return;
  const b = S.backup || {};
  const on = !!(b.dir && b.dir.trim());
  $('bkNow').hidden = !on;
  $('bkOff').hidden = !on;
  $('bkChoose').textContent = on ? '更换备份目录' : '选择备份目录';
  st.innerHTML = on
    ? `目录：${esc(b.dir)}<br>最近备份：${b.last ? esc(fmtBackupStamp(b.last)) : '尚未备份'}（保留最近 ${b.keep || 10} 份）`
    : '未开启';
}

function closeExportModal() { $('exportModal').hidden = true; }

function openImportModal() { $('importModal').hidden = false; }

function closeImportModal() { $('importModal').hidden = true; }

function wireExtras() {
  applyUiPrefs();
  wireSplitters();

  // 批量操作条
  if ($('bbAdd')) $('bbAdd').onclick = submitBatchTags;
  if ($('bbInput')) $('bbInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitBatchTags(); }
    if (e.key === 'Escape') { $('bbInput').blur(); }
  });
  if ($('bbStrip')) $('bbStrip').onclick = stripBatchTags;
  if ($('bbClear')) $('bbClear').onclick = () => { S.multi.clear(); checkboxAnchor = ''; render(); };
  document.addEventListener('click', (e) => {
    const del = e.target.closest('[data-bb-del]');
    if (del) {
      if (S.multi.size) send({ cmd: 'del_tag_many', paths: [...S.multi], tags: [del.dataset.bbDel] });
    }
  });

  // 快捷键帮助
  if ($('btnHelp')) $('btnHelp').onclick = () => ($('helpModal').hidden ? openHelpModal() : closeHelpModal());
  if ($('helpClose')) $('helpClose').onclick = closeHelpModal;
  if ($('helpModal')) $('helpModal').addEventListener('click', (e) => { if (e.target.id === 'helpModal') closeHelpModal(); });
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable);
    if (e.key === 'Escape') {
      if (!$('helpModal').hidden) { closeHelpModal(); return; }
      if (!$('exportModal').hidden) { closeExportModal(); return; }
      if (!$('importModal').hidden) { closeImportModal(); return; }
      return;
    }
    if (inInput) return;
    if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if ($('helpModal').hidden) openHelpModal(); else closeHelpModal();
    }
  });

  // 导出 / 导入弹层
  if ($('exportModalClose')) $('exportModalClose').onclick = closeExportModal;
  if ($('importModalClose')) $('importModalClose').onclick = closeImportModal;
  if ($('exportModal')) $('exportModal').addEventListener('click', (e) => { if (e.target.id === 'exportModal') closeExportModal(); });
  if ($('importModal')) $('importModal').addEventListener('click', (e) => { if (e.target.id === 'importModal') closeImportModal(); });
  if ($('exportFull')) $('exportFull').onclick = () => {
    closeExportModal();
    const files = S.files
      .filter((f) => f.tags && f.tags.length)
      .slice(0, 5000)
      .map((f) => ({ path: f.path, name: f.name, tags: f.tags }));
    send({ cmd: 'export_backup', mode: 'full', files });
  };
  if ($('exportFiltered')) $('exportFiltered').onclick = () => {
    closeExportModal();
    const files = visibleFiles().slice(0, 20000).map((f) => ({
      path: f.path, name: f.name, tags: f.tags || [], size: f.size || 0, modified: f.modified || 0,
    }));
    if (!files.length) { toast('当前列表是空的，没有可导出的文件', 'info'); return; }
    send({ cmd: 'export_backup', mode: 'filtered', files });
  };
  if ($('importOverwrite')) $('importOverwrite').onclick = () => { closeImportModal(); send({ cmd: 'import_backup', mode: 'overwrite' }); };
  if ($('importMerge')) $('importMerge').onclick = () => { closeImportModal(); send({ cmd: 'import_backup', mode: 'merge' }); };

  // 自动备份
  if ($('bkChoose')) $('bkChoose').onclick = () => send({ cmd: 'auto_backup_set' });
  if ($('bkNow')) $('bkNow').onclick = () => send({ cmd: 'auto_backup_now' });
  if ($('bkOff')) $('bkOff').onclick = () => send({ cmd: 'auto_backup_off' });
}