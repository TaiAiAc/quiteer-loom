# 一键安装 Quiteer Loom 的 Rust 原生 shadow-check CLI（Windows PowerShell）
# 支持环境变量：$env:SHADOW_AUTO_SETUP="1" 安装后自动配置本机 AI 工具；$env:SHADOW_AUTO_UI="1" 自动拉起界面

$ErrorActionPreference = "Stop"
$Repo = if ($env:SHADOW_REPO) { $env:SHADOW_REPO } else { "TaiAiAc/quiteer-loom" }
$InstallDir = if ($env:SHADOW_INSTALL_DIR) { $env:SHADOW_INSTALL_DIR } else { Join-Path $HOME ".quiteer-loom\bin" }
$Asset = "shadow-check-windows-x64.zip"
$Url = "https://github.com/$Repo/releases/latest/download/$Asset"

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("quiteer-loom-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
  $ZipPath = Join-Path $TmpDir $Asset
  Write-Host "正在从 GitHub Releases 下载 $Asset ..."
  Invoke-WebRequest -Uri $Url -OutFile $ZipPath
  Expand-Archive -Path $ZipPath -DestinationPath $TmpDir -Force

  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  $TargetBin = Join-Path $InstallDir "shadow-check.exe"
  Move-Item -Force (Join-Path $TmpDir "shadow-check.exe") $TargetBin

  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($UserPath -notlike "*$InstallDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
    Write-Host "已将 $InstallDir 写入当前用户 PATH（重新打开终端生效）"
  }
  Write-Host "安装完成: $TargetBin"

  if ($env:SHADOW_AUTO_SETUP -eq "1") {
    & $TargetBin setup all --project (Get-Location).Path
  }
  if ($env:SHADOW_AUTO_UI -eq "1") {
    & $TargetBin ui --project (Get-Location).Path
  }
} finally {
  Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
