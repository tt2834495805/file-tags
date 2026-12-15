# 验证：关闭缩托盘 + 托盘恢复/退出 + mini 整窗半透明
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class FTW {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  public struct RECT { public int L, T, R, B; }
  public static IntPtr FindByClass(uint target, string cls) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h,l)=>{
      uint pid; GetWindowThreadProcessId(h,out pid);
      if(pid==target){ var sb=new StringBuilder(256); GetClassNameW(h,sb,256);
        if(sb.ToString()==cls){ found=h; return false; } }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
[void][FTW]::SetProcessDPIAware()

$root = 'D:\000\dev\code\item\zangs\Rust\file-tags'
$exe  = "$root\dist\file-tags.exe"
$store = "$env:APPDATA\file-tags\store.json"
$bak = "$env:TEMP\ft-store-before-tray.json"
if (Test-Path $store) { Copy-Item $store $bak -Force }

Get-Process file-tags -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800

$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
$p = Start-Process $exe -PassThru
Start-Sleep -Seconds 4
$p.Refresh()
$main = [FTW]::FindByClass([uint32]$p.Id, 'Window Class')
$tray = [FTW]::FindByClass([uint32]$p.Id, 'FileTagsTrayWnd')
"[启动] main=$main visible=$([FTW]::IsWindowVisible($main)) tray=$tray"

# 1) WM_CLOSE -> 隐藏不退出
[void][FTW]::PostMessageW($main, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
Start-Sleep -Milliseconds 1200
$p.Refresh()
"[关闭] HasExited=$($p.HasExited) visible=$([FTW]::IsWindowVisible($main))（期望 False/未退出）"

# 2) 托盘左键 -> 恢复
[void][FTW]::PostMessageW($tray, 0x401, [IntPtr]::Zero, [IntPtr]514)
Start-Sleep -Milliseconds 1200
"[托盘单击] visible=$([FTW]::IsWindowVisible($main))（期望 True）"

# 3) mini 透明
$cdp = "$root\docs\cdp-eval.ps1"
& $cdp "window.ipc.postMessage(JSON.stringify({cmd:'simple',on:true})); 'ok'" | Out-Null
Start-Sleep -Milliseconds 1000
& $cdp "window.ipc.postMessage(JSON.stringify({cmd:'simple_mini',on:true})); 'ok'" | Out-Null
Start-Sleep -Milliseconds 1500

$ex = [FTW]::GetWindowLongW($main, -20)
$key=0; $alpha=[byte]0; $flags=0
$okL = [FTW]::GetLayeredWindowAttributes($main,[ref]$key,[ref]$alpha,[ref]$flags)
"[mini] layered=$(($ex -band 0x80000) -ne 0) GetOK=$okL alpha=$alpha（期望 True/185）"

[void][FTW]::SetForegroundWindow($main)
Start-Sleep -Milliseconds 600
$r = New-Object FTW+RECT
[void][FTW]::GetWindowRect($main,[ref]$r)
$w=$r.R-$r.L; $h=$r.B-$r.T
if($w -gt 0 -and $h -gt 0){
  $bmp=New-Object System.Drawing.Bitmap $w,$h
  $g=[System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($r.L,$r.T,0,0,$bmp.Size)
  $shot="$env:TEMP\ft-mini-on.png"
  $bmp.Save($shot,[System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose();$bmp.Dispose()
  "[截图] $shot ${w}x${h}"
}

# 4) 关 mini + 退简洁：应回到不透明（alpha=255 或 layered 被移除都算）
& $cdp "window.ipc.postMessage(JSON.stringify({cmd:'simple_mini',on:false})); 'ok'" | Out-Null
Start-Sleep -Milliseconds 800
& $cdp "window.ipc.postMessage(JSON.stringify({cmd:'simple',on:false})); 'ok'" | Out-Null
Start-Sleep -Milliseconds 1500
$ex2 = [FTW]::GetWindowLongW($main,-20)
$okL2 = [FTW]::GetLayeredWindowAttributes($main,[ref]$key,[ref]$alpha,[ref]$flags)
"[退出mini] layered=$(($ex2 -band 0x80000) -ne 0) GetOK=$okL2 alpha=$alpha（期望 GetOK=False 或 alpha=255）"

# 5) 托盘菜单退出
[void][FTW]::PostMessageW($tray, 0x0111, [IntPtr]1002, [IntPtr]::Zero)
$exited = $p.WaitForExit(5000)
"[托盘退出] HasExited=$exited（期望 True）"
if(-not $exited){ $p.Kill() }

Start-Sleep -Milliseconds 500
if (Test-Path $bak) { Copy-Item $bak $store -Force; "[存档] 已还原 store.json" }
