$keyPath = "$env:USERPROFILE\.ssh\id_ed25519"
if (Test-Path $keyPath) { Remove-Item $keyPath, "$keyPath.pub" -Force }
if (Test-Path "$env:TEMP\ssh_input.txt") { Remove-Item "$env:TEMP\ssh_input.txt" -Force }

# Create input file with three newlines (file path, passphrase, confirm)
[System.IO.File]::WriteAllText("$env:TEMP\ssh_input.txt", "`n`n`n", [System.Text.Encoding]::ASCII)

# Run ssh-keygen with input redirected
$proc = Start-Process -FilePath "C:\WINDOWS\System32\OpenSSH\ssh-keygen.exe" `
    -ArgumentList "-t ed25519 -C beamup-deploy -q" `
    -RedirectStandardInput "$env:TEMP\ssh_input.txt" `
    -RedirectStandardOutput "$env:TEMP\ssh_out.txt" `
    -RedirectStandardError "$env:TEMP\ssh_err.txt" `
    -NoNewWindow -PassThru -Wait

Get-Content "$env:TEMP\ssh_out.txt" -ErrorAction SilentlyContinue
Get-Content "$env:TEMP\ssh_err.txt" -ErrorAction SilentlyContinue

# Verify key was created
if (Test-Path "$keyPath.pub") {
    Write-Host "SUCCESS: Key generated at $keyPath"
    Get-Content "$keyPath.pub"
} else {
    Write-Host "FAILED: Key not found"
}