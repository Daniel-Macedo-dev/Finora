# ShowWindow on the app's window: 6 minimises, 9 restores and asks for the foreground.
param([Parameter(Mandatory = $true)][int]$Show)
$ErrorActionPreference = 'Stop'
$signature = '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);' +
  '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'
$user32 = Add-Type -Name Window -Namespace Probe -PassThru -MemberDefinition $signature
$windows = @(Get-Process Finora | Where-Object { $_.MainWindowHandle -ne 0 })
if ($windows.Count -eq 0) { throw 'no Finora window' }
foreach ($process in $windows) {
  [void]$user32::ShowWindow($process.MainWindowHandle, $Show)
  if ($Show -eq 9) { [void]$user32::SetForegroundWindow($process.MainWindowHandle) }
}
