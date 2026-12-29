/**
 * Runs inside Windows Sandbox, on a Windows that is new and knows nothing of the user. It starts the finished program, looks at what happens,
 * and writes that into the one folder that leads out. It only reports. Zorqel decides outside, and does not trust what comes from here.
 */
export const GUEST = String.raw`param([string]$Root = 'C:\Zorqel')
$ErrorActionPreference = 'Continue'
$job = Get-Content -Raw -Encoding UTF8 "$Root\in\job.json" | ConvertFrom-Json
$out = "$Root\out"; $began = Get-Date
$r = [ordered]@{ step = 'copying'; windows = ''; started = $false; running = $false; exit = $null; windowTitles = @(); installed = @(); problems = @(); pictures = 0; done = $false }
function Save { $t = "$out\result.tmp"; [IO.File]::WriteAllText($t, ($r | ConvertTo-Json -Depth 4 -Compress)); Move-Item -Force $t "$out\result.json" }
function Titles { @(Get-Process | Where-Object { $_.MainWindowTitle -and $_.Id -ne $PID } | ForEach-Object { $_.MainWindowTitle } | Select-Object -Unique -First 12) }
function Programs { @(Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object { $_.DisplayName } | Select-Object -Unique) }
function Picture {
  if (-not $job.pictures -or $r.pictures -ge 6) { return }
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $s = [Windows.Forms.SystemInformation]::VirtualScreen; $b = New-Object Drawing.Bitmap $s.Width, $s.Height; $g = [Drawing.Graphics]::FromImage($b)
    $g.CopyFromScreen($s.X, $s.Y, 0, 0, $b.Size); $n = $r.pictures + 1; $b.Save("$out\picture-$n.png", [Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose(); $r.pictures = $n
  } catch { }
}
function Look {
  $r.windowTitles = Titles
  $now = Programs; $r.installed = @($now | Where-Object { $before -notcontains $_ } | Select-Object -First 20)
  try { $r.problems = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 1, 2; StartTime = $began } -MaxEvents 10 -ErrorAction Stop | Where-Object { $_.ProviderName -match 'Application Error|\.NET Runtime|SideBySide|Application Hang|MsiInstaller' } | ForEach-Object { $m = $_.Message; if ($m.Length -gt 600) { $m = $m.Substring(0, 600) }; $m }) } catch { }
  if ($p) { $p.Refresh(); if ($p.HasExited) { $r.running = $false; $r.exit = $p.ExitCode } else { $r.running = $true } }
}
try { $r.windows = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).Version } catch { $r.windows = [Environment]::OSVersion.Version.ToString() }
Save
$here = Join-Path $job.place 'Clean test'
New-Item -ItemType Directory -Force $here | Out-Null
Copy-Item -Recurse -Force "$Root\build\*" $here
$before = Programs; $file = Join-Path $here $job.file; $p = $null
$r.step = 'starting'; Save
try {
  $folder = Split-Path $file
  if ($file -match '\.msi$') { $p = Start-Process "$env:SystemRoot\System32\msiexec.exe" -ArgumentList '/i', ('"' + $file + '"') -PassThru -ErrorAction Stop }
  elseif ($file -match '\.html?$') { Start-Process $file -ErrorAction Stop }
  else { $p = Start-Process $file -WorkingDirectory $folder -PassThru -ErrorAction Stop; $null = $p.Handle }
  $r.started = $true
} catch { $r.problems = @("It did not start: " + $_.Exception.Message); $r.step = 'finished'; $r.done = $true; Picture; Save }
$tick = 0
while (-not (Test-Path "$Root\in\close")) {
  if ($r.started) {
    $r.step = 'watching'; Look
    if (@(3, 10, [int]$job.seconds) -contains $tick) { Picture }
    if (-not $job.stay -and -not $r.done -and ($tick -ge $job.seconds -or ($p -and $p.HasExited -and $tick -ge 4))) { Start-Sleep -Milliseconds 500; Look; if ($tick -lt $job.seconds) { Picture }; $r.step = 'finished'; $r.done = $true }
    Save
  }
  Start-Sleep 1; $tick++
}
Look; Picture; $r.done = $true; Save
if ($job.shutdown) { Stop-Computer -Force }
`
