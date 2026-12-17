# Run manually from Windows PowerShell. No scheduled jobs or remote access.
[CmdletBinding()]
param(
    [int]$Year,
    [ValidateSet(1,2)][int]$Semester,
    [switch]$Preview,
    [switch]$Rollback,
    [switch]$NoRestart,
    [string]$Snapshot,
    [string]$Activate
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root '.venv\Scripts\python.exe'
$builder = Join-Path $root '.venv-gpu\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $builder)) { $builder = $runtime }
if ([bool]$Year -ne [bool]$Semester) { throw 'Supply both -Year and -Semester.' }
if (($Rollback -and $Activate) -or (($Rollback -or $Activate) -and ($Preview -or $Year -or $Snapshot))) {
    throw 'Choose either rollback, activation, preview or update.'
}
$arguments = @('-X','utf8','-u',(Join-Path $PSScriptRoot 'update_semester.py'))
if ($Rollback) { $arguments += '--rollback' }
elseif ($Activate) { $arguments += @('--activate',$Activate) }
elseif ($Year) { $arguments += @('--year',$Year,'--semester',$Semester) }
else { $arguments += '--refresh' }
if ($Preview) { $arguments += '--preview' }
if ($Snapshot) { $arguments += @('--snapshot', $Snapshot) }

& $builder @arguments
if ($LASTEXITCODE -ne 0) { throw 'Build failed. Check the errors above.' }
if ($Preview -or $NoRestart -or -not (Test-Path -LiteralPath (Join-Path $root 'data\artifacts\current.json'))) { return }
$state = Get-Content -LiteralPath (Join-Path $root 'data\artifacts\current.json') -Raw | ConvertFrom-Json
$base = 'http://127.0.0.1:8080'
$listener = Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue
if (-not $listener) { Write-Output 'No local API running. The next start will load the selected release.'; return }
if (@($listener).Count -ne 1 -or $listener.LocalAddress -ne '127.0.0.1') { throw 'Unrecognized listener. Restart the API manually.' }
$active = Invoke-RestMethod "$base/api/v1/catalog/manifest" -TimeoutSec 15
if ($active.bundle_id -eq $state.active) { Write-Output 'Already up to date.'; return }
$process = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
$parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.ParentProcessId)"
if (($process.ExecutablePath -ne $runtime -and $parent.ExecutablePath -ne $runtime) -or
    $process.CommandLine -notmatch '\s-m\s+uvicorn\s+fju_outline\.web:app\s+--host\s+127\.0\.0\.1\s+--port\s+8080\s*$') {
    throw 'This listener was not started by the standard project command. Restart it manually.'
}
$oldOffline = $env:HF_HUB_OFFLINE
$oldDir = $env:FJU_RECOMMENDER_ARTIFACTS_DIR
try {
    $env:HF_HUB_OFFLINE = '1'
    $env:FJU_RECOMMENDER_ARTIFACTS_DIR = 'data/artifacts/current.json'
    $log = Join-Path $root "logs\semester-$($state.active)-$(Get-Date -Format yyyyMMddHHmmss)"
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $log)
    Stop-Process -Id $process.ProcessId
    Wait-Process -Id $process.ProcessId -Timeout 15 -ErrorAction SilentlyContinue
    $server = Start-Process -WindowStyle Hidden -FilePath $runtime -WorkingDirectory $root -PassThru -ArgumentList @(
        '-m','uvicorn','fju_outline.web:app','--host','127.0.0.1','--port','8080'
    ) -RedirectStandardOutput "$log.out.log" -RedirectStandardError "$log.err.log"
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep -Seconds 2
        if ($server.HasExited) { break }
        try {
            $ready = Invoke-RestMethod "$base/health/ready" -TimeoutSec 3
            $loaded = Invoke-RestMethod "$base/api/v1/catalog/manifest" -TimeoutSec 3
        } catch { continue }
        if ($ready.weekly_scores_enabled -and $loaded.bundle_id -eq $state.active) {
            Write-Output "Ready: $($state.year)-$($state.semester), $($ready.course_count) courses. Reload your browser."
            return
        }
    }
    throw "Startup check failed. See $log.err.log and restore the previous release if needed."
} finally {
    $env:HF_HUB_OFFLINE = $oldOffline
    $env:FJU_RECOMMENDER_ARTIFACTS_DIR = $oldDir
}
