# 生成视频兜底链路的前端校验页（headless 打开，输出一行 DBG）
$root = 'D:\000\dev\code\item\zangs\Rust\file-tags'
$html = Get-Content "$root\ui\index.html" -Raw -Encoding utf8
$css  = Get-Content "$root\ui\app.css" -Raw -Encoding utf8
$js   = Get-Content "$root\ui\app.js" -Raw -Encoding utf8

$stub = @'
<script>
window.__sent = []; window.__errs = [];
window.addEventListener('error', function (e) { window.__errs.push(String(e.message)); });
window.ipc = { postMessage: function (s) { window.__sent.push(s); } };
</script>
'@

$scene = @'
<script>
function dbg(text) {
  var pre = document.createElement('pre'); pre.id = 'dbg';
  pre.textContent = text; document.body.appendChild(pre);
}
var PATH = 'C:\\demo\\clip.flv';
function mkVideo() {
  return { path: PATH, name: 'clip.flv', tags: ['旅行'], size: 5242880, modified: 1765000000,
           preview: { kind: 'video', ext: 'flv',
                      url: 'http://127.0.0.1:9999/file?path=none' } };
}
function cmds() { return window.__sent.map(function (s) { var o = JSON.parse(s); return o.cmd; }); }
setTimeout(function () {
  window.__ft_receive({ type: 'state', settings: { tagOnHead: true, tagCache: true, openPreview: true,
      withPath: true, oneLayer: false, simpleMode: false }, fixedTags: [], archivePaths: [],
    history: [['旅行', 12]], esReady: true, watching: true, port: 9999, pageSize: 100, argv: [] });
  window.__ft_receive({ type: 'search', items: [mkVideo()] });
  window.__ft_receive({ type: 'file', file: mkVideo() });

  setTimeout(function () {
    var thumbAsk = cmds().indexOf('video_thumb') >= 0;
    document.getElementById('preview').click();
    setTimeout(function () {
      var askedPrep = cmds().indexOf('video_prepare') >= 0;
      // 1) 后端开播：给到流地址
      window.__ft_receive({ type: 'videoState', path: PATH, state: 'live',
        pct: 0, text: '转码中', url: 'http://127.0.0.1:9999/live?path=live.mp4' });
      var v = document.querySelector('#preview video');
      var srcLive = v ? (v.getAttribute('src') || '').indexOf('/live?') >= 0 : false;
      var pill = document.querySelector('#preview .pv-prep.live');
      var playing = document.getElementById('preview').dataset.mode === 'playing';

      // 2) 进度进来 → 胶囊更新、不挡画面（不是底部条）
      window.__ft_receive({ type: 'videoState', path: PATH, state: 'working', pct: 37, text: '转码中' });
      var pill2 = document.querySelector('#preview .pv-prep.live');
      var pillText = pill2 ? pill2.querySelector('.t').textContent : 'none';
      var pillRect = pill2 ? pill2.getBoundingClientRect() : null;
      var boxRect = document.getElementById('preview').getBoundingClientRect();
      var topLeft = pillRect ? (pillRect.top - boxRect.top < 20 && pillRect.left - boxRect.left < 20) : false;

      // 3) 转完 → 胶囊消失、地址不换（不打断播放）
      window.__ft_receive({ type: 'videoState', path: PATH, state: 'done',
        pct: 100, text: '转码完成', url: 'http://127.0.0.1:9999/file?path=cached.mp4' });
      var v2 = document.querySelector('#preview video');
      var srcKept = v2 ? (v2.getAttribute('src') || '').indexOf('/live?') >= 0 : false;
      var pillGone = !document.querySelector('#preview .pv-prep');
      var cachedOk = !!(S.vcache[PATH] && S.vcache[PATH].ready);

      // 4) 停止再点 → 这次直接用缓存成品（可拖动进度条）
      document.querySelector('#preview .pv-stop').click();
      document.getElementById('preview').click();
      var v3 = document.querySelector('#preview video');
      var srcCached = v3 ? (v3.getAttribute('src') || '').indexOf('cached.mp4') >= 0 : false;
      var asks = cmds().filter(function (c) { return c === 'video_prepare'; }).length;

      dbg('DBG thumbAsk=' + thumbAsk + ' askedPrep=' + askedPrep + ' srcLive=' + srcLive +
          ' pill=' + !!pill + ' playing=' + playing + ' pillText=' + pillText +
          ' atTopLeft=' + topLeft + ' doneKeepsSrc=' + srcKept + ' pillGone=' + pillGone +
          ' cached=' + cachedOk + ' reuseSrc=' + srcCached + ' prepCalls=' + asks +
          ' errs=' + JSON.stringify(window.__errs));
    }, 500);
  }, 500);
}, 350);
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
Set-Content "$root\docs\_verify-video.html" -Value $out -Encoding utf8 -NoNewline
Write-Output "written"