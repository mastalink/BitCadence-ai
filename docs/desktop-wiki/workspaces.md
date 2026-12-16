# Workspaces

**One next action:** keep one project folder in the header, one live tab focused, and use **Detach** to hide a view without killing the process.

Desktop only. Hash `#/workspaces`. Default home when the app opens with no hash.

## Open or switch a folder

1. **Open folder** (or command **Open project folder**).
2. Confirm the picker. The header shows the folder basename and full path.
3. **Recent projects** lists other remembered paths. Click a name to switch. **Forget** drops that path from the list without stopping sessions.

Expected: sessions for other folders stay in [Agents](agents.md). Switching folders does not stop processes.

## Launch and tabs

- **+ New agent** / **Hide launcher** toggles the profile grid.
- **Check again** re-reads installed CLIs.
- Tabs are the sessions in this project. Click a tab to focus it.
- **Rename** (max 35 characters) → **Save** or **Cancel** / Esc.
- **←** / **→** reorder tabs when more than one is open.

## Split

**Split with** (select) or command **Split with \<name\>**. **Single pane** / **Return to single pane** clears the split.

Defaults: **Ctrl+Shift+J** left/upper pane, **Ctrl+Shift+L** right/lower. Enable arrows in [Shortcuts](commands-and-shortcuts.md) for left/up vs right/down.

## Terminal controls (per pane)

| Control | What it does | Recovery |
| --- | --- | --- |
| **Interrupt** | Sends Ctrl+C. Meaning depends on the agent | If the agent ignores it, use **Stop** |
| **Reconnect** | Replays the same session; read output before repeating a command | Host silent 10 s: input pauses. Idle shell with no output stays connected |
| **Detach** | Closes the view. Process keeps running | Reopen from Agents or a tab |
| **Stop** | Windows confirm, then terminate that session and its process tree | Cannot undo remote side effects the agent already performed |

**Focus mode** / **Exit focus** hides the project header. **Ctrl+Shift+F** (default).

## Session lifetime

- Close the desktop: local agents keep running.
- Reopen the **same executable** under the **same Windows logon** to reattach.
- Buffer: 512 KiB per session, up to 12 sessions in the host; ended sessions drop first.
- Idle host with no running sessions exits after about a minute without requests.
- Sign-out, restart, or host crash ends local sessions. Next launch is a new process.
- The desktop starts a copy of itself in workspace-host mode on the first confirmed launch. A named pipe checks executable path and logon. Each tree sits in a private Windows job object.

## What Workspaces never does

- Install a CLI or verify provider login
- Adopt fleet workers or runtime-supervised children
- Start processes when restoring a layout
- Launch while the runtime is in stop or maintenance

Related: [Layouts](layouts.md), [Git Changes](git-changes.md), [Agents](agents.md).
