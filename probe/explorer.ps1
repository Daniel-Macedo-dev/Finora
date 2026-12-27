# Restarts Explorer on a disposable runner and waits for the taskbar to be back.
param([Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = 'Stop'
$user32 = Add-Type -Name Shell -Namespace Probe -PassThru -MemberDefinition `
  '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr FindWindow(string cls, string title);'

$old = @(Get-Process explorer -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
Stop-Process -Name explorer -Force

function Get-New { @(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object { $old -notcontains $_.Id }) }

# Windows usually starts it again by itself; a second Start-Process would only open a folder window.
for ($i = 0; $i -lt 15 -and -not (Get-New); $i++) { Start-Sleep -Seconds 1 }
$startedByProbe = -not (Get-New)
if ($startedByProbe) { Start-Process explorer.exe }

$back = $false
for ($i = 0; $i -lt 60 -and -not $back; $i++) {
  Start-Sleep -Seconds 1
  $back = [bool](Get-New) -and ($user32::FindWindow('Shell_TrayWnd', $null) -ne [IntPtr]::Zero)
}
if (-not $back) { throw 'the taskbar did not come back' }
# The buttons of the open windows are added after the bar itself.
Start-Sleep -Seconds 15
$facts = [ordered]@{ before = $old; after = @(Get-New | ForEach-Object { $_.Id }); startedByProbe = $startedByProbe }
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 3))
