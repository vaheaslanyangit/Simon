# Postiz watchdog: makes Postiz come up cleanly after every Windows start, and keeps it up.
#
# Runs from the scheduled task "Postiz Watchdog" at sign-in and every 5 minutes after.
# Log: %LOCALAPPDATA%\PostizWatchdog\watchdog.log
#
# What it does, in order:
#  1. Waits for the Docker engine (Docker Desktop starts at sign-in).
#  2. Starts any stopped Postiz container with `docker start`. It never recreates a
#     container: the fixes in docs/patches live inside the postiz container and a new
#     container would start without them.
#  3. Waits for Temporal (localhost:7233). Temporal often crash-loops for a few minutes
#     while its database and Elasticsearch come up.
#  4. Checks the three Postiz parts inside the container and restarts only the one that
#     is stuck (pm2 restart). The usual failure after a boot: the backend starts while
#     Temporal is still setting up, hangs, and never opens port 3000, so the page loads
#     but nothing in it does.
#  5. If a part is still down after three restarts, restarts the whole postiz container
#     (docker restart keeps its files, so the fixes stay).

$ErrorActionPreference = 'Continue'

$logDir = Join-Path $env:LOCALAPPDATA 'PostizWatchdog'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'watchdog.log'
if ((Test-Path $log) -and ((Get-Item $log).Length -gt 1MB)) {
    $tail = Get-Content $log -Tail 2000
    Set-Content -Path $log -Value $tail
}
function Write-Log([string]$m) {
    Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $m)
}

# One run at a time.
$mutex = New-Object System.Threading.Mutex($false, 'Local\PostizWatchdog')
if (-not $mutex.WaitOne(0)) { exit 0 }

$docker = (Get-Command docker -ErrorAction SilentlyContinue).Source
if (-not $docker) { $docker = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' }

function Invoke-Docker {
    $out = & $docker @args 2>$null
    return ,@($LASTEXITCODE, ($out -join "`n"))
}

function Test-Tcp([string]$hostName, [int]$port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $c.BeginConnect($hostName, $port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(3000) -and $c.Connected) { return $true }
        return $false
    } catch { return $false } finally { $c.Close() }
}

function Get-HttpCode([string]$url) {
    try {
        $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 15 -MaximumRedirection 0 -ErrorAction Stop
        return [int]$r.StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    }
}

# Backend: /api/user/self answers 401 (signed out) or 200; 502 or no answer = stuck.
function Test-Backend  { $c = Get-HttpCode 'http://localhost:4007/api/user/self'; return ($c -eq 200 -or $c -eq 401 -or $c -eq 403) }
# Frontend: the sign-in page answers 200.
function Test-Frontend { return ((Get-HttpCode 'http://localhost:4007/auth') -eq 200) }
# Orchestrator (publishes scheduled posts): its health port 3002 inside the container.
function Test-Orchestrator {
    $r = Invoke-Docker exec postiz sh -c "ss -ltn 2>/dev/null | grep -q ':3002 ' && echo up"
    return ($r[1] -match 'up')
}

function Get-UptimeSeconds([string]$name) {
    $r = Invoke-Docker inspect -f '{{.State.StartedAt}}' $name
    if ($r[0] -ne 0) { return 0 }
    try { return ((Get-Date).ToUniversalTime() - [datetime]::Parse($r[1]).ToUniversalTime()).TotalSeconds } catch { return 0 }
}

function Wait-For([scriptblock]$test, [int]$seconds) {
    $end = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $end) {
        if (& $test) { return $true }
        Start-Sleep -Seconds 5
    }
    return (& $test)
}

try {
    # 1. Docker engine, up to 10 minutes.
    $end = (Get-Date).AddMinutes(10)
    while ($true) {
        $r = Invoke-Docker info --format '{{.ServerVersion}}'
        if ($r[0] -eq 0) { break }
        if ((Get-Date) -gt $end) { Write-Log 'Docker engine not available after 10 minutes; giving up this run'; exit 1 }
        Start-Sleep -Seconds 10
    }

    # 2. Containers, in dependency order. docker start only; never recreate.
    foreach ($c in 'postiz-postgres', 'postiz-redis', 'temporal-postgresql', 'temporal-elasticsearch', 'temporal', 'postiz') {
        $r = Invoke-Docker inspect -f '{{.State.Status}}' $c
        if ($r[0] -ne 0) { Write-Log "container $c not found"; continue }
        if ($r[1].Trim() -ne 'running') {
            Write-Log "starting $c (was $($r[1].Trim()))"
            Invoke-Docker start $c | Out-Null
        }
    }

    # 3. Temporal, up to 8 minutes.
    if (-not (Wait-For { Test-Tcp 'localhost' 7233 } 480)) {
        Write-Log 'Temporal not answering on 7233 after 8 minutes; restarting the temporal container'
        Invoke-Docker restart temporal | Out-Null
        if (-not (Wait-For { Test-Tcp 'localhost' 7233 } 300)) { Write-Log 'Temporal still down; will try again next run'; exit 1 }
    }

    # 4. Give a freshly started postiz container time to boot before judging it.
    $up = Get-UptimeSeconds 'postiz'
    if ($up -lt 120) { Start-Sleep -Seconds ([int](120 - $up)) }

    $parts = @(
        @{ Name = 'backend';      Test = ${function:Test-Backend};      Wait = 90 },
        @{ Name = 'frontend';     Test = ${function:Test-Frontend};     Wait = 90 },
        @{ Name = 'orchestrator'; Test = ${function:Test-Orchestrator}; Wait = 120 }
    )

    $allOk = $true
    foreach ($p in $parts) {
        if (& $p.Test) { continue }
        $fixed = $false
        for ($i = 1; $i -le 3; $i++) {
            Write-Log "$($p.Name) not answering; pm2 restart $($p.Name) (attempt $i)"
            Invoke-Docker exec postiz pm2 restart $p.Name | Out-Null
            if (Wait-For $p.Test $p.Wait) { Write-Log "$($p.Name) answering again"; $fixed = $true; break }
        }
        if (-not $fixed) { $allOk = $false }
    }

    # 5. Last resort: restart the whole container (keeps its files, so the fixes stay).
    if (-not $allOk) {
        Write-Log 'a part is still down after three restarts; restarting the postiz container'
        Invoke-Docker restart postiz | Out-Null
        Start-Sleep -Seconds 120
        foreach ($p in $parts) {
            if (-not (Wait-For $p.Test $p.Wait)) {
                Write-Log "$($p.Name) still down after a container restart; pm2 restart $($p.Name)"
                Invoke-Docker exec postiz pm2 restart $p.Name | Out-Null
            }
        }
        if ((Test-Backend) -and (Test-Frontend)) { Write-Log 'Postiz answering after container restart' }
        else { Write-Log 'Postiz still not answering; will try again next run' }
    }
}
finally {
    $mutex.ReleaseMutex()
}
