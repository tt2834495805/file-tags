# 一键构建：编 release 版并把运行期依赖（WebView2Loader.dll / es.exe）放到输出目录
$ErrorActionPreference = 'Stop'

$root   = Split-Path -Parent $MyInvocation.MyCommand.Definition
$envi   = 'D:\000\dev\envi'
$rust   = "$envi\rust"
$mingw  = "$envi\mingw"

$env:RUSTUP_HOME = "$rust\rustup"
$env:CARGO_HOME  = "$rust\cargo"
$env:PATH = "$mingw\binutils\mingw64\bin;$mingw\deps\mingw64\bin;$rust\cargo\bin;" + $env:PATH

Push-Location $root
try {
    & "$rust\cargo\bin\cargo.exe" build --release
    if ($LASTEXITCODE -ne 0) { throw "cargo build 失败（exit $LASTEXITCODE）" }

    $out = "$envi\rust\target\file-tags\release"

    # exe 图标资源：链接后把 .rsrc 段里的数据项偏移回填成 RVA
    & "$root\docs\fix-rsrc.ps1" -exe "$out\file-tags.exe"

    Copy-Item "$root\WebView2Loader.dll" "$out\WebView2Loader.dll" -Force
    if (Test-Path "$root\es.exe") { Copy-Item "$root\es.exe" "$out\es.exe" -Force }
    Write-Host "构建完成：$out\file-tags.exe"
}
finally {
    Pop-Location
}