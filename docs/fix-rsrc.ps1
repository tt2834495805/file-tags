# 链接后回填：把 .rsrc 段里 IMAGE_RESOURCE_DATA_ENTRY.OffsetToData 从段内偏移改成真正的 RVA
# （不这么做的话 exe 里的图标资源在 Windows 看来是坏的，资源管理器只显示默认图标）
param([Parameter(Mandatory = $true)][string]$exe)

$b = [System.IO.File]::ReadAllBytes($exe)
$pe = [int][BitConverter]::ToInt32($b, 0x3C)
if ([System.Text.Encoding]::ASCII.GetString($b, $pe, 4) -ne "PE`0`0") { throw "不是 PE 文件" }

$nSec = [int][BitConverter]::ToUInt16($b, $pe + 6)
$optSize = [int][BitConverter]::ToUInt16($b, $pe + 20)
$magic = [int][BitConverter]::ToUInt16($b, $pe + 24)
$ddBase = $pe + 24 + $(if ($magic -eq 0x20B) { 112 } else { 96 })

$resRva = [int64][BitConverter]::ToUInt32($b, $ddBase + 16)   # DataDirectory[2] = Resource
if ($resRva -eq 0) { Write-Output "no-rsrc"; exit 0 }

$secBase = $pe + 24 + $optSize
$segRva = [int64]0
$segPtr = [int64]0
for ($i = 0; $i -lt $nSec; $i++) {
  $o = $secBase + $i * 40
  if ([System.Text.Encoding]::ASCII.GetString($b, $o, 8).TrimEnd([char]0) -eq '.rsrc') {
    $segRva = [int64][BitConverter]::ToUInt32($b, $o + 12)
    $segPtr = [int64][BitConverter]::ToUInt32($b, $o + 20)
    break
  }
}
if ($segRva -eq 0) { throw "找不到 .rsrc 段" }

$fixed = 0

# 注意：资源目录树里的 offset（含 0x80000000 高位）是**相对 .rsrc 段起点**的偏移，
# 不是 RVA，所以用 $segPtr 作为基址；只有 DATA_ENTRY.OffsetToData 是 RVA。

# 第一层：类型
$nType = [int][BitConverter]::ToUInt16($b, $segPtr + 12) + [int][BitConverter]::ToUInt16($b, $segPtr + 14)
for ($ti = 0; $ti -lt $nType; $ti++) {
  $te = [int64][BitConverter]::ToUInt32($b, $segPtr + 16 + $ti * 8 + 4)
  if (-not ($te -band 0x80000000)) { continue }
  $tDir = [int]($segPtr + ($te -band 0x7FFFFFFF))

  # 第二层：名称
  $nName = [int][BitConverter]::ToUInt16($b, $tDir + 12) + [int][BitConverter]::ToUInt16($b, $tDir + 14)
  for ($ni = 0; $ni -lt $nName; $ni++) {
    $ne = [int64][BitConverter]::ToUInt32($b, $tDir + 16 + $ni * 8 + 4)
    if (-not ($ne -band 0x80000000)) { continue }
    $nDir = [int]($segPtr + ($ne -band 0x7FFFFFFF))

    # 第三层：语言 → DATA_ENTRY
    $nLang = [int][BitConverter]::ToUInt16($b, $nDir + 12) + [int][BitConverter]::ToUInt16($b, $nDir + 14)
    for ($li = 0; $li -lt $nLang; $li++) {
      $le = [int64][BitConverter]::ToUInt32($b, $nDir + 16 + $li * 8 + 4)
      if ($le -band 0x80000000) { continue }
      $de = [int]($segPtr + $le)
      $cur = [int64][BitConverter]::ToUInt32($b, $de)
      if ($cur -lt $segRva) {
        [Array]::Copy([BitConverter]::GetBytes([uint32]($cur + $segRva)), 0, $b, $de, 4)
        $fixed++
      }
    }
  }
}

if ($fixed -gt 0) { [System.IO.File]::WriteAllBytes($exe, $b) }
Write-Output "rsrc-fixed=$fixed rva=0x$('{0:X}' -f $segRva) types=$nType"