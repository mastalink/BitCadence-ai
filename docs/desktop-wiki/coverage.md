# Coverage checklist

Evidence: `desktop/ui/src/route.ts`, `DesktopNav.tsx`, `commands.ts`, `App.tsx`, `Studio.tsx`, `WorkspaceTools.tsx`, `workspaceSettings.ts`, `Settings.tsx`, `FirstRun.tsx`, `copy.ts`, `desktop/README.md` at `546d1f60abced02799e6cd20c834f1f5148d0b5e`.

## Navigation (desktop groups)

| Nav entry | Hash | Wiki |
| --- | --- | --- |
| Workspaces | `#/workspaces` | [workspaces.md](workspaces.md) |
| Agents | `#/agents` | [agents.md](agents.md) |
| Schedules | `#/schedules` | [portfolio-helpers-schedules.md](portfolio-helpers-schedules.md) |
| Connections | `#/connections` | [connections.md](connections.md) |
| Settings | `#/settings` | [settings.md](settings.md) |
| Now | `#/now` | [now.md](now.md) |
| Jobs | `#/jobs` | [jobs.md](jobs.md) |
| Approvals | `#/approvals` | [approvals.md](approvals.md) |
| Activity | `#/activity` | [activity.md](activity.md) |
| Governance | `#/governance` | [governance.md](governance.md) |
| Portfolio | `#/portfolio` | [portfolio-helpers-schedules.md](portfolio-helpers-schedules.md) |
| Helpers | `#/helpers` | [portfolio-helpers-schedules.md](portfolio-helpers-schedules.md) |
| Plugins | `#/plugins` | [plugins.md](plugins.md) |
| Machine | `#/machine` | [machine.md](machine.md) |
| Cockpit | `#/cockpit` | [cockpit.md](cockpit.md) |

Ask and Score Live exist in `PAGES` but are **web-session only**; desktop filters them out. Documented in [desktop-vs-web.md](desktop-vs-web.md).

## Top bar / shell

| Control | Wiki |
| --- | --- |
| Skip to content | Home (a11y); not a feature page |
| Brand | — |
| Needs you | [now.md](now.md), [approvals.md](approvals.md) |
| Commands / Ctrl+K | [commands-and-shortcuts.md](commands-and-shortcuts.md) |
| Alerts | [notifications.md](notifications.md) |
| Status card | [troubleshooting.md](troubleshooting.md) |
| First-run wizard | [quick-start.md](quick-start.md) |
| Tray Open / Approvals / Settings / Quit | [settings.md](settings.md), [notifications.md](notifications.md) |
| Deep links | [settings.md](settings.md) |

## Workspace controls

| Control | Wiki |
| --- | --- |
| Open folder | [workspaces.md](workspaces.md) |
| Recent / Forget | [workspaces.md](workspaces.md) |
| Layouts / Save / Restore / Forget | [layouts.md](layouts.md) |
| Shortcuts / Reset / arrows | [commands-and-shortcuts.md](commands-and-shortcuts.md) |
| New agent / profiles / Check again | [quick-start.md](quick-start.md) |
| Tabs, rename, reorder | [workspaces.md](workspaces.md) |
| Split with | [workspaces.md](workspaces.md) |
| Changes / Refresh / filter | [git-changes.md](git-changes.md) |
| Focus mode | [workspaces.md](workspaces.md) |
| Interrupt / Reconnect / Detach / Stop | [workspaces.md](workspaces.md) |
| Retry (host error) | [workspaces.md](workspaces.md) |
| Ctrl+Shift+P/K/Space/F/J/L/B/1–9/M | [commands-and-shortcuts.md](commands-and-shortcuts.md) |

## App commands

| Command | Wiki |
| --- | --- |
| Go to \<page\> | this table |
| Theme / wording | [settings.md](settings.md) |
| Refresh now | [now.md](now.md) |
| Show notifications | [notifications.md](notifications.md) |
| Open job | [jobs.md](jobs.md) |
| Workspace command extras | [commands-and-shortcuts.md](commands-and-shortcuts.md) |

## Jobs / approvals

| Control | Wiki |
| --- | --- |
| Search, sort, filters, Show more | [jobs.md](jobs.md) |
| Job detail fields | [jobs.md](jobs.md) |
| Approve/Reject/Retry/Cancel | operator-scoped desktop decisions; Cancel on web — [jobs.md](jobs.md), [approvals.md](approvals.md) |
| Pinned queue / Show the next one | [approvals.md](approvals.md) |
| Create job (legacy) | web — [jobs.md](jobs.md) |

## Machine / plugins / cockpit

| Control | Wiki |
| --- | --- |
| Stop / maintenance | [machine.md](machine.md) |
| Workers, logs, tasks, nodes | [machine.md](machine.md) |
| Plugin Approve / Pause / Enable / action | [plugins.md](plugins.md) |
| plugin-owner.toml | [plugins.md](plugins.md) |
| Cockpit terminal / panes / Run a job | [cockpit.md](cockpit.md) |
| Test gateway | [connections.md](connections.md) |

## Gaps (honest)

| Gap | Why |
| --- | --- |
| Pixel screenshots | Not generated this run (no live mutations / GUI capture) |
| Per-plugin third-party views | Closed component set documented; each plugin’s labels are runtime data |
| Exact Windows confirmation wording | Drawn natively from a fresh read; not hardcoded in React |
| Installer click-path | Preview unsigned; see README Install on Windows — not duplicated as a signed GA guide |
| Ask / Score Live / Connect AI / Drumline screens | Not in the desktop nav; pointed to web/legacy |
| `docs/wiki` console pages | Retained alongside these desktop guides |

## Local link validation

Run from `docs/desktop-wiki`: every `(*.md)` href in these files should resolve to a file in this folder. See the job handoff for the checker result.
