# 截一张"转码进度条"状态的示意图（假数据、假封面，不含任何真实文件名）
$root = 'D:\000\dev\code\item\zangs\Rust\file-tags'
$html = Get-Content "$root\ui\index.html" -Raw -Encoding utf8
$css  = Get-Content "$root\ui\app.css" -Raw -Encoding utf8
$js   = Get-Content "$root\ui\app.js" -Raw -Encoding utf8

$stub = @'
<script>
window.__sent = []; window.__errs = [];
window.ipc = { postMessage: function (s) { window.__sent.push(s); } };
</script>
<style>
/* 示意用：把视频区换成渐变，并隐藏黑底 video，避免截图全是黑块 */
#preview { background: linear-gradient(140deg, #34304a 0%, #232a42 55%, #141a28 100%) !important; }
#preview video { opacity: 0 !important; }
</style>
'@

$scene = @'
<script>
setTimeout(function () {
  window.__ft_receive({ type: 'state', settings: { tagOnHead: true, tagCache: true, openPreview: true,
      withPath: true, oneLayer: false, simpleMode: false },
    fixedTags: ['精选', '待整理', '素材'],
    archivePaths: ['D:\\素材库'],
    history: [['旅行', 23], ['人像', 18], ['街拍', 15], ['夜景', 12], ['美食', 9], ['宠物', 7],
              ['风景', 6], ['视频', 5], ['截图', 4], ['工作', 3], ['设计', 2], ['音乐', 1]],
    esReady: true, watching: true, port: 9999, pageSize: 100, argv: [] });
  var f = { path: 'D:\\素材库\\示例片段.wmv', name: '示例片段.wmv', tags: ['旅行', '视频'],
            size: 18 * 1048576, modified: 1765000000,
            preview: { kind: 'video', ext: 'wmv', url: 'http://127.0.0.1:9999/file?path=none' } };
  window.__ft_receive({ type: 'search', items: [f] });
  window.__ft_receive({ type: 'file', file: f });
  setTimeout(function () {
    document.getElementById('preview').click();
    // 边转边播：流一上来就放，左上角小胶囊报进度
    window.__ft_receive({ type: 'videoState', path: f.path, state: 'live', pct: 0,
      text: '转码中', dur: 60, seek: 0, url: 'http://127.0.0.1:9999/live?path=live.mp4' });
    window.__ft_receive({ type: 'videoState', path: f.path, state: 'working', pct: 58,
      text: '转码中', dur: 60, seek: 0 });
    // 拖到 32 秒：自己画的进度条要显示出播放位置
    setTimeout(function () {
      var track = document.querySelector('#preview .pv-track');
      if (!track) return;
      var v = document.querySelector('#preview video');
      try {
        Object.defineProperty(v, 'currentTime', { value: 32, configurable: true });
        Object.defineProperty(v, 'paused', { value: false, configurable: true });
      } catch (e) {}
      if (PL) { PL.base = 0; PL.dur = 60; if (PL.paint) PL.paint(); }
    }, 120);
  }, 400);
}, 300);
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
$tmp = "$root\docs\_shot-video.html"
Set-Content $tmp -Value $out -Encoding utf8 -NoNewline
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path $edge)) { $edge = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
$png = "$root\docs\ui-video-prep.png"
& $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1.5 --window-size=1240,960 --virtual-time-budget=5000 --user-data-dir="$env:TEMP\ft-p-l2" --screenshot="$png" "file:///$($tmp -replace '\\','/')?v=$([DateTime]::Now.Ticks)" 2>&1 | Out-Null
Remove-Item $tmp -ErrorAction SilentlyContinue
if (Test-Path $png) { "shot ok: " + (Get-Item $png).Length } else { "shot failed" }