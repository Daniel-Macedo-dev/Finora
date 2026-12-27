# Pictures of the whole desktop: <Prefix>-01.png, -02.png, ... one every IntervalMs.
param(
  [Parameter(Mandatory = $true)][string]$Prefix,
  [int]$Frames = 1,
  [int]$IntervalMs = 1000
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
# Without this, a scaled desktop is captured only in part.
$dpi = Add-Type -Name Dpi -Namespace Probe -PassThru -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void]$dpi::SetProcessDPIAware()

$area = [System.Windows.Forms.SystemInformation]::VirtualScreen
for ($i = 1; $i -le $Frames; $i++) {
  $bitmap = New-Object System.Drawing.Bitmap($area.Width, $area.Height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
  $bitmap.Save(('{0}-{1:d2}.png' -f $Prefix, $i), [System.Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose()
  $bitmap.Dispose()
  if ($i -lt $Frames) { Start-Sleep -Milliseconds $IntervalMs }
}
