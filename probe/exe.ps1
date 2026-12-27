# Name, version and icon that Windows reads from an exe, and the installed-programs entry.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$IconOut,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$facts = [ordered]@{ exists = (Test-Path $Exe) }
if ($facts.exists) {
  $info = (Get-Item $Exe).VersionInfo
  $facts.productName = $info.ProductName
  $facts.fileDescription = $info.FileDescription
  $facts.productVersion = $info.ProductVersion
  $facts.fileVersion = $info.FileVersion
  $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($Exe)
  $icon.ToBitmap().Save($IconOut, [System.Drawing.Imaging.ImageFormat]::Png)
}
# Per user and per machine: a second entry anywhere must show.
$hives = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$facts.uninstallEntries = @(Get-ItemProperty $hives -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Finora*' } |
    ForEach-Object { [ordered]@{ name = $_.DisplayName; version = $_.DisplayVersion; uninstall = $_.UninstallString } })
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 4))
