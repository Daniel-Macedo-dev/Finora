# The outer rectangle of the app's window. With -Width and -Height, it is resized first (the app's
# own minimum size still applies, as it does to a person dragging the border).
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$Width = 0,
  [int]$Height = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -Name Window -Namespace Probe -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out RECT rect);
[DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr window, System.IntPtr after, int x, int y, int width, int height, uint flags);
[DllImport("user32.dll")] public static extern bool IsZoomed(System.IntPtr window);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr window);
'@
[void][Probe.Window]::SetProcessDPIAware()

$found = @(Get-Process -Name 'Finora' -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -eq 'Finora' })
if ($found.Count -ne 1) { throw "$($found.Count) windows called Finora" }
$window = $found[0].MainWindowHandle

$wasMaximized = [Probe.Window]::IsZoomed($window)
if ($Width -gt 0) {
  if ($wasMaximized) { [void][Probe.Window]::ShowWindow($window, 9) } # restore
  # Top left, so that the whole window is on the screen. 0x0004: keep the window order.
  if (-not [Probe.Window]::SetWindowPos($window, [IntPtr]::Zero, 0, 0, $Width, $Height, 0x0004)) {
    throw 'SetWindowPos failed'
  }
  Start-Sleep -Milliseconds 1500
}
[void][Probe.Window]::SetForegroundWindow($window)

$rect = New-Object 'Probe.Window+RECT'
[void][Probe.Window]::GetWindowRect($window, [ref]$rect)
$facts = [ordered]@{
  left = $rect.Left
  top = $rect.Top
  outerWidth = $rect.Right - $rect.Left
  outerHeight = $rect.Bottom - $rect.Top
  maximized = [Probe.Window]::IsZoomed($window)
  maximizedBefore = $wasMaximized
}
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 3))
