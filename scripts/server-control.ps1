param([Parameter(Mandatory = $true)][ValidateSet('Start', 'Stop')][string]$Action, [switch]$OpenBrowser)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$serverPath = Join-Path $projectRoot 'server\desktop.js'
$legacyServerPath = Join-Path $projectRoot 'server\index.js'
$bundledNode = Join-Path $projectRoot 'runtime\node.exe'
$installed = Test-Path -LiteralPath $bundledNode -PathType Leaf
$dataDirectory = if ($env:MMS_DATA_DIR) { $env:MMS_DATA_DIR } elseif ($installed) { Join-Path $env:LOCALAPPDATA 'MMS\data' } else { Join-Path $projectRoot 'data' }
if (-not [IO.Path]::IsPathRooted($dataDirectory)) { $dataDirectory = Join-Path $projectRoot $dataDirectory }
$dataDirectory = [IO.Path]::GetFullPath($dataDirectory)
$statePath = Join-Path $dataDirectory 'server-process.json'
$stdoutPath = Join-Path $dataDirectory 'server.stdout.log'
$stderrPath = Join-Path $dataDirectory 'server.stderr.log'

function Get-ManagedServer {
    if (-not (Test-Path -LiteralPath $statePath)) { return $null }
    try {
        $record = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
        $running = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
        if (-not $running -or $record.scriptPath -notin @($serverPath, $legacyServerPath)) { return $null }
        if ($running.StartTime.ToUniversalTime().Ticks.ToString() -ne $record.startedAt) { return $null }
        $details = Get-CimInstance Win32_Process -Filter "ProcessId = $($running.Id)"
        $scriptArgument = '(?:^|\s)"?' + [regex]::Escape($record.scriptPath) + '"?(?:\s|$)'
        if ($details.CommandLine -notmatch $scriptArgument) { return $null }
        return [pscustomobject]@{ Process = $running; Port = $record.port }
    } catch { return $null }
}

# One server per project. Serialize clicks so they cannot overwrite its PID record.
$hash = [Security.Cryptography.SHA256]::Create()
try { $key = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($projectRoot.ToLowerInvariant()))).Replace('-', '') }
finally { $hash.Dispose() }
$mutex = [Threading.Mutex]::new($false, "Local\MMS-$key")
$locked = $false
$startedProcess = $null
try {
    try { $locked = $mutex.WaitOne(30000) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Another server start or stop is still running. Try again shortly.' }
    $managed = Get-ManagedServer
    if ($Action -eq 'Stop') {
        if ($managed) {
            # Include this server's Chrome children; never terminate by port or image name.
            & taskkill.exe /PID $managed.Process.Id /T /F
            if ($LASTEXITCODE -ne 0 -and (Get-ManagedServer)) { throw 'Could not stop the MMS server.' }
            $managed.Process.WaitForExit(5000) | Out-Null
            Write-Host '[MMS] Server stopped.'
        } else { Write-Host '[MMS] Server is already stopped.' }
        if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath }
    } elseif ($managed) {
        Write-Host "[MMS] Server is already running at http://127.0.0.1:$($managed.Port)"
        if ($OpenBrowser) { Start-Process "http://127.0.0.1:$($managed.Port)" }
    } else {
        $config = Get-Content -LiteralPath (Join-Path $projectRoot 'server\config.json') -Raw | ConvertFrom-Json
        $serverPort = if ($env:PORT) { [int]$env:PORT } else { [int]$config.port }
        if ($serverPort -lt 1 -or $serverPort -gt 65535) { throw 'PORT must be an integer from 1 to 65535.' }
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $serverPort)
        try { $listener.Start() }
        catch { throw "Port $serverPort is already in use. Change server/config.json or set PORT." }
        finally { $listener.Stop() }
        if ($installed) {
            $nodePath = $bundledNode
        } else {
            $nodePath = (Get-Command node.exe -ErrorAction Stop).Source
            $npmPath = (Get-Command npm.cmd -ErrorAction Stop).Source
            Push-Location -LiteralPath $projectRoot
            try {
                if (-not (Test-Path -LiteralPath 'node_modules')) {
                    & $npmPath ci
                    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
                }
                & $npmPath run build
                if ($LASTEXITCODE -ne 0) { throw 'Build failed. The server was not started.' }
            } finally { Pop-Location }
        }
        New-Item -ItemType Directory -Path $dataDirectory -Force | Out-Null
        if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath }
        # Detach without inheriting the launcher's console or pipe handles.
        $serverProcessId = & $nodePath (Join-Path $PSScriptRoot 'launch-server.mjs') $dataDirectory
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the background server process.' }
        $startedProcess = Get-Process -Id ([int]$serverProcessId)
        $startedAt = $startedProcess.StartTime.ToUniversalTime().Ticks.ToString()
        $record = @{ pid = $startedProcess.Id; startedAt = $startedAt; scriptPath = $serverPath; port = $serverPort } | ConvertTo-Json
        [IO.File]::WriteAllText($statePath, $record, [Text.UTF8Encoding]::new($false))
        $url = "http://127.0.0.1:$serverPort"
        $ready = $false
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while ($timer.Elapsed.TotalSeconds -lt 180) {
            $startedProcess.Refresh()
            if ($startedProcess.HasExited) { throw ('Server exited during startup. ' + (Get-Content -LiteralPath $stderrPath -Raw)) }
            if ((Get-Content -LiteralPath $stdoutPath -Raw) -like "*MMS ready at $url*") {
                try {
                    $response = Invoke-WebRequest -UseBasicParsing -Uri "$url/api/state" -TimeoutSec 1
                    if ($response.StatusCode -eq 200) { $ready = $true; break }
                } catch { }
            }
            Start-Sleep -Milliseconds 100
        }
        if (-not $ready) { throw "Server startup timed out. See $stderrPath" }
        $startedProcess = $null
        Write-Host "[MMS] Server started at $url"
        Write-Host "[MMS] Logs: $stdoutPath and $stderrPath"
        if ($OpenBrowser) { Start-Process $url }
    }
} catch {
    if ($startedProcess) {
        if (-not $startedProcess.HasExited) { & taskkill.exe /PID $startedProcess.Id /T /F | Out-Null }
        if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath }
    }
    Write-Host "[MMS] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
