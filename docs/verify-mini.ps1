# 验证简洁模式 mini 形态：DOM 精简、两排历史标签、高度上报、状态切换、退出
$root = 'D:\000\dev\code\item\zangs\Rust\file-tags'
$html = Get-Content "$root\ui\index.html" -Raw -Encoding utf8
$css  = Get-Content "$root\ui\app.css" -Raw -Encoding utf8
$js   = Get-Content "$root\ui\app.js" -Raw -Encoding utf8

$stub = @'
<script>
window.__sent = []; window.__errs = [];
window.addEventListener('error', function (e) { window.__errs.push(String(e.message)); });
window.ipc = { postMessage: function (s) { window.__sent.push(s); } };
function lastCmd(name) {
  for (var i = window.__sent.length - 1; i >= 0; i--) {
    try { var o = JSON.parse(window.__sent[i]); if (o.cmd === name) return o; } catch (e) {}
  }
  return null;
}
</script>
'@

$scene = @'
<script>
(function(){
  var log = [];
  function h(el){ return el ? Math.round(el.getBoundingClientRect().height) : -1; }
  setTimeout(function(){
    try {
      window.__ft_receive({type:'state', settings:{simpleMode:true, simpleMini:true, oneLayer:false},
        fixedTags:['收藏标记','待定'], archivePaths:[], history:(function(){var a=[];for(var i=0;i<26;i++)a.push(['标签'+i,26-i]);return a;})(),
        esReady:true, watching:true, port:0, pageSize:100, files:[], argv:[]});
      window.__ft_receive({type:'file', file:{path:'D:\\demo\\片头.mp4', name:'[甲 乙] 片头.mp4', size:1024, modified:1765000000, tags:['甲','乙']}});
    } catch(e) { log.push('state ERR ' + e.message); }
    setTimeout(function(){
      try {
        var body = document.body.className;
        log.push('class=' + body);
        log.push('smTags显示=' + getComputedStyle(document.getElementById('smTags')).display);
        log.push('smFile高=' + h(document.getElementById('smFile')));
        log.push('smHistory高=' + h(document.getElementById('smHistory')));
        log.push('smFixed高=' + h(document.getElementById('smFixed')));
        var simple = document.querySelector('.simple');
        log.push('标题栏高=' + h(document.querySelector('.titlebar')));
        log.push('simple高=' + h(simple));
        var up = lastCmd('simple_height');
        log.push('上报高度=' + (up ? up.height : 'none'));
        log.push('玻璃=' + getComputedStyle(document.querySelector('.app')).backgroundColor);
        log.push('body底=' + getComputedStyle(document.body).backgroundColor);

        // 点 mini 按钮 -> 退出 mini，应发 simple_mini on:false 且高度回 720
        document.getElementById('smMini').click();
        setTimeout(function(){
          try {
            log.push('点后class=' + document.body.className);
            var m = lastCmd('simple_mini');
            var u2 = lastCmd('simple_height');
            log.push('发simple_mini=' + (m ? m.on : 'none') + ' 发高度=' + (u2 ? u2.height : 'none'));

            // 再点一次 -> 回 mini
            document.getElementById('smMini').click();
            setTimeout(function(){
              try {
                log.push('再点class=' + document.body.className);
                var u3 = lastCmd('simple_height');
                log.push('再点发高度=' + (u3 ? u3.height : 'none'));

                // 退出简洁模式
                document.getElementById('smExit').click();
                setTimeout(function(){
                  log.push('退出class=' + document.body.className);
                  var s = lastCmd('simple');
                  log.push('发simple=' + (s ? s.on : 'none'));
                  document.title = 'DBGRESULT|' + log.join(' | ') + '|errs=' + window.__errs.length;
                }, 120);
              } catch(e) { document.title = 'DBGRESULT|内3 ' + e.message; }
            }, 150);
          } catch(e) { document.title = 'DBGRESULT|内2 ' + e.message; }
        }, 150);
      } catch(e) { document.title = 'DBGRESULT|内1 ' + e.message; }
    }, 300);
  }, 150);
})();
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
$tmp = "$root\docs\_verify-mini.html"
Set-Content "$tmp" -Value $out -Encoding utf8 -NoNewline

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$prof = "$env:TEMP\ft-mini-prof-$(Get-Date -Format 'HHmmssfff')"
$ep = Start-Process $edge -PassThru -ArgumentList @('--headless=new', '--disable-gpu', '--window-size=392,900',
  '--remote-debugging-port=9351', "--user-data-dir=$prof", "file:///$($tmp -replace '\\','/')")
$hit = ''
for ($i = 0; $i -lt 14; $i++) {
  Start-Sleep -Milliseconds 700
  try {
    $t = (Invoke-RestMethod 'http://127.0.0.1:9351/json/list' -TimeoutSec 3) |
      ForEach-Object { $_.title } | Where-Object { $_ -like 'DBGRESULT*' } | Select-Object -First 1
    if ($t) { $hit = $t; break }
  } catch { }
}
if ($hit) { $hit } else { '没拿到 DBGRESULT（页面可能没执行完）' }
if ($ep -and -not $ep.HasExited) { $ep | Stop-Process -Force -ErrorAction SilentlyContinue }
Remove-Item $tmp -Force -ErrorAction SilentlyContinue
Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue