# Start Inuwa Membership Group Community Platform locally on http://localhost:8080
$ErrorActionPreference = "Stop"
$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# Ensure MariaDB service is running if installed
$svc = Get-Service -Name "MariaDB*","MySQL*" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($svc -and $svc.Status -ne "Running") {
    Write-Host "Starting database service ($($svc.Name))..." -ForegroundColor Yellow
    Start-Service $svc.Name
}

# Locate php.exe
$php = (Get-Command php -ErrorAction SilentlyContinue).Source
if (-not $php) {
    $candidates = @(
        "C:\tools\php\php.exe",
        "C:\tools\php83\php.exe",
        "C:\Program Files\PHP\php.exe",
        "C:\xampp\php\php.exe"
    ) + (Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter "php.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    $php = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}

if (-not $php) {
    Write-Error "PHP executable not found. Please install PHP 8.2+."
}

Write-Host "Starting Inuwa Membership Group Portal at http://localhost:8080" -ForegroundColor Green
Write-Host "Admin Portal: http://localhost:8080/admin.html" -ForegroundColor Cyan
Set-Location $projectDir
& $php -S localhost:8080
