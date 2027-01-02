# Commands and keyboard

**One next action:** press **Ctrl+Shift+P** in a terminal (default) or **Ctrl+K** outside one, type a word, Enter.

## Open Commands

| Where you are | How |
| --- | --- |
| Any screen, not inside a terminal | **Commands** button, or **Ctrl+K** (also Cmd+K) |
| Inside a workspace terminal | **Ctrl+Shift+P** by default (customizable). Ctrl+K is **not** stolen from the agent |
| Dialog already open | Esc closes. Ctrl+K ignores other open dialogs except the palette itself |

Type to filter. Arrow keys + Enter choose. Esc returns.

Starting a process still requires the Windows confirmation dialog.

## App commands (every screen)

From `commands.ts`, limited to screens that exist in this build:

- **Go to** each visible page (Workspaces, Agents, Schedules, Connections, Settings, Now, Jobs, Approvals, Activity, Governance, Portfolio, Helpers, Plugins, Machine, Cockpit if herdr is found)
- **Use light / dark theme** or **Match the system theme**
- **Use plain / expert wording**
- **Refresh now** (board + plugins + workspace revision)
- **Show notifications** (desktop only)
- After you type, **Open job: \<title\>** for jobs in the recent list

Workspace extras (Studio): Open agent launcher, Manage saved layouts, Customize workspace shortcuts, Open project folder, focus mode, Git changes, rename, split, restore layout · name, Start \<profile\>, Switch to / Read output · session.

## Workspace shortcuts (hold Ctrl+Shift)

First seven are editable in **Shortcuts**. Stored in `localStorage` key `bitcadence.workspace.preferences.v1` on this device.

| Default | Action |
| --- | --- |
| P | Search commands |
| K | Customize shortcuts |
| Space | Open the agent launcher |
| F | Toggle focus mode |
| J | Focus left / upper pane |
| L | Focus right / lower pane |
| B | Save or restore a layout |
| 1–9 | Select session by tab order (not remappable here) |
| M | Terminal input vs Reconnect/Detach (not remappable here) |

**Also use arrows to switch panes** is off by default so Ctrl+Shift+Arrow reaches the terminal. Turn it on to match Preview 3.

Allowed keys: Space, A B D E F G H J K L O P R S U Y. Duplicates are disabled in the dropdown.

Form fields keep their editing shortcuts. AltGr, IME, and open dialogs are not overridden.

**Reset shortcuts** restores defaults and turns arrows off.

If save fails: “Couldn’t save shortcuts on this device.” Bindings last for this window only.
