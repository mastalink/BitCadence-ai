param([Parameter(Mandatory)][ValidateSet('muse-via','agy-studio-5','agy-studio-6','agy-studio-7','agy-studio-8','codex-beast','reviewer-beast','chief-beast','grok-beast','claude-code','claude-beast','claude-cio')][string]$Worker)
$ErrorActionPreference='Stop'
if(Test-Path -LiteralPath "$PSScriptRoot\pause"){exit 2}
$env:BITCADENCE_DISPATCH='1'
$env:GIT_TERMINAL_PROMPT='0'
$env:GCM_INTERACTIVE='never'
$bin=Join-Path $HOME '.mco\bin'
Write-Output "BitCadence | $Worker | $([datetime]::Now.ToString('T'))"
Write-Output "Checking assigned work. Follow progress in Jobs."
if($Worker -eq 'muse-via'){
    $config=Get-Content -LiteralPath "$PSScriptRoot\dispatch.json" -Raw|ConvertFrom-Json
    $env:PYTHONHOME=$config.python
    $env:PYTHONPATH="$($config.gateway)\src;$($config.packages)"
    $env:PATH="$($config.python);$env:PATH"
    & "$PSScriptRoot\BitCadence-Muse.exe" -s "$PSScriptRoot\muse_via.py"
}elseif($Worker -like 'agy-studio-*'){
    & "$bin\agy-slot-run.ps1" -Instance $Worker
}else{
    & "$bin\$Worker-run.cmd"
}
$rc=$LASTEXITCODE
Write-Output "$Worker finished (exit $rc). See Jobs for the result."
exit $rc
