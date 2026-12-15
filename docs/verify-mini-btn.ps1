# 验证简洁模式里 mini / 退出 两个按钮始终贴在右边（切 mini 不左右跳）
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
(function(){
  function gap(id) {
    var b = document.getElementById(id).getBoundingClientRect();
    var c = document.querySelector('.simple').getBoundingClientRect();
    return Math.round(c.right - b.right) + '/' + Math.round(b.left - c.left);
  }
  setTimeout(function(){
    window.__ft_receive({type:'state', settings:{simpleMode:true, simpleMini:false, oneLayer:false},
      fixedTags:['收藏标记'], archivePaths:[], history:[['甲',3],['乙',2]], esReady:true, watching:true,
      port:0, pageSize:100, files:[], argv:[]});
    window.__ft_receive({type:'file', file:{path:'D:\\demo\\x.mp4', name:'x.mp4', size:1, modified:0, tags:[]}});
  }, 100);
  setTimeout(function(){
    var log = [];
    log.push('常规 距右/距左=' + gap('smMini'));
    document.getElementById('smMini').click();
    setTimeout(function(){
      log.push('mini 距右/距左=' + gap('smMini'));
      log.push('mini class=' + document.body.className);
      document.title = 'DBGRESULT|' + log.join(' | ') + '|errs=' + window.__errs.length;
    }, 350);
  }, 700);
})();
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
$tmp = "$root\docs\_verify-minibtn.html"
Set-Content "$tmp" -Value $out -Encoding utf8 -NoNewline

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$prof = "$env:TEMP\ft-minibtn-$(Get-Date -Format 'HHmmssfff')"
$ep = Start-Process $edge -PassThru -ArgumentList @('--headless=new', '--disable-gpu', '--window-size=392,900',
  '--remote-debugging-port=9353', "--user-data-dir=$prof", "file:///$($tmp -replace '\\','/')")
$hit = ''
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Milliseconds 700
  try {
    $t = (Invoke-RestMethod 'http://127.0.0.1:9353/json/list' -TimeoutSec 3) |
      ForEach-Object { $_.title } | Where-Object { $_ -like 'DBGRESULT*' } | Select-Object -First 1
    if ($t) { $hit = $t; break }
  } catch { }
}
if ($hit) { $hit } else { '没拿到 DBGRESULT' }
if ($ep -and -not $ep.HasExited) { $ep | Stop-Process -Force -ErrorAction SilentlyContinue }
Remove-Item $tmp -Force -ErrorAction SilentlyContinue
Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue