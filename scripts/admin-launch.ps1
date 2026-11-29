$ErrorActionPreference = 'Stop'
try {
    $repoPath = Split-Path -Parent $PSScriptRoot
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    $nodePath = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:ProgramFiles 'nodejs\node.exe' }
    if (-not (Test-Path -LiteralPath $nodePath)) { throw 'Install Node.js 22 or newer, then open Health View Admin again.' }
    $admin = Start-Process -FilePath $nodePath -ArgumentList @(('"' + (Join-Path $PSScriptRoot 'admin.mjs') + '"')) -WorkingDirectory $repoPath -WindowStyle Hidden -PassThru
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $response = Invoke-WebRequest -Uri 'http://127.0.0.1:5189/' -UseBasicParsing -TimeoutSec 1
            if ($response.Content -like '*Health View Admin*') { exit 0 }
        } catch { }
        if ($admin.HasExited -and $admin.ExitCode -ne 0) { throw 'Health View Admin could not start. Another application may be using local port 5189.' }
        Start-Sleep -Milliseconds 300
    }
    throw 'Health View Admin is taking longer than expected to start. Try opening it again.'
} catch {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($_.Exception.Message, 'Health View Admin') | Out-Null
}
