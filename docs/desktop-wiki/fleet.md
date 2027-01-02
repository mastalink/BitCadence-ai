# Fleet vs local terminals

**One next action:** use Workspaces for *your* interactive CLIs. Use Machine + the job board for supervised fleet workers.

## Local interactive (Preview 4)

Codex / Claude / PowerShell launched from Workspaces. Job object isolation. Survives window close. Not the gateway’s worker roster.

## Supervised fleet

Runtime children, Task Scheduler bootstrap, `~/.mco` workers. Visible on [Machine](machine.md) as workers / scheduled tasks. Jobs they pick up appear on [Jobs](jobs.md).

The desktop **never** adopts an existing worker into a tab.

## Gateway enrollment

Read-only agent: jobs, agents, approval-view, events, websocket. No writes. Native job decisions need a **separately scoped operator** enrollment; a read-only enrollment cannot decide.

## Cockpit / herdr

Independent optional view. Not fleet apply. See [Cockpit](cockpit.md).
