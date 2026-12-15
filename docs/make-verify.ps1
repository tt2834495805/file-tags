# 生成本地渲染校验页（不依赖 WebView2 / Rust），用于 headless 截图与状态核对
param([string]$mode = 'view')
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
function demoFile(name, tags, kind) {
  var url = kind ? 'http://127.0.0.1:9999/file?path=' + encodeURIComponent('C:\\demo\\' + name) : null;
  return { path: 'C:\\demo\\' + name, name: name, tags: tags, size: 5242880, modified: 1765000000,
           preview: { kind: kind || 'none', url: url } };
}
function dbg(text) {
  var pre = document.createElement('pre');
  pre.id = 'dbg';
  pre.textContent = text;
  document.body.appendChild(pre);
}
setTimeout(function () {
  window.__ft_receive({ type: 'state', settings: { tagOnHead: true, tagCache: true, openPreview: true,
      withPath: true, oneLayer: false, simpleMode: false },
    fixedTags: ['精选', '待整理', '素材'], archivePaths: ['D:\\000\\素材库'],
    history: [['旅行', 12], ['人像', 9], ['街拍', 8], ['夜景', 6], ['美食', 5], ['宠物', 4], ['风景', 4],
              ['视频', 3], ['截图', 3], ['工作', 2], ['设计', 2], ['音乐', 1], ['电影', 1], ['文档', 1]],
    esReady: true, watching: true, port: 9999, pageSize: 100, esPath: 'D:\\000\\dev\\envi\\es.exe', argv: [] });
  window.__ft_receive({ type: 'search', items: [
    demoFile('cover.png', ['设计'], 'image'),
    demoFile('clip-demo.mp4', ['旅行'], 'video'),
    demoFile('notes.txt', ['工作'], 'text') ] });

  // 1) 单选视频，看历史标签是否撑到底 + 点开播放
  window.__ft_receive({ type: 'file', file: demoFile('clip-demo.mp4', ['旅行'], 'video') });
  setTimeout(function () {
    var ht = document.getElementById('historyTags').getBoundingClientRect();
    var cardR = document.getElementById('detailCard').getBoundingClientRect();
    var bodyH = Math.round(document.getElementById('detailBody').getBoundingClientRect().height);
    var bodyR = document.getElementById('detailBody').getBoundingClientRect();
    PREVIEWCLICK1
    setTimeout(function () {
      var v = document.getElementById('viewVideo');
      var line1 = 'DBG view=' + S.view +
        ' cardH=' + Math.round(cardR.height) + ' bodyH=' + bodyH + ' gap=' + Math.round(cardR.bottom - ht.bottom) +
        ' histH=' + Math.round(ht.height) +
        ' chips=' + document.querySelectorAll('#historyTags .chip').length +
        ' playerHidden=' + document.getElementById('viewLayer').hidden +
        ' vsrc=' + (v.getAttribute('src') || '') +
        ' vhidden=' + v.hidden;
      document.getElementById('viewClose').click();

      // 2) 换图片文件，点开看大图
      window.__ft_receive({ type: 'file', file: demoFile('cover.png', ['设计'], 'image') });
      setTimeout(function () {
        PREVIEWCLICK2
        setTimeout(function () {
          var img = document.getElementById('viewImg');
          var lay = document.getElementById('viewLayer');
          var stage = document.querySelector('.view-stage').getBoundingClientRect();
          var line2 = ' | imgHidden=' + lay.hidden +
            ' isrc=' + (img.getAttribute('src') || '') +
            ' imgShown=' + !img.hidden +
            ' stageW=' + Math.round(stage.width) + 'x' + Math.round(stage.height);
          TIMER_CLOSE
          dbg(line1 + line2 + ' errs=' + JSON.stringify(window.__errs));
        }, 300);
      }, 250);
    }, 350);
  }, 350);
}, 300);
</script>
'@

$click1 = 'document.getElementById(''preview'').click();'
$click2 = 'document.getElementById(''preview'').click();'
$timer = ''
if ($mode -eq 'layout' -or $mode -eq 'panel') { $timer = 'document.getElementById(''viewClose'').click();' }
if ($mode -eq 'panel') { $click1 = ''; $click2 = '' }
$scene = $scene.Replace('TIMER_CLOSE', $timer).Replace('PREVIEWCLICK1', $click1).Replace('PREVIEWCLICK2', $click2)
$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
Set-Content "$root\docs\_verify.html" -Value $out -Encoding utf8 -NoNewline
Write-Output "written: $root\docs\_verify.html"