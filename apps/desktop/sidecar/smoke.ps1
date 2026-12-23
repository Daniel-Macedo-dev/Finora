<#
.SYNOPSIS
  Smoke test of the jpackage app-image of the Finora API (desktop profile).

.DESCRIPTION
  Starts <ImageDir>\FinoraApi.exe with no Java on PATH/JAVA_HOME, waits for
  api.port and GET /api/auth/csrf (204), creates data through the public API,
  stops the app with Ctrl+C, starts it again on the same data dir and checks
  the data survived.  -Upgrade starts a v1 image, then a v2 image on the same
  data dir and checks the extra Flyway migration (V999) was applied.

  Only processes started by this script are ever stopped: the root launcher,
  its descendants and any postgres.exe whose command line holds this run's
  data dir.  Never any other postgres, never port 5433.
#>
[CmdletBinding()]
param(
    [string]$ImageDir,
    [string]$DataDir,
    [switch]$KeepData,
    [ValidateSet('all', 'first', 'restart')][string]$Phase = 'all',
    [switch]$Upgrade,
    [string]$ImageDirV1,
    [string]$ImageDirV2,
    [int]$StartTimeoutSec = 180,
    [int]$StopTimeoutSec = 90
)

$ErrorActionPreference = 'Stop'
$Password = 'senha-smoke-123'
$script:Started = New-Object System.Collections.Generic.List[object]

function Get-FullPath([string]$Path) {
    if ([IO.Path]::IsPathRooted($Path)) { return [IO.Path]::GetFullPath($Path) }
    [IO.Path]::GetFullPath((Join-Path (Get-Location).Path $Path))
}

function Remove-JavaFromEnvironment {
    foreach ($name in 'JAVA_HOME', 'JDK_HOME', 'JRE_HOME', 'CLASSPATH', '_JAVA_OPTIONS', 'JAVA_TOOL_OPTIONS') {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
    $kept = $env:PATH -split ';' | Where-Object {
        $_ -and -not (Test-Path (Join-Path $_ 'java.exe')) -and -not (Test-Path (Join-Path $_ 'javaw.exe'))
    }
    $env:PATH = $kept -join ';'
    if (Get-Command java -ErrorAction SilentlyContinue) { throw 'a java.exe is still reachable on PATH' }
}

function Enable-CtrlC {
    # A parent that started this script with Ctrl+C disabled (detached shells,
    # CREATE_NEW_PROCESS_GROUP) passes the flag on to the app; clear it here.
    Add-Type -Namespace W -Name K -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr h, bool a);'
    [void][W.K]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
}

function Get-ProcessTree([int]$RootPid) {
    $all = @(Get-CimInstance Win32_Process)
    $ids = New-Object System.Collections.Generic.List[int]
    $ids.Add($RootPid)
    for ($i = 0; $i -lt $ids.Count; $i++) {
        foreach ($child in $all | Where-Object { $_.ParentProcessId -eq $ids[$i] }) {
            if (-not $ids.Contains([int]$child.ProcessId)) { $ids.Add([int]$child.ProcessId) }
        }
    }
    @($all | Where-Object { $ids -contains [int]$_.ProcessId })
}

function Get-OwnedProcesses($Run) {
    # Tree of the launcher + postgres of THIS data dir (survivors of a hard kill).
    # An exited launcher's pid may already belong to someone else: never walk it.
    $tree = if ($Run.Process.HasExited) { @() } else { @(Get-ProcessTree $Run.Process.Id) }
    $pg = Get-DataDirPostgres $Run.DataDir
    @($tree + $pg | Sort-Object ProcessId -Unique)
}

function Stop-Owned($Run) {
    foreach ($p in Get-OwnedProcesses $Run) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Start-Api([string]$Image, [string]$Data, [string]$Tag) {
    # FinoraApi.exe, or FinoraApiV2.exe in the upgrade image: the one launcher in the root.
    $exe = Get-ChildItem $Image -Filter 'FinoraApi*.exe' -File -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
    if (-not $exe) { throw "FinoraApi*.exe not found in $Image" }
    $logDir = Split-Path $Data -Parent
    $out = Join-Path $logDir "$Tag.out.log"
    $err = Join-Path $logDir "$Tag.err.log"
    Remove-Item (Join-Path $Data 'api.port') -ErrorAction SilentlyContinue
    $env:FINORA_DESKTOP_DATA_DIR = $Data
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $proc = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $out -RedirectStandardError $err
    $null = $proc.Handle   # keeps the handle so ExitCode is readable after exit
    $run = [pscustomobject]@{ Process = $proc; DataDir = $Data; Out = $out; Err = $err; Image = $Image; Port = 0 }
    $script:Started.Add($run)
    $portFile = Join-Path $Data 'api.port'
    while ($true) {
        if ($proc.HasExited) { throw "FinoraApi.exe exited with $($proc.ExitCode) before it was healthy. See $out and $err" }
        if ($watch.Elapsed.TotalSeconds -gt $StartTimeoutSec) { throw "not healthy after $StartTimeoutSec s. See $out and $err" }
        if (Test-Path $portFile) {
            $text = (Get-Content $portFile -Raw -ErrorAction SilentlyContinue)
            if ($text -match '^\s*(\d+)\s*$') {
                $run.Port = [int]$Matches[1]
                try {
                    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$($run.Port)/api/auth/csrf"
                    if ($r.StatusCode -eq 204) { break }
                } catch { }
            }
        }
        Start-Sleep -Milliseconds 250
    }
    $run | Add-Member -NotePropertyName HealthyMs -NotePropertyValue ([int]$watch.ElapsedMilliseconds)
    $run
}

function Write-WorkingSet($Run) {
    $parts = @{ FinoraApi = 0.0; postgres = 0.0 }
    $count = 0
    foreach ($p in Get-OwnedProcesses $Run) {
        $key = if ($p.Name -eq 'postgres.exe') { 'postgres' } elseif ($p.Name -like 'FinoraApi*.exe') { 'FinoraApi' } else { $null }
        if (-not $key) { continue }
        $live = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
        if ($live) { $parts[$key] += $live.WorkingSet64 / 1MB; if ($key -eq 'postgres') { $count++ } }
    }
    $total = $parts.FinoraApi + $parts.postgres
    '{0} MB working set: FinoraApi.exe {1:N0} MB + {2} postgres.exe {3:N0} MB' -f `
        [math]::Round($total), $parts.FinoraApi, $count, $parts.postgres
}

function Send-CtrlC([int]$ProcessId) {
    # A separate process detaches from its own console, attaches to the app's
    # (hidden) console and raises CTRL_C there, so this script is untouched.
    $code = @"
Add-Type -Namespace W -Name C -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool FreeConsole(); [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint p); [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr h, bool a); [DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint e, uint g);'
[void][W.C]::FreeConsole()
if (-not [W.C]::AttachConsole($ProcessId)) { exit 2 }
[void][W.C]::SetConsoleCtrlHandler([IntPtr]::Zero, `$true)
[void][W.C]::GenerateConsoleCtrlEvent(0, 0)
Start-Sleep -Milliseconds 500
[void][W.C]::FreeConsole()
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
    $sender = Start-Process powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', $encoded -WindowStyle Hidden -PassThru
    $null = $sender.Handle
    $sender.WaitForExit()
    $sender.ExitCode
}

function Get-DataDirPostgres([string]$DataDir) {
    # postgres.exe is detached from the JVM (pg_ctl), so it is found by its
    # -D argument, which uses either slash style.
    $needle = $DataDir.Replace('\', '/').ToLowerInvariant()
    $masters = @(Get-CimInstance Win32_Process -Filter "Name = 'postgres.exe'" | Where-Object {
            $_.CommandLine -and $_.CommandLine.Replace('\', '/').ToLowerInvariant().Contains($needle)
        })
    # Backends and workers (forked children) carry no -D: take the postmaster's tree.
    @($masters | ForEach-Object { Get-ProcessTree ([int]$_.ProcessId) } | Sort-Object ProcessId -Unique)
}

function Wait-Gone($Run, [int[]]$Pids, [int]$TimeoutSec) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $portFile = Join-Path $Run.DataDir 'api.port'
    while ($watch.Elapsed.TotalSeconds -lt $TimeoutSec) {
        $alive = @($Pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
        $pgLeft = Get-DataDirPostgres $Run.DataDir
        if ($alive.Count -eq 0 -and $pgLeft.Count -eq 0 -and -not (Test-Path $portFile)) { return $true }
        Start-Sleep -Milliseconds 100
    }
    $false
}

function Stop-Api($Run) {
    # Graceful stop: Ctrl+C (JVM shutdown hooks -> Spring close -> pg_ctl stop).
    # Fallbacks (taskkill without /F, then Stop-Process) only make the run fail
    # loudly: a smoke that needed them has not proven a clean stop.
    $pids = @(Get-OwnedProcesses $Run | ForEach-Object { [int]$_.ProcessId })
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $sent = Send-CtrlC $Run.Process.Id
    $gone = ($sent -eq 0) -and (Wait-Gone $Run $pids $StopTimeoutSec)
    $ms = [int]$watch.ElapsedMilliseconds
    if (-not $gone) {
        Write-Warning "Ctrl+C did not stop the app (sender exit $sent); trying taskkill, then Stop-Process"
        & taskkill.exe /PID $Run.Process.Id | Out-Null
        if (-not (Wait-Gone $Run $pids 15)) { Stop-Owned $Run }
        throw "graceful stop failed after $ms ms (fallback used)"
    }
    Write-Host "stopped after $ms ms"
}

function New-Session($Run) {
    [pscustomobject]@{
        Base    = "http://127.0.0.1:$($Run.Port)"
        Session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    }
}

function Invoke-Api($Api, [string]$Method, [string]$Path, $Body) {
    $headers = @{}
    $token = $Api.Session.Cookies.GetCookies([Uri]$Api.Base) | Where-Object Name -eq 'XSRF-TOKEN' | Select-Object -First 1
    if ($token) { $headers['X-XSRF-TOKEN'] = $token.Value }
    $params = @{ Uri = "$($Api.Base)$Path"; Method = $Method; WebSession = $Api.Session
        Headers = $headers; UseBasicParsing = $true; TimeoutSec = 30 }
    if ($null -ne $Body) { $params.Body = ($Body | ConvertTo-Json -Compress); $params.ContentType = 'application/json' }
    Invoke-WebRequest @params
}

function Open-Session($Run, [string]$Login, [switch]$Register) {
    # `username` is what the API reads. A v1 image from before usernames reads
    # `email` instead; each one ignores the field it does not know.
    $api = New-Session $Run
    [void](Invoke-Api $api GET '/api/auth/csrf' $null)
    if ($Register) {
        $body = @{ displayName = 'Smoke'; username = $Login; email = "$Login@finora.test"; password = $Password }
        $user = (Invoke-Api $api POST '/api/auth/register' $body).Content | ConvertFrom-Json
        # An old v1 answers without a username: it signs in by e-mail, and the
        # upgrade turns that same text into the username.
        if (-not $user.username) { $Login = $user.email }
        $api = New-Session $Run
        [void](Invoke-Api $api GET '/api/auth/csrf' $null)
    }
    [void](Invoke-Api $api POST '/api/auth/login' @{ username = $Login; email = $Login; password = $Password })
    $api | Add-Member -NotePropertyName Login -NotePropertyValue $Login
    $api
}

function Get-AccountNames($Api) {
    $json = (Invoke-Api $Api GET '/api/accounts' $null).Content | ConvertFrom-Json
    $items = if ($json -is [array]) { $json } elseif ($json.content) { $json.content } else { @($json) }
    @($items | ForEach-Object { $_.name })
}

function Assert-Contains($Names, [string]$Expected) {
    if ($Names -notcontains $Expected) { throw "account '$Expected' not found after restart (got: $($Names -join ', '))" }
}

function Test-LogHas($Run, [string]$Pattern) {
    [bool](Select-String -Path $Run.Out, $Run.Err -Pattern $Pattern -Quiet -ErrorAction SilentlyContinue)
}

function Invoke-FirstStart([string]$Image, [string]$Data, [string]$StateFile, [string]$Tag) {
    $run = Start-Api $Image $Data $Tag
    Write-Host "healthy after $($run.HealthyMs) ms"
    Write-Host (Write-WorkingSet $run)
    $username = 'smoke-{0}' -f ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $name = 'Conta Smoke {0}' -f ([guid]::NewGuid().ToString('N').Substring(0, 6))
    $api = Open-Session $run $username -Register
    $created = Invoke-Api $api POST '/api/accounts' @{ name = $name; type = 'CHECKING'; openingBalance = 1000.00 }
    if ($created.StatusCode -ne 201) { throw "create account answered $($created.StatusCode)" }
    Assert-Contains (Get-AccountNames $api) $name
    Write-Host "created account: $name"
    @{ username = $api.Login; account = $name } | ConvertTo-Json | Set-Content $StateFile -Encoding ASCII
    $run
}

function Invoke-SecondStart([string]$Image, [string]$Data, [string]$StateFile, [string]$Tag) {
    $state = Get-Content $StateFile -Raw | ConvertFrom-Json
    $run = Start-Api $Image $Data $Tag
    Write-Host "second start healthy after $($run.HealthyMs) ms"
    $api = Open-Session $run $state.username
    Assert-Contains (Get-AccountNames $api) $state.account
    Write-Host "DATA SURVIVED ($($state.account))"
    $run
}

# --- main -------------------------------------------------------------------

$ownsData = -not $DataDir
if ($ownsData) {
    # Under the (gitignored) build dir, so a failed run's logs stay easy to read.
    $DataDir = Join-Path $PSScriptRoot ("build\smoke-{0}\data" -f [guid]::NewGuid().ToString('N').Substring(0, 8))
}
$DataDir = Get-FullPath $DataDir
New-Item -ItemType Directory -Force $DataDir | Out-Null
$state = Join-Path (Split-Path $DataDir -Parent) 'smoke-state.json'
$ok = $false
try {
    Remove-JavaFromEnvironment
    Enable-CtrlC
    if ($Upgrade) {
        if (-not $ImageDirV1 -or -not $ImageDirV2) { throw '-Upgrade needs -ImageDirV1 and -ImageDirV2' }
        $v1 = Get-FullPath $ImageDirV1
        $v2 = Get-FullPath $ImageDirV2
        $run = Invoke-FirstStart $v1 $DataDir $state 'v1'
        if (Test-LogHas $run 'to version "?999') { throw 'v1 image already applied migration 999' }
        Stop-Api $run
        $run = Invoke-SecondStart $v2 $DataDir $state 'v2'
        if (-not (Test-LogHas $run 'to version "?999')) { throw 'v2 start did not log the Flyway migration to version 999' }
        Write-Host 'flyway version 999 applied'
        Stop-Api $run
        Write-Host 'UPGRADE OK'
    } else {
        if (-not $ImageDir) { throw 'pass -ImageDir <dir of FinoraApi>' }
        $image = Get-FullPath $ImageDir
        if ($Phase -in 'all', 'first') {
            $run = Invoke-FirstStart $image $DataDir $state 'first'
            Stop-Api $run
        }
        if ($Phase -in 'all', 'restart') {
            $run = Invoke-SecondStart $image $DataDir $state 'second'
            Stop-Api $run
        }
        Write-Host 'SMOKE HEALTHY OK'
    }
    $ok = $true
} catch {
    Write-Host "SMOKE FAILED: $($_.Exception.Message)"
} finally {
    foreach ($run in $script:Started) { Stop-Owned $run }
    $parent = Split-Path $DataDir -Parent
    if ($ok -and $ownsData -and -not $KeepData) {
        Remove-Item $parent -Recurse -Force -ErrorAction SilentlyContinue
    } else {
        Write-Host "data and logs kept in $parent"
    }
}
if (-not $ok) { exit 1 }
exit 0
