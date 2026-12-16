# BitCadence Desktop Preview 4 — how to use it

This wiki is the user guide for **BitCadence Desktop** at commit `20912254cbac00d082425fc9f02b9170108bdba0` (`feat/agent-workspace`). It describes the Windows Tauri app, not the older `docs/wiki` console site.

**One next action:** open the desktop, pick a trusted folder on Workspaces, launch one installed agent, and confirm the Windows dialog.

## Is this Windows box on Preview 4?

| Check | What you should see |
| --- | --- |
| Product | Window title **BitCadence Desktop** |
| App version in `tauri.conf.json` | `0.1.0` (unsigned preview identity; the product line is still 0.6.x) |
| Workspaces | First screen on a fresh launch (no hash) |
| Commands | **Commands** in the top bar. Outside a terminal: **Ctrl+K**. Inside a terminal: **Ctrl+Shift+P** (default) |
| Shortcuts | **Shortcuts** button. First seven bindings are customizable. Duplicate keys are blocked |
| Layouts | **Layouts** saves tab IDs for *this* project. Restore never starts or stops processes |
| Split panes | **Split with**, **Ctrl+Shift+J / L** (defaults). Arrow-key pane switch is **off** until you enable it |

If Workspaces is missing, you are in the web console (`/console`), not the desktop.

## Quick start

1. [Install, first run, and unsigned-preview limits](unsigned-preview.md)
2. [Open a project and launch an agent](quick-start.md)
3. [Commands and keyboard](commands-and-shortcuts.md)

## Task pages

| I want to… | Page |
| --- | --- |
| Use Workspaces, tabs, splits, Detach, Stop | [Workspaces](workspaces.md) |
| See every session | [Agents](agents.md) |
| Save or restore a named view | [Layouts](layouts.md) |
| Review Git in the current folder | [Changes (Git)](git-changes.md) |
| Check runtime, gateway, CLIs | [Connections](connections.md) |
| See what needs me | [Now](now.md) |
| Browse the job board | [Jobs](jobs.md) |
| Handle approval gates | [Approvals](approvals.md) |
| Read the event feed | [Activity](activity.md) |
| See recent decisions | [Governance](governance.md) |
| Read portfolio / helpers / schedules | [Portfolio, Helpers, Schedules](portfolio-helpers-schedules.md) |
| Review local plugins | [Plugins](plugins.md) |
| Stop or maintain the runtime | [Machine](machine.md) |
| Use herdr | [Cockpit](cockpit.md) |
| Theme, tray, Windows notifications, deep links | [Settings](settings.md) |
| In-app Alerts | [Notifications](notifications.md) |
| Fleet workers vs local terminals | [Fleet](fleet.md) |
| Desktop vs web, missing screens | [Desktop vs web](desktop-vs-web.md) |
| Something broke | [Troubleshooting](troubleshooting.md) |

## Coverage

[Coverage checklist](coverage.md) maps every nav entry, command, control, and default shortcut to a page.

## What this wiki does not replace

- `docs/wiki/` — console / CLI how-to (left unchanged)
- `desktop/README.md` — builder and security notes
- Native approvals of *gateway jobs* — desktop identity is **read-only**; use `/console` or `/console-legacy`
