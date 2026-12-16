$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$id = $env:BCD_MAINT_ID
$role = $env:BCD_MAINT_ROLE
$name = $env:BCD_MAINT_TASK
$mode = $env:BCD_MAINT_ACTION
$wrapper = $env:BCD_MAINT_WRAPPER
$interval = $env:BCD_MAINT_INTERVAL
if ($name -cne "BitCadence-wake-$role-$id" -or $id -cnotmatch '^[a-z0-9][a-z0-9-]{0,63}$') { throw 'Invalid task selection' }
$pythonw = 'C:\AI\baton\Batoncadence\.venv\Scripts\pythonw.exe'
if (!(Test-Path -LiteralPath $pythonw -PathType Leaf)) { throw 'The local worker interpreter is not installed' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$folder = $service.GetFolder('\')

function Write-WorkerState([string]$state,[string]$message,[string[]]$actions) {
    ConvertTo-Json -InputObject @{state=$state;message=$message;actions=@($actions)} -Compress
}

function Assert-WakerAbsent {
    $pattern = '(?:^|\s)--instance\s+"?' + [regex]::Escape($id) + '"?(?:\s|$)'
    foreach ($proc in Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'") {
        if ($proc.CommandLine -match '\s-m\s+mco\.cli\s+wake\s' -and $proc.CommandLine -match $pattern) {
            throw 'The worker already has a launcher'
        }
    }
}

function Set-RecoveryPolicy($settings) {
    $settings.Hidden = $true
    $settings.MultipleInstances = 2
    $settings.RestartCount = 3
    $settings.RestartInterval = 'PT1M'
    $settings.ExecutionTimeLimit = 'PT0S'
    $settings.AllowDemandStart = $true
    $settings.StopIfGoingOnBatteries = $false
    $settings.DisallowStartIfOnBatteries = $false
}

$task = $null
try { $task = $folder.GetTask("\$name") } catch {
    if ($_.Exception.HResult -ne -2147024894) { throw }
}
if ($null -eq $task) {
    if ($mode -eq 'plan') {
        Write-WorkerState 'missing' 'The enrolled worker needs a Windows sign-in task.' @('setup')
        return
    }
    if ($mode -ne 'setup') { throw 'Task is missing' }
    Assert-WakerAbsent
    $definition = $service.NewTask(0)
    $definition.RegistrationInfo.Description = "BitCadence worker setup for $id"
    $definition.Principal.UserId = $identity.Name
    $definition.Principal.LogonType = 3
    $definition.Principal.RunLevel = 0
    $trigger = $definition.Triggers.Create(9)
    $trigger.UserId = $identity.Name
    Set-RecoveryPolicy $definition.Settings
    $exec = $definition.Actions.Create(0)
    $exec.Path = $pythonw
    $exec.Arguments = '-m mco.cli wake --role {0} --instance {1} --exec "{2}" --min-interval {3}' -f $role,$id,$wrapper,$interval
    $exec.WorkingDirectory = $env:USERPROFILE
    # TASK_CREATE fails if another controller registered the task meanwhile.
    $created = $folder.RegisterTaskDefinition($name,$definition,2,$identity.Name,$null,3,$null)
    if ($created.State -ne 3) { throw 'Worker task setup could not be read back' }
    Write-WorkerState 'ready' 'Sign-in task created. Recover starts it now.' @('recover')
    return
}

if ($task.State -ne 3) {
    if ($mode -ne 'plan') { throw 'The worker task is no longer ready' }
    Write-WorkerState 'held' 'Task Scheduler has this worker running, queued or disabled.' @()
    return
}
$definition = $task.Definition
$owner = $definition.Principal.UserId
$ownerSid = ([Security.Principal.NTAccount]::new($owner)).Translate([Security.Principal.SecurityIdentifier]).Value
$exec = if ($definition.Actions.Count -eq 1) { $definition.Actions.Item(1) }
if ($ownerSid -ne $identity.User.Value -or $definition.Principal.LogonType -ne 3 -or
    $definition.Principal.RunLevel -ne 0 -or $null -eq $exec -or $exec.Type -ne 0 -or $exec.Path -ine $pythonw) {
    if ($mode -ne 'plan') { throw 'Unrecognized task owner or executable' }
    Write-WorkerState 'held' 'This launcher belongs to a different account or worker controller.' @()
    return
}

$arguments = $exec.Arguments.Replace('\','/')
$flags = @{}
$grammar = '\s+--(role|instance|exec|min-interval|repoll-interval)\s+(?:"([^"]+)"|([^\s"]+))'
if ($arguments.StartsWith('-m mco.cli wake ')) {
    $tail = $arguments.Substring(15)
    if ([regex]::Replace($tail,$grammar,'').Trim().Length -eq 0) {
        foreach ($match in [regex]::Matches($tail,$grammar)) {
            $key = $match.Groups[1].Value
            if ($flags.ContainsKey($key)) { throw 'Duplicate worker arguments' }
            $flags[$key] = if ($match.Groups[2].Success) { $match.Groups[2].Value } else { $match.Groups[3].Value }
        }
    }
}
if ($flags['role'] -cne $role -or $flags['instance'] -cne $id -or $flags['exec'] -ine $wrapper.Replace('\','/')) {
    if ($mode -ne 'plan') { throw 'Unexpected worker task arguments' }
    Write-WorkerState 'held' 'The scheduled action differs from the configured worker launcher.' @()
    return
}
$settings = $definition.Settings
$ready = $settings.MultipleInstances -eq 2 -and $settings.Hidden -and $settings.AllowDemandStart -and
    $settings.RestartCount -ge 1 -and $settings.ExecutionTimeLimit -eq 'PT0S'
if ($mode -eq 'plan') {
    if ($ready) { Write-WorkerState 'ready' 'The worker task is ready to start in the background.' @('recover') }
    else { Write-WorkerState 'repair' 'The stopped task needs single-instance and failure recovery settings.' @('repair') }
    return
}
Assert-WakerAbsent
if ($task.State -ne 3) { throw 'Task state changed' }
if ($mode -eq 'repair' -and !$ready) {
    Set-RecoveryPolicy $settings
    # TASK_UPDATE | TASK_IGNORE_REGISTRATION_TRIGGERS avoids starting it during repair.
    $updated = $folder.RegisterTaskDefinition($name,$definition,36,$identity.Name,$null,3,$null)
    if ($updated.State -ne 3 -or $updated.Definition.Settings.MultipleInstances -ne 2 -or !$updated.Definition.Settings.Hidden) {
        throw 'Worker task repair could not be read back'
    }
    Write-WorkerState 'ready' 'Background recovery settings saved.' @('recover')
} elseif ($mode -eq 'recover' -and $ready) {
    $null = $task.Run($null)
    Write-WorkerState 'starting' 'Windows accepted the start request. Watch the process and board heartbeat as it reconnects.' @()
} else {
    throw 'Worker task state changed'
}
