# Runs inside Windows Sandbox (a clean, throwaway Windows) at logon.
# Installs the built installer like a friend would, lets the app download its
# model, activates it, and records what happened in C:\cbb\results (mapped to
# dist\sandbox-results on the host). Started by scripts/run-sandbox.js.

$ErrorActionPreference = 'Continue'
$results = 'C:\cbb\results'
$summary = Join-Path $results 'summary.txt'
function Note($msg) {
  $line = "[{0:HH:mm:ss}] {1}" -f (Get-Date), $msg
  Add-Content -Path $summary -Value $line
}
Set-Content -Path $summary -Value "Captain Bing Bong sandbox test`r`n"

# 1. Copy the installer in, as if downloaded, and have Defender scan it.
New-Item -ItemType Directory -Force C:\cbb\work | Out-Null
$installer = Get-ChildItem C:\cbb\dist\Captain-Bing-Bong-Setup-*.exe | Select-Object -First 1
Copy-Item $installer.FullName C:\cbb\work\
$setup = Join-Path C:\cbb\work $installer.Name
Note "Installer: $($installer.Name) ($([math]::Round($installer.Length / 1MB)) MB)"
try {
  $mp = Get-MpComputerStatus -ErrorAction Stop
  Note "Defender: antivirus enabled=$($mp.AntivirusEnabled), real-time=$($mp.RealTimeProtectionEnabled), signatures $($mp.AntivirusSignatureVersion)"
  Start-MpScan -ScanType CustomScan -ScanPath $setup -ErrorAction Stop
  Note 'Defender scan of installer finished.'
} catch { Note "Defender not available here: $_" }

# 2. Install silently (per-user, no admin).
$t = Get-Date
Start-Process $setup -ArgumentList '/S' -Wait
$exe = Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter 'Captain Bing Bong.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $exe) { Note 'FAIL: installed exe not found under %LOCALAPPDATA%\Programs'; Note 'DONE'; exit }
Note "Installed in $([int]((Get-Date) - $t).TotalSeconds)s to $($exe.DirectoryName)"

# 3. Launch it. First run should open the popover and start the model download.
Start-Process $exe.FullName
Start-Sleep 15
$proc = Get-Process 'Captain Bing Bong' -ErrorAction SilentlyContinue
Note "Running after 15s: $([bool]$proc) ($(@($proc).Count) processes)"
$userData = Join-Path $env:APPDATA 'Captain Bing Bong'
$model = Join-Path $userData 'models\nemotron-3.5-560ms-int8\encoder.int8.onnx'

# 4. Wait for the download (up to 30 min), noting progress every minute.
$t = Get-Date
while (-not (Test-Path $model) -and ((Get-Date) - $t).TotalMinutes -lt 30) {
  Start-Sleep 60
  $part = Get-Item "$model.part" -ErrorAction SilentlyContinue
  if ($part) { Note ("Downloading: {0} MB" -f [math]::Round($part.Length / 1MB)) }
  if (-not (Get-Process 'Captain Bing Bong' -ErrorAction SilentlyContinue)) { Note 'FAIL: app exited during download'; break }
}
if (Test-Path $model) { Note "Model downloaded in $([int]((Get-Date) - $t).TotalMinutes) min" } else { Note 'FAIL: model not downloaded' }

# 5. Activate with the default hotkey (Ctrl+Shift+Space) and give the speech model time to load.
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Keys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Chord() {
    keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(0x10, 0, 0, UIntPtr.Zero); keybd_event(0x20, 0, 0, UIntPtr.Zero);
    keybd_event(0x20, 0, 2, UIntPtr.Zero); keybd_event(0x10, 0, 2, UIntPtr.Zero); keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
'@
[Keys]::Chord()
Note 'Pressed Ctrl+Shift+Space'
Start-Sleep 90
$log = Join-Path $userData 'logs\main.log'
if (Test-Path $log) {
  $loaded = Select-String -Path $log -Pattern 'recognizer loaded|engine stopped|mic: capturing|mic: failed|speech: sync failed|state change' | ForEach-Object { $_.Line }
  Note "Log highlights:`r`n  $($loaded -join "`r`n  ")"
} else { Note 'No app log found' }
Note "Running after activation: $([bool](Get-Process 'Captain Bing Bong' -ErrorAction SilentlyContinue))"

# 6. Defender verdict on the installed app, then collect everything.
try {
  Start-MpScan -ScanType CustomScan -ScanPath $exe.DirectoryName -ErrorAction Stop
  $threats = Get-MpThreatDetection -ErrorAction Stop
  if ($threats) { Note "DEFENDER DETECTIONS:`r`n$($threats | Format-List | Out-String)" } else { Note 'Defender: no detections' }
} catch { Note "Defender scan skipped: $_" }
if (Test-Path $log) { Copy-Item $log (Join-Path $results 'main.log') }
Note 'DONE'
