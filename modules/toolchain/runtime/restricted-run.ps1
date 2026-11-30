# Windows PowerShell 5.1. The restricting SID grants writes only in this run's directory.
param([Parameter(Mandatory=$true)][string]$Run)
$ErrorActionPreference = 'Stop'
$settings = Get-Content -LiteralPath (Join-Path $Run 'launch.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$bytes = [guid]::NewGuid().ToByteArray()
$parts = @(0,4,8,12 | ForEach-Object { [BitConverter]::ToUInt32($bytes, $_) })
$sid = New-Object Security.Principal.SecurityIdentifier ("S-1-5-21-" + ($parts -join '-'))
$acl = Get-Acl -LiteralPath $Run
$rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $Run -AclObject $acl
# Create the dependency junction after ACL propagation. The host ACL must stay untouched.
New-Item -ItemType Junction -Path (Join-Path $Run 'node_modules') -Target $settings.dependencies | Out-Null
$env:TEMP = $Run
$env:TMP = $Run
Add-Type -Path (Join-Path $PSScriptRoot 'RestrictedProcess.cs')
exit [RestrictedProcess]::Run($settings.node, $settings.commandLine, $settings.cwd, $sid.Value)
