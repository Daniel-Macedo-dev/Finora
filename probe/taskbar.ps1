# One record of the taskbar: the whole desktop, the taskbar alone at full size, and the name and id
# that UI Automation gives to the app's button. Read only. The pictures are taken first, so that they
# exist even when UI Automation fails.
param(
  [Parameter(Mandatory = $true)][string]$Prefix,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -Name Taskbar -Namespace Probe -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr FindWindow(string cls, string title);
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr window, out RECT rect);
'@
[void][Probe.Taskbar]::SetProcessDPIAware()

$tray = [Probe.Taskbar]::FindWindow('Shell_TrayWnd', $null)
if ($tray -eq [IntPtr]::Zero) { throw 'there is no taskbar window' }

$area = [System.Windows.Forms.SystemInformation]::VirtualScreen
$desktop = New-Object System.Drawing.Bitmap($area.Width, $area.Height)
$graphics = [System.Drawing.Graphics]::FromImage($desktop)
$graphics.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
$graphics.Dispose()
$desktop.Save("$Prefix-desktop.png", [System.Drawing.Imaging.ImageFormat]::Png)

$rect = New-Object 'Probe.Taskbar+RECT'
[void][Probe.Taskbar]::GetWindowRect($tray, [ref]$rect)
$crop = New-Object System.Drawing.Rectangle(($rect.Left - $area.Left), ($rect.Top - $area.Top), ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
$crop.Intersect((New-Object System.Drawing.Rectangle(0, 0, $area.Width, $area.Height)))
$bar = $desktop.Clone($crop, $desktop.PixelFormat)
$bar.Save("$Prefix-taskbar.png", [System.Drawing.Imaging.ImageFormat]::Png)
$bar.Dispose()
$desktop.Dispose()

# The app's buttons under an element. UI Automation gives a taskbar button the id "Appid: <app id>".
function Get-Buttons($from) {
  foreach ($item in $from.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
    try {
      $id = [string]$item.Current.AutomationId
      if ($id -like 'Appid:*') { [ordered]@{ name = [string]$item.Current.Name; id = $id } }
    } catch { }
  }
}
$buttons = @(Get-Buttons ([System.Windows.Automation.AutomationElement]::FromHandle($tray)))
$searched = 'taskbar window'
if (-not @($buttons | Where-Object { $_.id -match 'br\.com\.finora' })) {
  $buttons = @(Get-Buttons ([System.Windows.Automation.AutomationElement]::RootElement))
  $searched = 'whole desktop'
}
$ours = @($buttons | Where-Object { $_.id -match 'br\.com\.finora' })
$facts = [ordered]@{
  ours = $ours
  all = $buttons
  searched = $searched
  taskbar = [ordered]@{ left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom }
}
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 4))
