# 本物のホイール入力を送りながら、画面の一部を高速で撮り、各フレームで暗い行（黒い線）が何行目にあるかを数える。
# wheel-jitter.mjs から呼ぶ。引数：ホイールを回す位置 x y、撮る範囲 left top w h、調べる列 col、回す秒数 sec
param([int]$x, [int]$y, [int]$left, [int]$top, [int]$w, [int]$h, [int]$col, [double]$sec = 1)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class DaruWheel {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  public static void Wheel(int d) { mouse_event(0x0800, 0, 0, d, UIntPtr.Zero); }
}
"@
[DaruWheel]::SetCursorPos($x, $y) | Out-Null
Start-Sleep -Milliseconds 300
$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$sw = [Diagnostics.Stopwatch]::StartNew()
$res = New-Object System.Collections.Generic.List[string]
$notch = 0
$end = $sec * 1000 + 1500
while ($sw.ElapsedMilliseconds -lt $end) {
  if ($sw.ElapsedMilliseconds -lt $sec * 1000 -and $sw.ElapsedMilliseconds -ge $notch * 60) { [DaruWheel]::Wheel(-120); $notch++ }
  $g.CopyFromScreen($left, $top, 0, 0, $bmp.Size)
  $rows = @()
  for ($r = 0; $r -lt $h; $r++) { $c = $bmp.GetPixel($col, $r); if (($c.R + $c.G + $c.B) -lt 150) { $rows += $r } }
  $res.Add("$($sw.ElapsedMilliseconds):$($rows -join '.')")
}
$all = $res | ForEach-Object { $_.Split(':')[1] }
$distinct = $all | Sort-Object -Unique
"frames=$($res.Count) patterns=$($distinct.Count)"
$distinct | ForEach-Object { $p = $_; $n = ($all | Where-Object { $_ -eq $p }).Count; "  rows[$p] x$n" }
