# Every Start menu shortcut that points to Finora or is called Electron. Read only:
# CreateShortcut without Save only reads the .lnk.
param([Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = 'Stop'
$wsh = New-Object -ComObject WScript.Shell
$shell = New-Object -ComObject Shell.Application

$found = @()
foreach ($root in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms'))) {
  if (-not (Test-Path $root)) { continue }
  foreach ($file in Get-ChildItem -Path $root -Filter '*.lnk' -Recurse -File) {
    $link = $wsh.CreateShortcut($file.FullName)
    if (-not ($file.BaseName -match 'finora|^electron$' -or $link.TargetPath -match '\\finora')) { continue }
    $id = $null
    $idError = $null
    try {
      $id = $shell.Namespace($file.DirectoryName).ParseName($file.Name).ExtendedProperty('System.AppUserModel.ID')
    } catch { $idError = $_.Exception.Message }
    $found += [ordered]@{
      name = $file.BaseName
      path = $file.FullName
      target = $link.TargetPath
      icon = $link.IconLocation
      appUserModelId = $id
      appUserModelIdError = $idError
    }
  }
}
[IO.File]::WriteAllText($Out, (ConvertTo-Json ([ordered]@{ items = @($found) }) -Depth 4))
