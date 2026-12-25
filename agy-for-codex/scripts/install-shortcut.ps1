$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $scriptDir 'launch-codex.vbs'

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
$legacyNames = @('Codex (Gemini).lnk')
$dirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('Programs')
)

foreach ($dir in $dirs) {
  foreach ($oldName in $legacyNames) {
    $oldPath = Join-Path $dir $oldName
    if (Test-Path $oldPath) { Remove-Item -LiteralPath $oldPath -Force -ErrorAction SilentlyContinue }
  }
  $lnkPath = Join-Path $dir 'ChatGPT (cdp).lnk'
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
  $sc.Arguments = "`"$vbsPath`""
  $sc.WorkingDirectory = $scriptDir
  $sc.Description = 'Launch ChatGPT / Codex Desktop with CDP port 9229 and Gemini subagent bridge'
  if ($iconLocation) {
    $sc.IconLocation = $iconLocation
  }
  $sc.Save()
  Write-Output "Created shortcut: $lnkPath"
}
