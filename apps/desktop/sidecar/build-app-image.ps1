<#
.SYNOPSIS
  Builds the jpackage app-image of the Finora API (desktop profile).

.DESCRIPTION
  Maven fat jar -> jlink runtime (modules from jdeps + a fixed safe list) ->
  jpackage app-image at build\out\FinoraApi\FinoraApi.exe (console launcher).
  With -ExtraMigrationDir it also builds build\out\FinoraApiV2, a copy of the
  jar with the .sql files of that directory added under
  BOOT-INF/classes/db/migration/ (v1 -> v2 upgrade simulation).  The extra
  migration lives only in the copy, never in src/main.
  With -WithWeb the jar also carries the web build (apps/web/dist, copied to
  classpath:/static by the Maven profile desktop-web).  This script does NOT
  build the web: run `npm --prefix apps/web run build` first.  Without
  -WithWeb the jar is the plain one, as before.
#>
[CmdletBinding()]
param([string]$ExtraMigrationDir, [switch]$WithWeb)

$ErrorActionPreference = 'Stop'
$FallbackJdk = 'C:/Program Files/Eclipse Adoptium/jdk-21.0.13.9-hotspot'
$FixedModules = 'java.base,java.logging,java.xml,java.sql,java.naming,java.management,java.management.rmi,' +
    'java.instrument,java.desktop,java.compiler,java.net.http,java.prefs,java.security.jgss,java.security.sasl,' +
    'jdk.unsupported,jdk.crypto.ec,jdk.management,jdk.zipfs,jdk.localedata'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$build = Join-Path $PSScriptRoot 'build'
$out = Join-Path $build 'out'

function Fail([string]$Message) { Write-Host "APP-IMAGE FAILED: $Message"; exit 1 }

function Invoke-Tool([string]$Exe, [string[]]$ToolArgs) {
    Write-Host ">> $(Split-Path $Exe -Leaf) $($ToolArgs -join ' ')"
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $Exe @ToolArgs
    $code = $LASTEXITCODE
    $ErrorActionPreference = $previous
    if ($code -ne 0) { Fail "$(Split-Path $Exe -Leaf) exited with $code" }
}

function Reset-Dir([string]$Path) {
    if (Test-Path $Path) { Remove-Item $Path -Recurse -Force }
    New-Item -ItemType Directory -Force $Path | Out-Null
}

# --- JDK ----------------------------------------------------------------------
if (-not $env:JAVA_HOME -or -not (Test-Path (Join-Path $env:JAVA_HOME 'bin/jlink.exe'))) {
    $env:JAVA_HOME = $FallbackJdk
}
$jdk = $env:JAVA_HOME
foreach ($tool in 'jlink', 'jpackage', 'jdeps', 'jar') {
    if (-not (Test-Path (Join-Path $jdk "bin/$tool.exe"))) { Fail "$tool.exe not found in $jdk/bin (need a full JDK 21)" }
}
Write-Host "JDK: $jdk"

# --- extra migration (validated before the long build) ---------------------------
$extraFiles = @()
if ($ExtraMigrationDir) {
    if (-not (Test-Path $ExtraMigrationDir -PathType Container)) { Fail "-ExtraMigrationDir not found: $ExtraMigrationDir" }
    $extraFiles = @(Get-ChildItem $ExtraMigrationDir -Filter '*.sql' -File)
    if ($extraFiles.Count -eq 0) { Fail "no .sql file in $ExtraMigrationDir" }
}

# --- web build (validated before the long build) ---------------------------------
$mavenArgs = @('-f', (Join-Path $root 'apps/api/pom.xml'), '-B', '-DskipTests')
if ($WithWeb) {
    $webIndex = Join-Path $root 'apps/web/dist/index.html'
    if (-not (Test-Path $webIndex -PathType Leaf)) {
        Fail "-WithWeb needs the web build: $webIndex not found. Run: npm --prefix apps/web run build"
    }
    Write-Host "web build: $webIndex"
    $mavenArgs += '-Pdesktop-web'
    # The enforcer rule rejects the unnormalized default (api/../web/dist) on Windows.
    $mavenArgs += ('-Ddesktop.web.dist=' + (Split-Path $webIndex -Parent).Replace('\', '/'))
}

# --- 1. fat jar ------------------------------------------------------------------
Invoke-Tool (Join-Path $root 'apps/api/mvnw.cmd') ($mavenArgs + 'package')
$jar = Get-ChildItem (Join-Path $root 'apps/api/target') -Filter 'api-*.jar' -File |
    Where-Object { $_.Name -notmatch '\.original$|-plain\.jar$' } | Select-Object -First 1
if (-not $jar) { Fail 'fat jar not found in apps/api/target' }
Write-Host "jar: $($jar.FullName)"

# --- 2. jlink runtime -------------------------------------------------------------
$unpacked = Join-Path $build 'unpacked'
Reset-Dir $unpacked
Push-Location $unpacked
try { Invoke-Tool (Join-Path $jdk 'bin/jar.exe') @('--extract', '--file', $jar.FullName) } finally { Pop-Location }

$manifest = Get-Content (Join-Path $unpacked 'META-INF/MANIFEST.MF')
$mainClass = ($manifest | Where-Object { $_ -like 'Main-Class:*' } | Select-Object -First 1) -replace '^Main-Class:\s*', ''
if (-not $mainClass) { $mainClass = 'org.springframework.boot.loader.launch.JarLauncher' }
$mainClass = $mainClass.Trim()
Write-Host "main class: $mainClass"

$modules = $FixedModules
$libs = (Join-Path $unpacked 'BOOT-INF/lib') + '/*'
$previous = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$jdepsErr = Join-Path $build 'jdeps.err.txt'
$detected = & (Join-Path $jdk 'bin/jdeps.exe') --ignore-missing-deps --multi-release 21 --print-module-deps `
    --recursive --class-path $libs (Join-Path $unpacked 'BOOT-INF/classes') 2>$jdepsErr
$jdepsCode = $LASTEXITCODE
$ErrorActionPreference = $previous
if ($jdepsCode -eq 0 -and $detected) {
    $modules = ((@($detected) -join ',') + ',' + $FixedModules)
    Write-Host "jdeps modules: $(@($detected) -join ',')"
} else {
    Write-Warning "jdeps failed (exit $jdepsCode); using the fixed module list only. First lines of $jdepsErr :"
    Get-Content $jdepsErr -TotalCount 5 | ForEach-Object { Write-Host "   $_" }
}
$modules = ($modules -split ',' | Where-Object { $_ } | Sort-Object -Unique) -join ','

$runtime = Join-Path $build 'runtime'
if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
Invoke-Tool (Join-Path $jdk 'bin/jlink.exe') @('--strip-debug', '--no-header-files', '--no-man-pages',
    '--compress', 'zip-6', '--include-locales=en,pt', '--generate-cds-archive',
    '--add-modules', $modules, '--output', $runtime)

# --- 3. jpackage ------------------------------------------------------------------
function New-AppImage([string]$Name, [string]$InputDir) {
    $dest = Join-Path $out $Name
    if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
    New-Item -ItemType Directory -Force $out | Out-Null
    # JVM flags for a single-user local process, tuned for startup time and
    # footprint rather than peak throughput: serial GC, C1 only, no perf-data
    # mapping and bounded metaspace / code cache / heap slack.  Global lazy
    # initialization is deliberately not used: the @Scheduled beans must start.
    $jvmOptions = @('-Dspring.profiles.active=desktop', '-Xmx384m',
        '-XX:+UseSerialGC', '-XX:TieredStopAtLevel=1', '-XX:-UsePerfData',
        '-XX:MaxMetaspaceSize=192m', '-XX:ReservedCodeCacheSize=64m',
        '-XX:MinHeapFreeRatio=10', '-XX:MaxHeapFreeRatio=30')
    $javaOptionArgs = @($jvmOptions | ForEach-Object { '--java-options'; $_ })
    Invoke-Tool (Join-Path $jdk 'bin/jpackage.exe') (@('--type', 'app-image', '--name', $Name,
        '--input', $InputDir, '--main-jar', 'finora-api.jar', '--main-class', $mainClass,
        '--runtime-image', $runtime, '--win-console') + $javaOptionArgs + @('--dest', $out))
    if (-not (Test-Path (Join-Path $dest "$Name.exe"))) { Fail "$Name.exe was not produced" }
    $mb = [math]::Round((Get-ChildItem $dest -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
    Write-Host "APP-IMAGE OK $dest $mb MB"
}

$inputV1 = Join-Path $build 'input'
Reset-Dir $inputV1
Copy-Item $jar.FullName (Join-Path $inputV1 'finora-api.jar')
New-AppImage 'FinoraApi' $inputV1

if ($extraFiles.Count -gt 0) {
    $inputV2 = Join-Path $build 'input-v2'
    Reset-Dir $inputV2
    $v2Jar = Join-Path $inputV2 'finora-api.jar'
    Copy-Item $jar.FullName $v2Jar
    $extra = Join-Path $build 'extra'
    $target = Join-Path $extra 'BOOT-INF/classes/db/migration'
    Reset-Dir $extra
    New-Item -ItemType Directory -Force $target | Out-Null
    $extraFiles | Copy-Item -Destination $target
    # `jar --update` keeps the stored (uncompressed) nested jars untouched.
    Invoke-Tool (Join-Path $jdk 'bin/jar.exe') @('--update', '--file', $v2Jar, '-C', $extra, 'BOOT-INF/classes/db/migration')
    New-AppImage 'FinoraApiV2' $inputV2
}
exit 0
