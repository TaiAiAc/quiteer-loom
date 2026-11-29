# 一键安装 Quiteer Loom 的 Rust 原生 shadow-check CLI（Windows PowerShell）
# 用法：$env:SHADOW_REPO="Quiteer/quiteer-loom"; .\install-cli.ps1

$ErrorActionPreference = "Stop"

$Repo = if ($env:SHADOW_REPO) { $env:SHADOW_REPO } else { "Quiteer/quiteer-loom" }
$InstallDir = if ($env:SHADOW_INSTALL_DIR) { $env:SHADOW_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "quiteer-loom\bin" }
$Asset = "shadow-check-windows-x64.zip"
$Url = "https://github.com/$Repo/releases/latest/download/$Asset"

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("shadow-check-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

try {
    $ZipPath = Join-Path $TempDir $Asset
    Write-Host "正在从 GitHub Releases 下载 $Asset ..."
    Invoke-WebRequest -Uri $Url -OutFile $ZipPath
    Expand-Archive -Path $ZipPath -DestinationPath $TempDir -Force

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Move-Item -Force (Join-Path $TempDir "shadow-check.exe") (Join-Path $InstallDir "shadow-check.exe")

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ($UserPath -notlike "*$InstallDir*") {
        [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
        Write-Host "已自动将 $InstallDir 加入用户 PATH，重开终端后生效。"
    }
    Write-Host "安装完成: $(Join-Path $InstallDir 'shadow-check.exe')"
} finally {
    Remove-Item -Recurse -Force $TempDir -ErrorAction SilentlyContinue
}
