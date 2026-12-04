param([string]$InstallerCommand)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# PREINSTALL also runs this script before the private Python exists.
if ($InstallerCommand) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $env:BITCADENCE_BOOTSTRAP_TASK = "BitCadence Runtime $sid"
    $env:BITCADENCE_BOOTSTRAP_DESCRIPTION = "BitCadence managed runtime bootstrap for $sid"
    $env:BITCADENCE_BOOTSTRAP_COMMAND = $InstallerCommand
    $env:BITCADENCE_BOOTSTRAP_XML = ''
    $env:BITCADENCE_BOOTSTRAP_OPERATION = 'preflight'
}
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$root = $service.GetFolder('\')
$name = $env:BITCADENCE_BOOTSTRAP_TASK
$operation = $env:BITCADENCE_BOOTSTRAP_OPERATION
if ($env:BITCADENCE_BOOTSTRAP_XML) {
    $xml = [IO.File]::ReadAllText($env:BITCADENCE_BOOTSTRAP_XML)
    # TASK_CREATE (2) fails on a name collision. TASK_LOGON_INTERACTIVE_TOKEN is 3.
    $task = $root.RegisterTask($name, $xml, 2, $env:BITCADENCE_BOOTSTRAP_SID, $null, 3, $null)
    [Console]::Write($task.Xml)
} else {
    try { $task = $root.GetTask($name) }
    catch [System.IO.FileNotFoundException] { exit 0 }
    $wrongMarker = $task.Definition.RegistrationInfo.Description -cne $env:BITCADENCE_BOOTSTRAP_DESCRIPTION
    $wrongAction = $env:BITCADENCE_BOOTSTRAP_COMMAND -and (
        $task.Definition.Actions.Count -ne 1 -or
        $task.Definition.Actions.Item(1).Type -ne 0 -or
        $task.Definition.Actions.Item(1).Path -ine $env:BITCADENCE_BOOTSTRAP_COMMAND
    )
    if ($operation -eq 'preflight') {
        if ($wrongMarker -or $wrongAction) {
            throw 'The sign-in task belongs to a different BitCadence installation.'
        }
        exit 0
    }
    if ($operation -eq 'status' -and ($wrongMarker -or $wrongAction)) {
        [Console]::Write('{"foreign":true}')
        exit 0
    }
    if ($wrongMarker) {
        throw 'Refusing to operate on a task without the BitCadence bootstrap ownership marker.'
    }
    if ($wrongAction) {
        throw 'This Windows task belongs to a different BitCadence installation.'
    }
    if ($operation -eq 'status') {
        [Console]::Write((@{state = [int]$task.State; last_result = $task.LastTaskResult} | ConvertTo-Json -Compress))
    } elseif ($operation -eq 'start') {
        $null = $task.Run($null)
        [Console]::Write('started')
    } elseif ($operation -eq 'stop') {
        if ($task.State -in 2, 4) { $task.Stop(0) }
    } else {
        if ($task.State -in 2, 4) { $task.Stop(0) }
        $root.DeleteTask($name, 0)
    }
}
