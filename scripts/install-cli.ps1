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
  $Runtime = Join-Path $TmpDir "quiteer-loom-runtime"
  if (Test-Path $Runtime) {
    $Parent = Join-Path $InstallDir "quiteer-loom-runtime"
    New-Item -ItemType Directory -Force -Path $Parent | Out-Null
    foreach ($Build in Get-ChildItem -Directory $Runtime) {
      foreach ($Entry in @("dist/cli/daemon-cli.js", "dist/mcp/server.js")) {
        if (!(Test-Path (Join-Path $Build.FullName "toolchain/$Entry"))) { throw "CLI 运行时不完整: $Entry" }
      }
      $Destination = Join-Path $Parent $Build.Name
      if (Test-Path $Destination) {
        # Never publish through a junction or symlink in a damaged installation.
        $Links = @(Get-Item -LiteralPath $Destination) + @(Get-ChildItem -LiteralPath $Destination -Recurse -Attributes ReparsePoint -Force)
        foreach ($Item in $Links) {
          if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "运行时包含链接，请检查: $($Item.FullName)" }
        }
        # Repair in place without replacing a healthy node.exe that may be running.
        foreach ($File in Get-ChildItem -LiteralPath $Build.FullName -Recurse -File -Force) {
          $Relative = $File.FullName.Substring($Build.FullName.Length + 1)
          $Target = Join-Path $Destination $Relative
          if (Test-Path -LiteralPath $Target -PathType Leaf) {
            if ((Get-Item -LiteralPath $Target).Length -eq $File.Length) { continue }
            throw "已安装的运行时文件与归档不符，请检查: $Target"
          }
          $Directory = Split-Path -Parent $Target
          New-Item -ItemType Directory -Force -Path $Directory | Out-Null
          $TempFile = Join-Path $Directory (".repair-" + [guid]::NewGuid().ToString("N"))
          try {
            [IO.File]::Copy($File.FullName, $TempFile)
            try { [IO.File]::Move($TempFile, $Target) }
            catch {
              if (!(Test-Path -LiteralPath $Target -PathType Leaf) -or
                  (Get-FileHash -LiteralPath $Target).Hash -ne (Get-FileHash -LiteralPath $File.FullName).Hash) { throw }
            }
          } finally {
            if (Test-Path -LiteralPath $TempFile) { Remove-Item -LiteralPath $TempFile -Force }
          }
        }
      } else {
        $Stage = Join-Path $Parent (".install-" + [guid]::NewGuid().ToString("N"))
        try {
          Copy-Item $Build.FullName $Stage -Recurse
          try { [IO.Directory]::Move($Stage, $Destination) }
          catch { if (!(Test-Path -PathType Container $Destination)) { throw } }
        } finally {
          if (Test-Path $Stage) { Remove-Item -Recurse -Force $Stage }
        }
      }
    }
  }
  $TargetBin = Join-Path $InstallDir "shadow-check.exe"
  Move-Item -Force (Join-Path $TmpDir "shadow-check.exe") $TargetBin
  $LoomBin = Join-Path $TmpDir "loom.exe"
  if (Test-Path -LiteralPath $LoomBin -PathType Leaf) {
    Move-Item -Force -LiteralPath $LoomBin -Destination (Join-Path $InstallDir "loom.exe")
  }

  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($UserPath -notlike "*$InstallDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
    Write-Host "已将 $InstallDir 写入当前用户 PATH（重新打开终端生效）"
  }
  Write-Host "安装完成: $TargetBin"

  if ($env:SHADOW_AUTO_SETUP -eq "1") {
    & $TargetBin setup all --project (Get-Location).Path
    if ($LASTEXITCODE -ne 0) { throw "接入失败 (exit $LASTEXITCODE)" }
  } else {
    Write-Host "手动接入可能仍指向旧运行时。请检查现有自定义配置，按需在项目根目录运行 shadow-check setup codex --project . --no-rules，然后重启对应客户端。其他客户端可替换 codex。"
  }
  if ($env:SHADOW_AUTO_UI -eq "1") {
    & $TargetBin ui --project (Get-Location).Path
  }
} finally {
  Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
}
