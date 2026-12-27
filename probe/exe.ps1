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
$facts.uninstallEntries = @(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -like 'Finora*' } |
    ForEach-Object { [ordered]@{ name = $_.DisplayName; version = $_.DisplayVersion; uninstall = $_.UninstallString } })
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 4))
