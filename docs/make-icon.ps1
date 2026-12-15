# 由 docs\icon.svg 生成 docs\icon.png（1024）→ 多尺寸 .ico + 内嵌用的 RGBA
$root = 'D:\000\dev\code\item\zangs\Rust\file-tags'
Add-Type -AssemblyName System.Drawing

$src = [System.Drawing.Image]::FromFile("$root\docs\icon.png")

function Resize-Png([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($src, 0, 0, $size, $size)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $arr = $ms.ToArray()
  $ms.Dispose()
  Write-Output -NoEnumerate $arr
}

# ---- 多尺寸 ICO（PNG 帧，Vista+） ----
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = New-Object 'System.Collections.Generic.List[byte[]]'
foreach ($s in $sizes) { $frames.Add([byte[]](Resize-Png $s)) }

$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $out
$bw.Write([uint16]0)              # reserved
$bw.Write([uint16]1)              # type = icon
$bw.Write([uint16]$sizes.Count)

$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]
  $bw.Write([byte]($(if ($s -ge 256) { 0 } else { $s })))   # width
  $bw.Write([byte]($(if ($s -ge 256) { 0 } else { $s })))   # height
  $bw.Write([byte]0)              # colors
  $bw.Write([byte]0)              # reserved
  $bw.Write([uint16]1)            # planes
  $bw.Write([uint16]32)           # bpp
  $bw.Write([uint32]$frames[$i].Length)
  $bw.Write([uint32]$offset)
  $offset += $frames[$i].Length
}
foreach ($f in $frames) { $bw.Write($f) }
$bw.Flush()
[System.IO.File]::WriteAllBytes("$root\docs\file-tags.ico", $out.ToArray())
$bw.Dispose()

# ---- 内嵌用 RGBA（256×256，R,G,B,A 顺序，alpha 预乘不处理） ----
$bmp = New-Object System.Drawing.Bitmap 256, 256
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)
$g.DrawImage($src, 0, 0, 256, 256)
$g.Dispose()
$rgba = New-Object byte[] (256 * 256 * 4)
$i = 0
for ($y = 0; $y -lt 256; $y++) {
  for ($x = 0; $x -lt 256; $x++) {
    $c = $bmp.GetPixel($x, $y)
    $rgba[$i] = $c.R; $rgba[$i + 1] = $c.G; $rgba[$i + 2] = $c.B; $rgba[$i + 3] = $c.A
    $i += 4
  }
}
$bmp.Dispose()
[System.IO.File]::WriteAllBytes("$root\src\icon.rgba", $rgba)
$src.Dispose()

"ico = " + (Get-Item "$root\docs\file-tags.ico").Length + " B"
"rgba = " + (Get-Item "$root\src\icon.rgba").Length + " B"