# Offline upgrade only. No processes are started or terminated.
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedSha256,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$InstalledSha256
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Directory).ProviderPath
$target = Join-Path $root 'BitCadence-Overture.exe'
$backup = Join-Path $root ("Overture-" + $InstalledSha256 + ".bak")
$source = (Resolve-Path -LiteralPath $Candidate).ProviderPath
if ((Get-FileHash -LiteralPath $target).Hash -ne $InstalledSha256) { throw 'Installed build changed. Verify its hash.' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $ExpectedSha256) { throw 'Preview digest mismatch.' }
if ($ExpectedSha256 -eq $InstalledSha256) { throw 'Build already installed.' }
if (Test-Path -LiteralPath $backup) { throw 'Preserve the previous backup before upgrading.' }
function Assert-OvertureIdle {
    if (Get-Process -Name 'BitCadence-Overture','bitcadence-desktop' -ErrorAction SilentlyContinue) {
        throw 'Overture or its workspace host is running. No installation while sessions are open.'
    }
}
Assert-OvertureIdle
if ($PSCmdlet.ShouldProcess($target, 'Replace idle Overture executable and save the current build')) {
    $temporary = Join-Path $root ([IO.Path]::GetRandomFileName())
    [IO.File]::Copy($source, $temporary, $false)
    try {
        if ((Get-FileHash -LiteralPath $temporary).Hash -ne $ExpectedSha256) { throw 'Staged digest mismatch.' }
        Assert-OvertureIdle
        [IO.File]::Replace($temporary, $target, $backup)
        if ((Get-FileHash -LiteralPath $target).Hash -ne $ExpectedSha256) { throw "Verify installation. Backup at $backup" }
        Write-Output "Installed and verified. Backup at $backup"
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
    }
}
