param([Parameter(Mandatory=$true)][ValidateSet('protect','unprotect')][string]$Operation)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$entropy = [Text.Encoding]::UTF8.GetBytes('Health View publisher v1')
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$value = [Console]::In.ReadToEnd()
if ($Operation -eq 'protect') {
  $result = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value),$entropy,$scope)
  [Console]::Write([Convert]::ToBase64String($result))
} else {
  $result = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value),$entropy,$scope)
  [Console]::Write([Text.Encoding]::UTF8.GetString($result))
}
