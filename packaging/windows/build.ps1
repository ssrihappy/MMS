param([string]$MakeNSIS = 'makensis.exe')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$compiler = (Get-Command $MakeNSIS -ErrorAction Stop).Source
$node = (Get-Command node.exe -ErrorAction Stop).Source
if ((& $node -p "process.arch") -ne 'x64') { throw 'Use the x64 Node.js distribution.' }
if ((Get-AuthenticodeSignature $node).Status -ne 'Valid') { throw 'Use a signed Node.js release.' }
$manifest = Get-Content -Raw -Encoding UTF8 (Join-Path $root 'package.json') | ConvertFrom-Json
$packageName = "$($manifest.name)-$($manifest.version).tgz"
$exeName = "MMS-Setup-$($manifest.version)-windows-x64.exe"
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$work = Join-Path $tempRoot ('mms-installer-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $work 'payload'
$utf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Path $payload | Out-Null
try {
    Push-Location -LiteralPath $root
    try { & npm.cmd run release:cli -- $work; if ($LASTEXITCODE) { throw 'CLI packaging failed.' } }
    finally { Pop-Location }

    & tar.exe -xzf (Join-Path $work $packageName) -C $payload --strip-components=1
    if ($LASTEXITCODE) { throw 'Could not extract the production package.' }
    foreach ($dir in 'runtime', 'scripts') { New-Item -ItemType Directory -Path (Join-Path $payload $dir) | Out-Null }
    Copy-Item -LiteralPath $node -Destination (Join-Path $payload 'runtime\node.exe')
    $nodeVersion = & $node --version
    $licenseFile = Join-Path $payload 'runtime\LICENSE.txt'
    Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -OutFile $licenseFile
    if ((Get-Item -LiteralPath $licenseFile).Length -lt 1000) { throw 'Incomplete Node.js license file.' }
    foreach ($name in 'server-control.ps1', 'launch-server.mjs') {
        Copy-Item -LiteralPath (Join-Path $root "scripts\$name") -Destination (Join-Path $payload 'scripts')
    }
    # Remove exactly the installed payload on uninstall, including nested dependencies.
    $commands = New-Object 'Collections.Generic.List[string]'
    foreach ($entry in (Get-ChildItem -LiteralPath $payload -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending)) {
        $relative = $entry.FullName.Substring($payload.Length + 1).Replace('$', '$$')
        $action = if ($entry.PSIsContainer) { 'RMDir' } else { 'Delete' }
        $commands.Add(($action + ' "$INSTDIR\app\' + $relative + '"'))
    }
    $commands.Add('RMDir "$INSTDIR\app"')
    $deleteFile = Join-Path $work 'remove-payload.nsh'
    [IO.File]::WriteAllLines($deleteFile, $commands, $utf8)
    $exe = Join-Path $work $exeName
    & $compiler /V2 /INPUTCHARSET UTF8 "/DVERSION=$($manifest.version)" "/DPAYLOAD=$payload" "/DDELETE_FILES=$deleteFile" "/DOUTPUT=$exe" (Join-Path $PSScriptRoot 'MMS.nsi')
    if ($LASTEXITCODE) { throw 'NSIS compilation failed.' }
    $out = Join-Path $root 'artifacts'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    Copy-Item -LiteralPath $exe,(Join-Path $work $packageName) -Destination $out -Force
    Write-Output (Join-Path $out $exeName)
} finally {
    $target = (Resolve-Path -LiteralPath $work).Path
    if ([IO.Path]::GetDirectoryName($target) -eq $tempRoot -and [IO.Path]::GetFileName($target) -match '^mms-installer-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $target -Recurse -Force
    }
}

