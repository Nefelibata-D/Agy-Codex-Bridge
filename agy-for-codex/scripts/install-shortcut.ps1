param([Parameter(Mandatory=$true)][string]$LauncherDir, [switch]$KeepLegacy)
$ErrorActionPreference = 'Stop'
$vbsPath = Join-Path $LauncherDir 'launch-codex.vbs'
if (-not (Test-Path -LiteralPath $vbsPath -PathType Leaf)) { throw 'Missing stable launcher' }

$pkg = Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1
$iconLocation = ''
if ($pkg) {
  $icoCandidates = @(
    (Join-Path $pkg.InstallLocation 'app\resources\chatgpt-app-dark.ico'),
    (Join-Path $pkg.InstallLocation 'app\resources\icon-chatgpt.ico')
  )
  $foundIco = $icoCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($foundIco) {
    $stateDir = Join-Path $env:LOCALAPPDATA 'agy-for-codex'
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    $cachedIco = Join-Path $stateDir 'chatgpt-app.ico'
    Copy-Item -LiteralPath $foundIco -Destination $cachedIco -Force
    $iconLocation = "$cachedIco,0"
  } else {
    $exeFallback = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
    if (Test-Path $exeFallback) { $iconLocation = "$exeFallback,0" }
  }
}

$wsh = New-Object -ComObject WScript.Shell
$dirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('Programs')
)

foreach ($dir in $dirs) {
  if (-not $KeepLegacy) {
    $oldPath = Join-Path $dir 'Codex (Gemini).lnk'
    if (Test-Path $oldPath) { Remove-Item -LiteralPath $oldPath -Force -ErrorAction SilentlyContinue }
  }
  $lnkPath = Join-Path $dir 'ChatGPT (cdp).lnk'
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
  $sc.Arguments = "`"$vbsPath`""
  $sc.WorkingDirectory = $LauncherDir
  $sc.Description = 'Launch ChatGPT / Codex Desktop with CDP port 9229 and Gemini subagent bridge'
  if ($iconLocation) {
    $sc.IconLocation = $iconLocation
  }
  $sc.Save()
  Write-Output "Created shortcut: $lnkPath"
}
