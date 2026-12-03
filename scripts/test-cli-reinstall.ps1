# Exercise the real Windows installer with an offline, disposable archive.
$ErrorActionPreference = 'Stop'
$Installer = Join-Path $PSScriptRoot 'install-cli.ps1'
$Root = Join-Path ([IO.Path]::GetTempPath()) ('loom-reinstall-' + [guid]::NewGuid().ToString('N'))
$Payload = Join-Path $Root 'payload'
$Revision = 'quiteer-loom-runtime/revision/toolchain'
$Zip = Join-Path $Root 'fixture.zip'
$env:SHADOW_INSTALL_DIR = Join-Path $Root 'installed cli'
$SavedPath = [Environment]::GetEnvironmentVariable('Path','User')
function Invoke-WebRequest($Uri, $OutFile) { Copy-Item -LiteralPath $Zip -Destination $OutFile }
try {
  foreach ($Name in @('shadow-check.exe', "$Revision/dist/cli/daemon-cli.js", "$Revision/dist/mcp/server.js", "$Revision/node_modules/sample/index.js")) {
    $File = Join-Path $Payload $Name
    New-Item -ItemType Directory -Path (Split-Path $File) -Force | Out-Null
    Set-Content -LiteralPath $File -Value $Name
  }
  Compress-Archive -Path "$Payload/*" -DestinationPath $Zip
  & $Installer
  foreach ($Entry in @('dist/cli/daemon-cli.js','node_modules/sample/index.js')) {
    $Target = Join-Path $env:SHADOW_INSTALL_DIR "$Revision/$Entry"
    Remove-Item -LiteralPath $Target
    & $Installer
    if ((Get-FileHash -LiteralPath $Target).Hash -ne (Get-FileHash -LiteralPath (Join-Path $Payload "$Revision/$Entry")).Hash) { throw "重装未恢复 $Entry" }
  }
} finally {
  [Environment]::SetEnvironmentVariable('Path',$SavedPath,'User')
  Remove-Item -LiteralPath $Root -Recurse -Force
}
