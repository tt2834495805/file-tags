# 验证「切到历史标签视图再切回文件视图后，翻页按钮还有效」
# 新版 Edge 的 --dump-dom 已经不出内容，改用 --remote-debugging-port 读 document.title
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
  var log = [];
  try {
    var files = [];
    for (var i = 0; i < 250; i++) files.push({path:'D:\\demo\\f'+i+'.txt', name:'f'+i+'.txt', size:1024, modified:1765000000, tags:[]});
    setTimeout(function(){
      try {
        window.__ft_receive({type:'state', settings:{}, fixedTags:[], archivePaths:[], history:[['演示',3]],
          esReady:true, watching:false, port:0, pageSize:100, argv:[]});
        window.__ft_receive({type:'search', items:files});
        log.push('初始=' + document.getElementById('pgCur').textContent);
        document.querySelector('.nav-item[data-view="tags"]').click();
        log.push('标签视图有翻页=' + !!document.querySelector('.list-card #pgNext'));
        document.querySelector('.nav-item[data-view="files"]').click();
        var next = document.getElementById('pgNext');
        log.push('回文件有翻页=' + !!next + ' disabled=' + (next && next.disabled));
        if (next) next.click();
        log.push('下一页后=' + document.getElementById('pgCur').textContent);
        var prev = document.getElementById('pgPrev');
        if (prev) prev.click();
        log.push('上一页后=' + document.getElementById('pgCur').textContent);
      } catch(e) { log.push('ERR ' + e.message); }
      document.title = 'DBGRESULT|' + log.join(' | ') + '|errs=' + window.__errs.length;
    }, 200);
  } catch(e) { document.title = 'DBGRESULT|外层 ' + e.message; }
})();
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
$tmp = "$root\docs\_verify-pager.html"
Set-Content "$tmp" -Value $out -Encoding utf8 -NoNewline

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
# 每次用新的 profile，旧 profile 里残留的崩溃标记会让 headless 起不来
$prof = "$env:TEMP\ft-pager-prof-$(Get-Date -Format 'HHmmssfff')"
# 别按进程名杀 Edge，会把用户自己的浏览器窗口一起关掉：只收自己起的这个进程
$ep = Start-Process $edge -PassThru -ArgumentList @('--headless=new', '--disable-gpu', '--remote-debugging-port=9345',
  "--user-data-dir=$prof", "file:///$($tmp -replace '\\','/')")
$hit = ''
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Milliseconds 700
  try {
    $t = (Invoke-RestMethod 'http://127.0.0.1:9345/json/list' -TimeoutSec 3) |
      ForEach-Object { $_.title } | Where-Object { $_ -like 'DBGRESULT*' } | Select-Object -First 1
    if ($t) { $hit = $t; break }
  } catch { }
}
if ($hit) { $hit } else { '没拿到 DBGRESULT（页面可能没执行完）' }
if ($ep -and -not $ep.HasExited) { $ep | Stop-Process -Force -ErrorAction SilentlyContinue }
Remove-Item $tmp -Force -ErrorAction SilentlyContinue
Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue