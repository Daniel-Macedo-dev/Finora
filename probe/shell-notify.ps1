# Tells Windows that shortcuts changed: one deleted, one updated, and the associations in general.
param(
  [Parameter(Mandatory = $true)][string]$Deleted,
  [Parameter(Mandatory = $true)][string]$Updated,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
$shell32 = Add-Type -Name Changes -Namespace Probe -PassThru -MemberDefinition @'
[DllImport("shell32.dll", CharSet = CharSet.Unicode, EntryPoint = "SHChangeNotify")]
public static extern void Path(int eventId, uint flags, string item1, System.IntPtr item2);
[DllImport("shell32.dll", EntryPoint = "SHChangeNotify")]
public static extern void All(int eventId, uint flags, System.IntPtr item1, System.IntPtr item2);
'@

$SHCNE_DELETE = 0x00000004
$SHCNE_UPDATEITEM = 0x00002000
$SHCNE_ASSOCCHANGED = 0x08000000
$SHCNF_PATHW = 0x0005
$SHCNF_FLUSH = 0x1000

$shell32::Path($SHCNE_DELETE, ($SHCNF_PATHW -bor $SHCNF_FLUSH), $Deleted, [IntPtr]::Zero)
$shell32::Path($SHCNE_UPDATEITEM, ($SHCNF_PATHW -bor $SHCNF_FLUSH), $Updated, [IntPtr]::Zero)
$shell32::All($SHCNE_ASSOCCHANGED, $SHCNF_FLUSH, [IntPtr]::Zero, [IntPtr]::Zero)
$facts = [ordered]@{ deleted = $Deleted; updated = $Updated; associationsChanged = $true }
[IO.File]::WriteAllText($Out, (ConvertTo-Json $facts -Depth 3))
