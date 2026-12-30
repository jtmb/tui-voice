<#
.SYNOPSIS
  Builds OpenCode Desktop at the installed version with the Voice composer buttons. Windows only.

.DESCRIPTION
  Not needed for the buttons any more: the stock app 2.6.6 and newer shows them. A local build turns OpenCode's updates
  off. Kept for work on the patches.

  Downloads OpenCode's source at the installed version's tag into -Work, applies native/desktop-composer.patch,
  desktop-return.patch and desktop-reply.patch, and runs OpenCode's own packaging script. It installs nothing and opens
  no window. Afterwards run the printed tools/install_desktop_build.ps1 command.

  Needs git, rustup and the Visual Studio C++ build tools, about 25 GB of free space in -Work and 15 to 30 minutes.
  When a patch no longer fits the new source it stops and names the patch: refit it by hand, never force it.

.EXAMPLE
  powershell -NoProfile -File tools/build_desktop.ps1 -Work D:\voice-desktop
#>
param(
  [Parameter(Mandatory = $true)][string]$Work,
  [string]$Version = "",
  [string]$App = "",
  # Stop after the patches are checked and applied.
  [switch]$SourceOnly
)
$ErrorActionPreference = "Stop"
if ($env:OS -ne "Windows_NT") { Write-Output "This build script supports Windows only."; exit 2 }
if (-not $App) { $App = Join-Path $env:LOCALAPPDATA "Programs\ai.opencode.desktop" }
$Native = Join-Path (Split-Path $PSScriptRoot -Parent) "native"

function Say($text) { Write-Output ("{0:HH:mm:ss} {1}" -f (Get-Date), $text) }
function Need($name, $why) { if (-not (Get-Command $name -ErrorAction SilentlyContinue)) { throw "$name is missing: $why" } }
# Native tools write progress to stderr, which "Stop" would treat as an error.
function Run($what, [scriptblock]$command) {
  $ErrorActionPreference = "Continue"
  & $command 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)" }
}

try {
  Need "git" "install Git for Windows"
  if (-not $SourceOnly) { Need "rustup" "install it from https://rustup.rs" }
  if (-not $Version) {
    $out = & (Join-Path $App "opencode-desktop.exe") --version | Out-String
    if ($out -notmatch '(\d+\.\d+\.\d+)') { throw "Could not read the installed version; pass -Version" }
    $Version = $Matches[1]
  }
  $source = Join-Path $Work "source-$Version"
  if (Test-Path -LiteralPath $source) { throw "$source already exists. Remove it first." }
  New-Item -ItemType Directory -Force -Path $Work | Out-Null
  Say "downloading OpenCode $Version"
  Run "The download" { git -c core.autocrlf=false -c core.symlinks=false clone --quiet --depth=1 --branch "v$Version" https://github.com/anomalyco/opencode.git $source }
  foreach ($name in "composer", "return", "reply") {
    $patch = Join-Path $Native "desktop-$name.patch"
    Run "desktop-$name.patch does not fit OpenCode $Version. Refit it before building; it" { git -C $source -c core.autocrlf=false apply $patch }
    Say "applied desktop-$name.patch"
  }
  if ($SourceOnly) { Say "source ready: $source"; exit 0 }

  $desktop = Join-Path $source "packages\desktop"
  $pin = Get-ChildItem -LiteralPath $desktop, $source -Filter "rust-toolchain*" -File | Select-Object -First 1
  if (-not $pin -or (Get-Content -LiteralPath $pin.FullName -Raw) -notmatch 'channel\s*=\s*"([^"]+)"') { throw "Could not read the Rust version OpenCode uses" }
  $env:RUSTUP_TOOLCHAIN = "$($Matches[1])-x86_64-pc-windows-msvc"
  Say "installing Rust $env:RUSTUP_TOOLCHAIN"
  Run "The Rust install" { rustup toolchain install $env:RUSTUP_TOOLCHAIN --profile minimal --component rust-src }
  $env:CARGO_TARGET_DIR = Join-Path $Work "target"
  $env:OPENCODE_RUNE_VERSION = $Version
  $env:OPENCODE_RUNE_BUILD_CHANNEL = "stable"
  # The installed opencode-cli.exe stays as it is.
  $env:OPENCODE_RUNE_BUNDLE_CLI = "0"
  $out = Join-Path $Work "out-$Version"
  $log = Join-Path $Work "build-$Version.log"
  Say "building; the log is $log"
  Push-Location $desktop
  try {
    $ErrorActionPreference = "Continue"
    & powershell -NoProfile -ExecutionPolicy Bypass -File "apps\installer\scripts\package.ps1" -Out $out -Profile release-thin -NoPgo -StageOnly *> $log
    if ($LASTEXITCODE -ne 0) { throw "The build failed (exit $LASTEXITCODE); see $log" }
  } finally { Pop-Location; $ErrorActionPreference = "Stop" }
  $stage = Join-Path $out "stage"
  foreach ($name in "opencode-desktop.exe", "opencode-desktop.dll") { if (-not (Test-Path -LiteralPath (Join-Path $stage $name))) { throw "$name was not built; see $log" } }
  Say "built: $stage"
  Say "next: powershell -NoProfile -File `"$(Join-Path $PSScriptRoot 'install_desktop_build.ps1')`" -Install -Stage `"$stage`""
  Say "afterwards remove $Work"
} catch { Say "failed: $($_.Exception.Message)"; exit 1 }
