# 把旧版 FileTags（Electron）的标签存档导出成 JSON
#
# 旧版有两个存数据的地方：
#   1) 应用目录里的 saveDatas.json（退出时才写，安装版常因没权限写失败）
#   2) 运行时真正在用的 localStorage（%APPDATA%\file-tags\Local Storage\leveldb）
# 这个脚本两处都会找，谁有数据用谁，最后输出：
#   legacy-export.json —— 旧格式（hisAddTags / hisAddTags2 / archivePath），留档用
#   store.json         —— 新版 Rust 版格式，可直接给程序用
#
# 用法：
#   .\export-legacy.ps1                          # 自动找，输出到 .\export\
#   .\export-legacy.ps1 -SaveDatas D:\x\saveDatas.json -OutDir D:\y
#   .\export-legacy.ps1 -WriteStore              # 顺手写进 %APPDATA%\file-tags\store.json
#
# 说明：脚本只回报条数，不会把标签内容打到控制台。

[CmdletBinding()]
param(
    [string]$SaveDatas,
    [string]$OutDir,
    [string]$ElectronAppData = "$env:APPDATA\file-tags",
    [switch]$WriteStore
)

$ErrorActionPreference = 'Stop'

function New-Result {
    [pscustomobject]@{
        hisAddTags  = [ordered]@{}
        hisAddTags2 = [ordered]@{}
        archivePath = @()
        des         = ''
        source      = ''
    }
}

# 把 {"a":1,"b":2} 合并进目标字典，取较大的计数
function Merge-Counts([System.Collections.IDictionary]$target, $obj) {
    if ($null -eq $obj) { return 0 }
    $n = 0
    foreach ($p in $obj.PSObject.Properties) {
        $v = 0
        if ([int]::TryParse([string]$p.Value, [ref]$v)) {
            if ($target.Contains($p.Name)) {
                if ($v -gt $target[$p.Name]) { $target[$p.Name] = $v }
            }
            else { $target[$p.Name] = $v }
            $n++
        }
    }
    $n
}

# 从一段文本里，按 "hisAddTags" 之后第一个 { 开始做括号配平，抠出 JSON 对象
function Extract-JsonObject([string]$text, [string]$key) {
    $results = @()
    $idx = 0
    while ($true) {
        $idx = $text.IndexOf($key, $idx, [StringComparison]::Ordinal)
        if ($idx -lt 0) { break }
        $start = $text.IndexOf('{', $idx)
        if ($start -lt 0) { break }
        $depth = 0
        $end = -1
        for ($i = $start; $i -lt $text.Length; $i++) {
            $c = $text[$i]
            if ($c -eq '{') { $depth++ }
            elseif ($c -eq '}') {
                $depth--
                if ($depth -eq 0) { $end = $i; break }
            }
        }
        if ($end -gt $start) { $results += $text.Substring($start, $end - $start + 1) }
        $idx = $start + 1
    }
    $results
}

# 从 saveDatas.json 一类文件取数据
function Read-LegacyFile([string]$path, $result) {
    $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8
    $json = $raw | ConvertFrom-Json
    $a = Merge-Counts $result.hisAddTags  $json.hisAddTags
    $b = Merge-Counts $result.hisAddTags2 $json.hisAddTags2
    if ($json.archivePath) { $result.archivePath = @($json.archivePath) }
    if ($json.des) { $result.des = [string]$json.des }
    "  $path  第一组 $a 个 / 第二组 $b 个 / 收藏路径 $($result.archivePath.Count) 条"
}

# 扫 Electron 的 localStorage（leveldb），值里存的就是 JSON 字符串
function Read-LegacyLevelDb([string]$appData, $result) {
    $dir = Join-Path $appData 'Local Storage\leveldb'
    if (-not (Test-Path $dir)) { return $false }
    $files = Get-ChildItem $dir -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -in '.ldb', '.log' }
    if (-not $files) { return $false }

    $found = $false
    foreach ($f in $files) {
        # leveldb 的 .log 常被占用，用共享模式读
        try {
            $fs = [IO.File]::Open($f.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        }
        catch { continue }
        try {
            $ms = New-Object IO.MemoryStream
            $fs.CopyTo($ms)
            $bytes = $ms.ToArray()
            $ms.Dispose()
        }
        finally { $fs.Dispose() }
        $texts = @(
            [Text.Encoding]::Unicode.GetString($bytes),
            [Text.Encoding]::UTF8.GetString($bytes)
        )
        foreach ($t in $texts) {
            foreach ($key in @('hisAddTags2', 'hisAddTags', 'archivePath')) {
                foreach ($blob in (Extract-JsonObject $t $key)) {
                    try { $obj = $blob | ConvertFrom-Json } catch { continue }
                    switch ($key) {
                        'hisAddTags2' { if (Merge-Counts $result.hisAddTags2 $obj -gt 0) { $found = $true } }
                        'hisAddTags'  { if (Merge-Counts $result.hisAddTags  $obj -gt 0) { $found = $true } }
                        'archivePath' { if ($obj -is [array] -and $obj.Count -gt 0) { $result.archivePath = @($obj); $found = $true } }
                    }
                }
            }
        }
    }
    if ($found) {
        "  $dir  （localStorage）第一组 $($result.hisAddTags.Count) 个 / 第二组 $($result.hisAddTags2.Count) 个"
    }
    $found
}

Write-Host ''
Write-Host '== 收集旧版数据 ==' -ForegroundColor Cyan

$result = New-Result
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition

# 1) 显式指定的文件
if ($SaveDatas) {
    if (-not (Test-Path $SaveDatas)) { throw "找不到文件：$SaveDatas" }
    Read-LegacyFile (Resolve-Path $SaveDatas).Path $result
    $result.source = $SaveDatas
}

# 2) 常见位置逐个试
if (-not $result.source) {
    $candidates = @(
        (Join-Path $scriptDir 'saveDatas.json'),
        (Join-Path $scriptDir 'resources\app\saveDatas.json'),
        'D:\000\dev\code\item\zangs\Electron\file-tags\saveDatas.json',
        (Join-Path $scriptDir '..\Electron\file-tags\saveDatas.json'),
        (Join-Path (Get-Location) 'saveDatas.json')
    )
    foreach ($c in $candidates) {
        $full = [IO.Path]::GetFullPath($c)
        if (Test-Path -LiteralPath $full) {
            Read-LegacyFile $full $result
            $result.source = $full
            break
        }
    }
}

# 3) localStorage 兜底（旧版真正在写的地方）
$dbHit = Read-LegacyLevelDb $ElectronAppData $result
if ($dbHit -and -not $result.source) { $result.source = "$ElectronAppData\Local Storage\leveldb" }

if ($result.hisAddTags.Count -eq 0 -and $result.hisAddTags2.Count -eq 0 -and $result.archivePath.Count -eq 0) {
    Write-Host '没找到任何旧数据。可以显式指定：.\export-legacy.ps1 -SaveDatas <saveDatas.json 路径>' -ForegroundColor Yellow
    return
}

# 输出目录
if (-not $OutDir) { $OutDir = Join-Path $scriptDir 'export' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# 旧格式留档
$legacyPath = Join-Path $OutDir 'legacy-export.json'
$legacy = [ordered]@{
    hisAddTags  = $result.hisAddTags
    hisAddTags2 = $result.hisAddTags2
    archivePath = $result.archivePath
    des         = $result.des
}
$legacy | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $legacyPath -Encoding utf8

# 新版格式
$store = [ordered]@{
    history_a     = $result.hisAddTags
    history_b     = $result.hisAddTags2
    archive_paths = @($result.archivePath)
    tag_on_head   = $true
    tag_cache     = $true
    open_preview  = $true
    with_path     = $true
    one_layer     = $false
    simple_mode   = $false
}
$storeJson = $store | ConvertTo-Json -Depth 8
$storePath = Join-Path $OutDir 'store.json'
$storeJson | Set-Content -LiteralPath $storePath -Encoding utf8

Write-Host ''
Write-Host '== 已导出 ==' -ForegroundColor Green
Write-Host "  旧格式：$legacyPath"
Write-Host "  新格式：$storePath"

if ($WriteStore) {
    $dest = Join-Path $env:APPDATA 'file-tags\store.json'
    $destDir = Split-Path -Parent $dest
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    if (Test-Path -LiteralPath $dest) {
        Copy-Item -LiteralPath $dest -Destination "$dest.bak" -Force
        Write-Host "  已备份原存档：$dest.bak"
    }
    $storeJson | Set-Content -LiteralPath $dest -Encoding utf8
    Write-Host "  已写入运行存档：$dest" -ForegroundColor Green
    Write-Host '  注意：先关掉 FileTags 再写，否则程序退出时会把内存里的旧数据覆盖回去。'
}
Write-Host ''