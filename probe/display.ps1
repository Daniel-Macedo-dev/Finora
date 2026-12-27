# Makes the screen of a disposable runner large enough for the app window, and says what it is after.
# A failure to change it is reported, not fatal: the caller reads the size.
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$Width = 1920,
  [int]$Height = 1080
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

$before = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$problem = $null
try { Set-DisplayResolution -Width $Width -Height $Height -Force | Out-Null }
catch { $problem = $_.Exception.Message }
Start-Sleep -Seconds 3

# A new process: the screen size this one read before the change is cached.
$after = & powershell.exe -NoProfile -NonInteractive -Command 'Add-Type -AssemblyName System.Windows.Forms; $s = [System.Windows.Forms.Screen]::PrimaryScreen; "{0} {1} {2} {3}" -f $s.Bounds.Width, $s.Bounds.Height, $s.WorkingArea.Width, $s.WorkingArea.Height'
$size = @($after -split ' ' | ForEach-Object { [int]$_ })
$facts = [ordered]@{
  before = [ordered]@{ width = $before.Width; height = $before.Height }
  width = $size[0]
  height = $size[1]
  workingWidth = $size[2]
  workingHeight = $size[3]
  error = $problem
}
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 4))
