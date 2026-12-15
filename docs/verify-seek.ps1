# 生成"拖动进度条"链路的前端校验页（headless 打开，输出一行 DBG）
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
var PATH = 'C:\\demo\\clip.wmv';
function mkVideo() {
  return { path: PATH, name: 'clip.wmv', tags: ['旅行'], size: 5242880, modified: 1765000000,
           preview: { kind: 'video', ext: 'wmv',
                      url: 'http://127.0.0.1:9999/file?path=none' } };
}
function msgs(cmd) {
  return window.__sent.map(function (s) { return JSON.parse(s); })
                      .filter(function (o) { return o.cmd === cmd; });
}
function peek(e, type) {
  var ev = new PointerEvent(type, { clientX: e.clientX, clientY: e.clientY,
    bubbles: true, cancelable: true, pointerId: 1 });
  return ev;
}
setTimeout(function () {
  window.__ft_receive({ type: 'state', settings: { tagOnHead: true, tagCache: true, openPreview: true,
      withPath: true, oneLayer: false, simpleMode: false }, fixedTags: [], archivePaths: [],
    history: [['旅行', 12]], esReady: true, watching: true, port: 9999, pageSize: 100, argv: [] });
  window.__ft_receive({ type: 'search', items: [mkVideo()] });
  window.__ft_receive({ type: 'file', file: mkVideo() });

  setTimeout(function () {
    document.getElementById('preview').click();

    setTimeout(function () {
      var p0 = msgs('video_prepare');
      var seek0 = p0.length ? (p0[0].seek || 0) : -1;

      // 1) 后端开播（从头）
      window.__ft_receive({ type: 'videoState', path: PATH, state: 'live', pct: 0,
        text: '转码中', dur: 60, seek: 0, url: 'http://127.0.0.1:9999/live?path=live.mp4' });
      var v = document.querySelector('#preview video');
      var ctl = document.querySelector('#preview .pv-ctl');
      var liveMode = !!(v && v.controls === false && ctl && !ctl.hidden);
      var t0 = ctl ? ctl.querySelector('.pv-time').textContent : '';

      // 2) 拖到 60%
      var track = document.querySelector('#preview .pv-track');
      var r = track.getBoundingClientRect();
      var x = r.left + r.width * 0.6;
      var y = r.top + r.height / 2;
      track.dispatchEvent(peek({ clientX: x, clientY: y }, 'pointerdown'));
      track.dispatchEvent(peek({ clientX: x, clientY: y }, 'pointermove'));
      var hintShown = !document.querySelector('#preview .pv-hint').hidden;
      track.dispatchEvent(peek({ clientX: x, clientY: y }, 'pointerup'));

      var p1 = msgs('video_prepare');
      var seekWant = p1.length ? p1[p1.length - 1].seek : -1;
      var pillTxt = (function () {
        var el = document.querySelector('#preview .pv-prep .t');
        return el ? el.textContent : 'none';
      })();

      // 3) 后端从 36 秒起转，流回来了
      window.__ft_receive({ type: 'videoState', path: PATH, state: 'live', pct: 60,
        text: '转码中', dur: 60, seek: seekWant,
        url: 'http://127.0.0.1:9999/live?path=v36.mp4' });
      var v2 = document.querySelector('#preview video');
      var srcV36 = v2 ? (v2.getAttribute('src') || '').indexOf('v36.mp4') >= 0 : false;
      var t1 = document.querySelector('#preview .pv-time').textContent;
      var fillW = document.querySelector('#preview .pv-fill').style.width;

      // 4) 整片转完：不打断播放
      window.__ft_receive({ type: 'videoState', path: PATH, state: 'done', pct: 100,
        text: '转码完成', dur: 60, seek: 0, url: 'http://127.0.0.1:9999/file?path=cached.mp4' });
      var v3 = document.querySelector('#preview video');
      var kept = v3 ? (v3.getAttribute('src') || '').indexOf('v36.mp4') >= 0 : false;

      // 5) 停止再点：这次用完整成品，回到原生控制条
      document.querySelector('#preview .pv-stop').click();
      document.getElementById('preview').click();
      var v4 = document.querySelector('#preview video');
      var ctl4 = document.querySelector('#preview .pv-ctl');
      var nativeMode = !!(v4 && v4.controls === true && ctl4 && ctl4.hidden);
      var srcCached = v4 ? (v4.getAttribute('src') || '').indexOf('cached.mp4') >= 0 : false;

      dbg('DBG seek0=' + seek0 + ' liveMode=' + liveMode + ' t0=' + t0 +
          ' hintShown=' + hintShown + ' seekWant=' + seekWant.toFixed(1) +
          ' pill=' + pillTxt + ' srcV36=' + srcV36 + ' t1=' + t1 + ' fill=' + fillW +
          ' doneKeepsSrc=' + kept + ' nativeMode=' + nativeMode + ' srcCached=' + srcCached +
          ' errs=' + JSON.stringify(window.__errs));
    }, 600);
  }, 600);
}, 350);
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
Set-Content "$root\docs\_verify-seek.html" -Value $out -Encoding utf8 -NoNewline
Write-Output "written"