/* ---------------- mini 形态 ----------------
   只留 titlebar / 文件名 / 输入框 / 固定标签 / 两排历史标签；
   窗口高度由前端量内容后报给后端，CSS 里 .simple 是 height:auto 所以不会出现循环。 */
function applyMini(on, restoreHeight = true) {
  const was = document.body.classList.contains('simple-mini');
  document.body.classList.toggle('simple-mini', on);
  // html 那层底色也得一起摘掉，否则页面永远不透
  document.documentElement.classList.toggle('simple-mini', on);
  if (typeof renderSimplePreview === 'function') renderSimplePreview();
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