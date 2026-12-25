$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $scriptDir 'launch-codex.vbs'

$pkg = Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1
$iconPath = if ($pkg) { Join-Path $pkg.InstallLocation 'app\ChatGPT.exe' } else { '' }

$wsh = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Codex (Gemini).lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Codex (Gemini).lnk')
)

foreach ($lnkPath in $targets) {
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = "$env:SystemRoot\System32\wscript.exe"
  $sc.Arguments = "`"$vbsPath`""
  $sc.WorkingDirectory = $scriptDir
  $sc.Description = 'Launch Codex Desktop with CDP port 9229 and Gemini subagent bridge'
  if ($iconPath -and (Test-Path $iconPath)) {
    $sc.IconLocation = "$iconPath,0"
  }
  $sc.Save()
  Write-Output "Created shortcut: $lnkPath"
}
