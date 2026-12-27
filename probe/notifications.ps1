# The Windows notification centre of a disposable runner.
#   -Action DndOff  switches "do not disturb" off with Windows' own button (or the Settings page).
#   -Action Look    only opens the notification centre.
# Both take pictures (<Prefix>-*.png) and list what they read through UI Automation.
param(
  [Parameter(Mandatory = $true)][ValidateSet('DndOff', 'Look')][string]$Action,
  [Parameter(Mandatory = $true)][string]$Prefix,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$keyboard = Add-Type -Name Keyboard -Namespace Probe -PassThru -MemberDefinition `
  '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);'

function Send-Keys([byte[]]$keys) {
  foreach ($key in $keys) { $keyboard::keybd_event($key, 0, 0, [UIntPtr]::Zero) }
  [array]::Reverse($keys)
  foreach ($key in $keys) { $keyboard::keybd_event($key, 0, 2, [UIntPtr]::Zero) }
}

function Save-Picture($name) { & (Join-Path $PSScriptRoot 'screen.ps1') -Prefix "$Prefix-$name" }

function Get-Elements {
  $all = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($element in $all) {
    try {
      [pscustomobject]@{
        element = $element
        name = [string]$element.Current.Name
        id = [string]$element.Current.AutomationId
        type = $element.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
      }
    } catch { }
  }
}

function Get-Toggle($element) {
  $pattern = $null
  if ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { return $pattern }
  return $null
}

# The taskbar clock also names "do not disturb": only something that can be switched counts.
function Find-Dnd {
  foreach ($item in Get-Elements) {
    if ($item.name -notmatch 'do not disturb' -and $item.id -notmatch 'DoNotDisturb|Dnd') { continue }
    if (Get-Toggle $item.element) { return $item }
  }
  return $null
}

# Returns $true when a switch was found; writes what it read into $facts.
function Switch-Off($where) {
  $dnd = Find-Dnd
  if (-not $dnd) { return $false }
  $toggle = Get-Toggle $dnd.element
  $facts.where = $where
  $facts.button = @{ name = $dnd.name; id = $dnd.id }
  $facts.before = [string]$toggle.Current.ToggleState
  if ($facts.before -eq 'On') {
    $toggle.Toggle()
    Start-Sleep -Seconds 2
  }
  $again = Find-Dnd
  $facts.after = if ($again) { [string](Get-Toggle $again.element).Current.ToggleState } else { 'not read' }
  return $true
}

function Read-Centre {
  @(Get-Elements | Where-Object { $_.name -match 'finora|electron|disturb|notification|conta|luz' } |
      Select-Object -First 80 | ForEach-Object { @{ name = $_.name; id = $_.id; type = $_.type } })
}

$facts = [ordered]@{ action = $Action }
Send-Keys @(0x5B, 0x4E) # Windows + N: the notification centre
Start-Sleep -Seconds 3
Save-Picture 'centre'
$found = $false
if ($Action -eq 'DndOff') {
  $found = Switch-Off 'notification centre'
  if ($found) { Save-Picture 'centre-after' }
}
$facts.centre = Read-Centre
Send-Keys @(0x1B) # Escape
Start-Sleep -Seconds 1

if ($Action -eq 'DndOff' -and -not $found) {
  Start-Process 'ms-settings:notifications'
  Start-Sleep -Seconds 8
  Save-Picture 'settings'
  $found = Switch-Off 'Settings, System, Notifications'
  Save-Picture 'settings-after'
  if (-not $found) { $facts.settings = Read-Centre }
  Stop-Process -Name SystemSettings -ErrorAction SilentlyContinue
}
if ($Action -eq 'DndOff') { $facts.found = $found }
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 5))
