# Starts the F1 addon and a public Cloudflare quick tunnel, detached so they
# keep running after this script exits. Prints the public manifest URL.
# Usage:  powershell -ExecutionPolicy Bypass -File start-public.ps1

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
if (-not $root) { $root = (Get-Location).Path }
$dataDir = Join-Path $root 'data'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

# 1. Stop previous instances.
Get-NetTCPConnection -LocalPort 7000 -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800

# 2. Start the tunnel (detached, hidden window).
$tunnelOut = Join-Path $dataDir 'tunnel.log'
$tunnelErr = Join-Path $dataDir 'tunnel.err.log'
Start-Process -FilePath 'cloudflared' `
  -ArgumentList 'tunnel', '--url', 'http://localhost:7000', '--no-autoupdate' `
  -WindowStyle Hidden -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr

# 3. Wait for Cloudflare to hand out the URL.
$url = $null
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Seconds 1
  $hit = Select-String -Path $tunnelOut, $tunnelErr -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($hit) { $url = $hit.Matches[0].Value; break }
}
if (-not $url) {
  Write-Host 'ERROR: tunnel did not start. Check data\tunnel.log and data\tunnel.err.log'
  exit 1
}

# 4. Start the addon server with PUBLIC_URL pointing at the tunnel.
$env:PORT = '7000'
$env:F1_AUTO_START = '1'
$env:PUBLIC_URL = $url
$serverOut = Join-Path $dataDir 'server.log'
$serverErr = Join-Path $dataDir 'server.err.log'
Start-Process -FilePath 'node' -ArgumentList 'src/server.js' -WorkingDirectory $root `
  -WindowStyle Hidden -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr

Set-Content -Path (Join-Path $dataDir 'public-url.txt') -Value $url

Write-Host ''
Write-Host '============================================='
Write-Host " Addon is live:  $url"
Write-Host " Manifest URL:   $url/manifest.json"
Write-Host '============================================='
Write-Host ' Logs: data\server.log, data\tunnel.log'
Write-Host ' Status: ' -NoNewline
Write-Host "$url/status"
Write-Host ''
Write-Host ' NOTE: if this URL is new, re-add the addon in'
Write-Host ' Stremio / AIOStreams with the manifest URL above.'
