# 验证简洁模式下点历史/固定标签能直接落到当前文件（而不是塞进隐藏的 #tagInput）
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
  var CMD = { cmd: 'add_tags', paths: ['D:\\demo\\片头.mp4'], tags: ['旅行'] };
  try {
    setTimeout(function(){
      try {
        var f = {path:'D:\\demo\\片头.mp4', name:'片头.mp4', size:2048, modified:1765000000, tags:['旅行']};
        window.__ft_receive({type:'state', settings:{tagCache:true, tagOnHead:true, openPreview:true,
          withPath:true, oneLayer:false, simpleMode:false}, fixedTags:['收藏标记'], archivePaths:[],
          history:[['旅行',12],['待剪',3]], esReady:true, watching:true, port:0, pageSize:100, argv:[]});
        window.__ft_receive({type:'search', items:[f]});
        window.__ft_receive({type:'file', file:f});

        // 进简洁模式
        window.__ft_receive({type:'simple', on:true});
        log.push('简洁模式=' + document.body.classList.contains('simple-on'));
        log.push('历史chip数=' + document.querySelectorAll('#smHistory [data-add-tag]').length);

        // 点第二个历史标签「待剪」
        var chips = document.querySelectorAll('#smHistory [data-add-tag]');
        window.__sent.length = 0;
        chips[1].click();
        var last = window.__sent.length ? JSON.parse(window.__sent[window.__sent.length - 1]) : null;
        log.push('点历史标签→' + (last ? (last.cmd + ' ' + JSON.stringify(last.tags) + ' → ' + (last.paths||[]).length + '个文件, ' + last.paths[0]) : '没发出命令'));
        log.push('输框为空=' + (document.getElementById('tagInput').value === ''));

        // 点固定标签「收藏标记」
        window.__sent.length = 0;
        document.querySelector('#smFixed [data-add-tag]').click();
        var last2 = window.__sent.length ? JSON.parse(window.__sent[window.__sent.length - 1]) : null;
        log.push('点固定标签→' + (last2 ? (last2.cmd + ' ' + JSON.stringify(last2.tags)) : '没发出命令'));

        // 简洁模式输入框手动添加
        window.__sent.length = 0;
        document.getElementById('smInput').value = '甲 乙';
        document.getElementById('smAdd').click();
        var last3 = window.__sent.length ? JSON.parse(window.__sent[window.__sent.length - 1]) : null;
        log.push('手输添加→' + (last3 ? (last3.cmd + ' ' + JSON.stringify(last3.tags)) : '没发出命令'));

        // 回正常模式后，tagCache 仍然只回填输入框，不直接落盘
        window.__ft_receive({type:'simple', on:false});
        window.__sent.length = 0;
        document.querySelector('#fixedTags [data-add-tag]').click();
        var last4 = window.__sent.length ? JSON.parse(window.__sent[window.__sent.length - 1]) : null;
        log.push('正常模式点固定标签→' + (last4 ? last4.cmd : '未发命令（只回填输入框）') +
                 ', 输入框="' + document.getElementById('tagInput').value + '"');
      } catch(e) { log.push('ERR ' + e.message); }
      document.title = 'DBGRESULT|' + log.join(' | ') + '|errs=' + window.__errs.length;
    }, 250);
  } catch(e) { document.title = 'DBGRESULT|外层 ' + e.message; }
})();
</script>
'@

$out = $html.Replace('/*{{CSS}}*/', $css).Replace('<body>', "<body>`n$stub").Replace('/*{{JS}}*/', $js).Replace('</body>', "$scene`n</body>")
$tmp = "$root\docs\_verify-simpletags.html"
Set-Content "$tmp" -Value $out -Encoding utf8 -NoNewline

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$prof = "$env:TEMP\ft-simpletags-$(Get-Date -Format 'HHmmssfff')"
$ep = Start-Process $edge -PassThru -ArgumentList @('--headless=new', '--disable-gpu', '--remote-debugging-port=9346',
  "--user-data-dir=$prof", "file:///$($tmp -replace '\\','/')")
$hit = ''
for ($i = 0; $i -lt 14; $i++) {
  Start-Sleep -Milliseconds 700
  try {
    $t = (Invoke-RestMethod 'http://127.0.0.1:9346/json/list' -TimeoutSec 3) |
      ForEach-Object { $_.title } | Where-Object { $_ -like 'DBGRESULT*' } | Select-Object -First 1
    if ($t) { $hit = $t; break }
  } catch { }
}
if ($hit) { $hit } else { '没拿到 DBGRESULT（页面可能没执行完）' }
if ($ep -and -not $ep.HasExited) { $ep | Stop-Process -Force -ErrorAction SilentlyContinue }
Remove-Item $tmp -Force -ErrorAction SilentlyContinue
Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue