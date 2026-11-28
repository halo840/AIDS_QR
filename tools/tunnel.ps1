$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$exe = Join-Path $root 'cloudflared.exe'
$urlFile = Join-Path $root 'data\public-url.txt'
if (Test-Path $urlFile) { Remove-Item $urlFile -Force -ErrorAction SilentlyContinue }

Write-Host ''
Write-Host '  Starting Cloudflare quick tunnel -> http://127.0.0.1:8080' -ForegroundColor Cyan
Write-Host '  Waiting for the public URL, usually 5-15 seconds ...' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  NOTE: some campus / office networks block outbound port 7844.' -ForegroundColor Yellow
Write-Host '        If it keeps retrying forever, this network cannot do tunnels.' -ForegroundColor Yellow
Write-Host '        Use the Render deployment instead - see 部署到公网.md' -ForegroundColor Yellow
Write-Host ''

& $exe tunnel --url http://127.0.0.1:8080 --no-autoupdate 2>&1 | ForEach-Object {
    $line = [string]$_
    Write-Host $line
    if (-not (Test-Path $urlFile) -and $line -match '(https://[a-z0-9-]+\.trycloudflare\.com)') {
        $url = $Matches[1]
        New-Item -ItemType Directory -Force -Path (Split-Path $urlFile) | Out-Null
        Set-Content -Path $urlFile -Value $url -Encoding ASCII -NoNewline
        Write-Host ''
        Write-Host ('  PUBLIC URL: ' + $url) -ForegroundColor Green
        Write-Host '  Saved to data\public-url.txt' -ForegroundColor Green
        Write-Host '  The admin page QR will switch to this address automatically.' -ForegroundColor Green
        Write-Host '  Keep this window open during the event.' -ForegroundColor Yellow
        Write-Host ''
    }
}
