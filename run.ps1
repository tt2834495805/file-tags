# 启动 release 版
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Definition
$out  = 'D:\000\dev\envi\rust\target\file-tags\release'

if (-not (Test-Path "$out\file-tags.exe")) {
    & "$root\build.ps1"
}

Start-Process -FilePath "$out\file-tags.exe" -WorkingDirectory $out