param([Parameter(Mandatory=$true)][ValidateSet('protect','unprotect')][string]$Operation,
      [string]$Purpose = 'Health View publisher v1')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
# The purpose is DPAPI entropy: a file sealed for one purpose cannot be opened as another.
$entropy = [Text.Encoding]::UTF8.GetBytes($Purpose)
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$value = [Console]::In.ReadToEnd()
if ($Operation -eq 'protect') {
  $result = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value),$entropy,$scope)
  [Console]::Write([Convert]::ToBase64String($result))
} else {
  $result = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value),$entropy,$scope)
  [Console]::Write([Text.Encoding]::UTF8.GetString($result))
}
