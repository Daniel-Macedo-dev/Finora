# Windows edition, user session, screen and notification settings. Read only.
param([Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms

function Get-Values($key) {
  if (-not (Test-Path $key)) { return $null }
  $values = @{}
  $item = Get-Item $key
  foreach ($name in $item.GetValueNames()) { $values[$name] = $item.GetValue($name) }
  return $values
}

$os = Get-CimInstance Win32_OperatingSystem
$current = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$notifications = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings'
$perApp = @{}
if (Test-Path $notifications) {
  foreach ($sub in Get-ChildItem $notifications) { $perApp[$sub.PSChildName] = Get-Values $sub.PSPath }
}

$facts = [ordered]@{
  caption = $os.Caption
  build = $os.BuildNumber
  edition = $current.EditionID
  installationType = $current.InstallationType
  userInteractive = [Environment]::UserInteractive
  sessionId = (Get-Process -Id $PID).SessionId
  elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  explorerSessions = @(Get-Process explorer -ErrorAction SilentlyContinue | ForEach-Object { $_.SessionId })
  screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
      [ordered]@{ width = $_.Bounds.Width; height = $_.Bounds.Height; primary = $_.Primary }
    })
  pushNotifications = Get-Values 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications'
  userPolicy = Get-Values 'HKCU:\Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications'
  machinePolicy = Get-Values 'HKLM:\Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications'
  notificationSettings = $perApp
  notificationServices = @(Get-Service -Name 'WpnService', 'WpnUserService*' -ErrorAction SilentlyContinue |
      ForEach-Object { [ordered]@{ name = $_.Name; status = [string]$_.Status } })
}
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 6))
