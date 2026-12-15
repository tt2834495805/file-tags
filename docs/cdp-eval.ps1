param(
  [Parameter(Mandatory = $true)][string]$Expr,
  [int]$Port = 9222
)
# 通过 CDP 在运行中的 WebView2 页面里执行 JS 并回传结果
$list = Invoke-RestMethod "http://127.0.0.1:$Port/json/list" -TimeoutSec 5
$page = $list | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
if (-not $page) { 'no page'; exit 1 }

$sock = New-Object System.Net.WebSockets.ClientWebSocket
$ct = [System.Threading.CancellationToken]::None
$sock.ConnectAsync([Uri]$page.webSocketDebuggerUrl, $ct).Wait(5000) | Out-Null

$payload = @{ id = 1; method = 'Runtime.evaluate'; params = @{ expression = $Expr; returnByValue = $true; awaitPromise = $true } } |
  ConvertTo-Json -Depth 6 -Compress
$bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
$seg = New-Object System.ArraySegment[byte] -ArgumentList @(,$bytes)
$sock.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $ct).Wait(5000) | Out-Null

$buf = New-Object byte[] 65536
$sb = New-Object System.Text.StringBuilder
while ($true) {
  $rv = $sock.ReceiveAsync((New-Object System.ArraySegment[byte] -ArgumentList @(,$buf)), $ct)
  $rv.Wait(5000) | Out-Null
  [void]$sb.Append([System.Text.Encoding]::UTF8.GetString($buf, 0, $rv.Result.Count))
  if ($rv.Result.EndOfMessage) { break }
}
$sock.Dispose()
$resp = $sb.ToString() | ConvertFrom-Json
if ($resp.result.result.value -ne $null) { $resp.result.result.value }
elseif ($resp.result.exceptionDetails) { 'EXCEPTION: ' + $resp.result.exceptionDetails.text }
else { $sb.ToString() }