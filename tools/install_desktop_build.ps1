<#
.SYNOPSIS
  Puts a locally built OpenCode Desktop with the Voice composer buttons in place of the installed one, or puts the
  stock app back. Windows only.

.DESCRIPTION
  The build is OpenCode's own source at the installed version plus native/desktop-{composer,return,reply}.patch; see
  docs/NATIVE-INSTALL.md for how it is made. Only opencode-desktop.exe and opencode-desktop.dll are replaced. Chats run
  in OpenCode's separate service, so they keep running while Desktop restarts.

  -Status   says which build is installed (stock, voice or unknown) and changes nothing.
  -Install  checks the versions match, backs up the stock files, closes Desktop normally, swaps the two files, starts
            Desktop and checks it stays up. Any failure puts the previous files back and starts them.
  -Restore  puts the backed-up stock files back the same way.

  Nobody needs -Install any more: Voice draws its buttons in the stock app (2.6.6 and newer). A local build is not
  signed by OpenCode's makers, so OpenCode turns its own updates off ("Updates unavailable"). -Install therefore
  refuses unless -WithoutUpdates says that is wanted. Use -Restore to get updates back.

.EXAMPLE
  powershell -NoProfile -File tools/install_desktop_build.ps1 -Restore
#>
param(
  [switch]$Status,
  [switch]$Install,
  [switch]$Restore,
  [switch]$WithoutUpdates,
  [string]$Stage = "",
  [string]$App = "",
  [string]$Backup = "",
  [int]$CloseSeconds = 30,
  [int]$SettleSeconds = 20,
  # Tests only: a stand-in for closing, starting and watching the real app.
  [switch]$NoProcess
)
$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") { Write-Output "This installer supports Windows only."; exit 2 }
if (-not $App) { $App = Join-Path $env:LOCALAPPDATA "Programs\ai.opencode.desktop" }
if (-not $Backup) { $Backup = Join-Path $env:LOCALAPPDATA "tui-voice\desktop-stock" }
$Names = "opencode-desktop.exe", "opencode-desktop.dll"
$Exe = Join-Path $App $Names[0]

function Say($text) { Write-Output ("{0:HH:mm:ss} {1}" -f (Get-Date), $text) }
function Digest($folder) { ($Names | ForEach-Object { (Get-FileHash -LiteralPath (Join-Path $folder $_) -Algorithm SHA256).Hash }) -join ":" }
function VersionOf($folder) {
  if ($NoProcess) { return (Get-Content -LiteralPath (Join-Path $folder "version.txt") -Raw).Trim() }
  $out = & (Join-Path $folder $Names[0]) --version 2>$null | Out-String
  if ($out -match '(\d+\.\d+\.\d+\S*)') { return $Matches[1] }
  throw "Could not read the version of $folder"
}
function Signed($folder) {
  if ($NoProcess) { return (Get-Content -LiteralPath (Join-Path $folder $Names[1]) -Raw) -match 'signed' }
  foreach ($n in $Names) { if ((Get-AuthenticodeSignature -LiteralPath (Join-Path $folder $n)).Status -ne "Valid") { return $false } }
  return $true
}
function Marker { Join-Path $Backup "voice-build.json" }
function Kind {
  if (Signed $App) { return "stock" }
  if ((Test-Path -LiteralPath (Marker)) -and (Get-Content -LiteralPath (Marker) -Raw | ConvertFrom-Json).digest -eq (Digest $App)) { return "voice" }
  return "unknown"
}
function Running { if ($NoProcess) { return @() }; @(Get-Process -Name "opencode-desktop" -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Exe }) }
# Windows of the app a person can see. The app keeps a helper window ("Rune Event Target") of its own.
function Open-Windows($process) { $process.Refresh(); $process.MainWindowHandle -ne 0 -and $process.MainWindowTitle -and $process.MainWindowTitle -ne "Rune Event Target" }
function Close-App {
  if (-not (Running).Count) { return $false }
  Say "closing OpenCode"
  $until = (Get-Date).AddSeconds($CloseSeconds)
  while ((Get-Date) -lt $until) {
    $open = @(Running | Where-Object { Open-Windows $_ })
    if (-not $open.Count) { break }
    $open | ForEach-Object { [void]$_.CloseMainWindow() }
    Start-Sleep -Milliseconds 700
  }
  # A window that will not close may be holding unsaved work: never force it.
  if (@(Running | Where-Object { Open-Windows $_ }).Count) { throw "an OpenCode window did not close within $CloseSeconds seconds" }
  # With every window closed the app saved its state and stays in the tray. Give it time to write, then end it.
  Start-Sleep -Seconds 3
  Running | Stop-Process -Force
  $until = (Get-Date).AddSeconds(10)
  while ((Running).Count -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 200 }
  if ((Running).Count) { throw "OpenCode did not end" }
  return $true
}
function Start-App {
  if ($NoProcess) { if (Test-Path -LiteralPath (Join-Path $App "fail-start")) { throw "the app did not start" }; return }
  Start-Process -FilePath $Exe -WorkingDirectory $env:USERPROFILE
  $until = (Get-Date).AddSeconds($SettleSeconds)
  do { Start-Sleep -Milliseconds 500; if (-not (Running).Count) { $missing++ } else { $missing = 0 } } while ((Get-Date) -lt $until -and $missing -lt 10)
  if (-not (Running).Count) { throw "the app did not stay open" }
}
function Swap($from) {
  $old = Join-Path $App "voice-previous"
  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
  # Copy the new files in full first, so a full disk or a bad copy is found while the app is still open and untouched.
  $new = Join-Path $App "voice-next"
  if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Recurse -Force }
  New-Item -ItemType Directory -Path $new, $old | Out-Null
  $Names | ForEach-Object { Copy-Item -LiteralPath (Join-Path $from $_) -Destination $new }
  if ((Digest $new) -ne (Digest $from)) { throw "The copied files do not match. Nothing was changed." }
  $wasOpen = [bool](Running).Count
  try {
    [void](Close-App)
    $Names | ForEach-Object { Move-Item -LiteralPath (Join-Path $App $_) -Destination $old }
    $Names | ForEach-Object { Move-Item -LiteralPath (Join-Path $new $_) -Destination $App }
    Say "starting OpenCode"
    Start-App
  } catch {
    $why = $_.Exception.Message
    foreach ($n in $Names) {
      $kept = Join-Path $old $n
      if (Test-Path -LiteralPath $kept) { Copy-Item -LiteralPath $kept -Destination $App -Force }
    }
    if ($wasOpen -and -not $NoProcess) { Start-Process -FilePath $Exe -WorkingDirectory $env:USERPROFILE }
    throw "Put the previous app back: $why"
  } finally {
    foreach ($d in $new, $old) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

try {
  if (($Status, $Install, $Restore | Where-Object { $_ }).Count -ne 1) { throw "Choose one of -Status, -Install or -Restore." }
  if (-not (Test-Path -LiteralPath $Exe)) { throw "OpenCode Desktop is not installed at $App" }
  if ($Status) { Say "installed: $(Kind) $(VersionOf $App)"; exit 0 }
  if ($Install -and -not $WithoutUpdates) { throw "This build turns OpenCode's updates off, and Voice no longer needs it: the stock app 2.6.6 and newer shows the buttons. Nothing was changed. Add -WithoutUpdates to install it anyway." }
  if ($Install) {
    foreach ($n in $Names) { if (-not $Stage -or -not (Test-Path -LiteralPath (Join-Path $Stage $n))) { throw "-Stage must be the folder that holds $($Names -join ' and ')" } }
    $have = VersionOf $App; $built = VersionOf $Stage
    if ($have -ne $built) { throw "The build is $built but $have is installed. Build $have. Nothing was changed." }
    $kind = Kind
    if ($kind -eq "unknown") { throw "The installed app is neither the stock app nor a build this script put there. Nothing was changed." }
    if ($kind -eq "stock") {
      New-Item -ItemType Directory -Force -Path $Backup | Out-Null
      $Names | ForEach-Object { Copy-Item -LiteralPath (Join-Path $App $_) -Destination $Backup -Force }
      if ($NoProcess) { Copy-Item -LiteralPath (Join-Path $App "version.txt") -Destination $Backup -Force }
      if ((Digest $Backup) -ne (Digest $App)) { throw "The backup does not match the installed app. Nothing was changed." }
      Say "stock $have backed up"
    }
    Swap $Stage
    @{ digest = (Digest $App); version = $built } | ConvertTo-Json | Set-Content -LiteralPath (Marker) -Encoding ASCII
    Say "installed: voice $built"
  } else {
    if (-not (Test-Path -LiteralPath (Join-Path $Backup $Names[1])) -or -not (Signed $Backup)) { throw "There is no signed stock backup in $Backup. Reinstall OpenCode instead." }
    if ((Kind) -eq "stock") { Say "the stock app is already installed"; exit 0 }
    $have = VersionOf $App; $kept = VersionOf $Backup
    if ($have -ne $kept) { throw "The backup is $kept but $have is installed. Reinstall OpenCode instead. Nothing was changed." }
    Swap $Backup
    Say "installed: stock $kept"
  }
} catch { Say "failed: $($_.Exception.Message)"; exit 1 }
