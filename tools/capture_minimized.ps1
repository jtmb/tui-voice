param([int]$Target, [string]$Profile, [string]$OutputPath)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class VoiceMinimized {
  [StructLayout(LayoutKind.Sequential)]
  public struct Placement {
    public int length, flags, show, minX, minY, maxX, maxY, left, top, right, bottom;
  }
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref Placement p);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  public static Placement Check(IntPtr h, uint target) {
    uint pid;
    Placement p = new Placement();
    p.length = Marshal.SizeOf(p);
    if (h == IntPtr.Zero || GetWindowThreadProcessId(h,out pid)==0 || pid!=target ||
        !IsIconic(h) || !GetWindowPlacement(h,ref p))
      throw new InvalidOperationException("Expected the minimized test window");
    return p;
  }
}
'@
if (!$Target -or !$Profile -or !$OutputPath) { throw "Specify Target, Profile and a new OutputPath" }
$process = Get-Process -Id $Target
$info = Get-CimInstance Win32_Process -Filter "ProcessId=$Target"
if ($process.Name -ne "opencode-desktop" -or
    (Split-Path (Split-Path $process.Path) -Leaf) -ne "voice-desktop-test-263" -or
    !(Test-Path -LiteralPath (Join-Path $Profile "../voice-package/gui/plugin.toml")) -or
    !$info.CommandLine.Contains((Resolve-Path (Join-Path $Profile "../voice-package")).Path)) {
  throw "Not the isolated Voice test profile"
}
$handle = $process.MainWindowHandle
$bounds = [VoiceMinimized]::Check($handle,$Target)
$w = $bounds.right - $bounds.left
$h = $bounds.bottom - $bounds.top
if ($w -lt 400 -or $h -lt 300 -or $w -gt 8192 -or $h -gt 8192) { throw "Invalid normal window bounds" }
$image = New-Object System.Drawing.Bitmap($w,$h)
try {
  $graphics = [Drawing.Graphics]::FromImage($image)
  try {
    $dc = $graphics.GetHdc()
    try {
      $null = [VoiceMinimized]::Check($handle,$Target)
      if (![VoiceMinimized]::PrintWindow($handle,$dc,2)) { throw "Background capture failed" }
    } finally { $graphics.ReleaseHdc($dc) }
  } finally { $graphics.Dispose() }
  $null = [VoiceMinimized]::Check($handle,$Target)
  $first = $image.GetPixel(0,0).ToArgb()
  $different = 0
  for ($x=0; $x -lt $w; $x+=17) {
    for ($y=0; $y -lt $h; $y+=17) {
      if ($image.GetPixel($x,$y).ToArgb() -ne $first) { $different++ }
    }
  }
  if ($different -lt 10) { throw "Blank minimized capture; no visible fallback" }
  $stream = [IO.File]::Open($OutputPath,[IO.FileMode]::CreateNew)
  try { $image.Save($stream,[Drawing.Imaging.ImageFormat]::Png) } finally { $stream.Dispose() }
  "Minimized capture saved; review freshness and content before using as evidence."
} finally { $image.Dispose() }
