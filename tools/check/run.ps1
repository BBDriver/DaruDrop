# 確認用スクリプトを、開発中のアプリを起動して流し、終わったらアプリを閉じる。
# 使い方：
#   powershell -File tools\check\run.ps1 <スクリプト名> [-Data 名前] [-Real] [-Port 9338] [スクリプトの引数…]
#   例：powershell -File tools\check\run.ps1 play-stress -Real 12
# -Data：アプリのデータフォルダ（fixtures\.tmp\<名前>。既定は check）。実データのフォルダは使わない
# -Real：%APPDATA%\darudrop の settings.json・tracks.json・playlists.json を、-Data のフォルダに写してから起動する
#        （実データは読むだけ。写した先は fixtures\.tmp なので Git に入らない）
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Script,
  [string]$Data = 'check',
  [switch]$Real,
  [int]$Port = 9338,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$tmp = Join-Path $repo 'fixtures\.tmp'
$ud = Join-Path $tmp $Data
New-Item -ItemType Directory -Force $ud | Out-Null
if ($Real) {
  $src = Join-Path $env:APPDATA 'darudrop'
  foreach ($f in 'settings.json', 'tracks.json', 'playlists.json') {
    $p = Join-Path $src $f
    if (Test-Path $p) { Copy-Item $p (Join-Path $ud $f) -Force }
  }
}
$file = Join-Path $PSScriptRoot (($Script -replace '\.mjs$', '') + '.mjs')
if (-not (Test-Path $file)) { throw "スクリプトがありません：$file" }
$log = Join-Path $tmp 'check-dev.log'
$env:DARUDROP_USER_DATA = $ud
Push-Location $repo
$app = Start-Process -FilePath 'cmd.exe' -ArgumentList "/c npx electron-vite dev -- --remote-debugging-port=$Port > `"$log`" 2>&1" -PassThru -WindowStyle Hidden
try {
  $args2 = @($file, $Port) + $Rest
  & node @args2
} finally {
  taskkill /PID $app.Id /T /F | Out-Null
  Pop-Location
}
