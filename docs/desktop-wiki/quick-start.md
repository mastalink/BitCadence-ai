# Quick start

**One next action:** launch one agent in a folder you trust.

## First launch

1. Start **BitCadence Desktop** while signed in as the user who should own the sessions.
2. Welcome dialog: **Continue** (checks the background runtime) or **Skip setup**.
3. If you Continue: **Check again** until you see “Runtime connected,” or open [Machine](machine.md) if it stays offline.
4. **Open BitCadence**. The wizard writes `bitcadence.desktop.firstRunCompleted` in local storage. Closing with Esc also dismisses it.

Expected: Workspaces opens (empty hash). You see **Open folder**, **Layouts**, **Shortcuts**.

## Open a project and start an agent

1. **Open folder** and pick a trusted directory. Windows shows the resolved path.
2. Under **Start an agent**, pick **Codex**, **Claude**, or **PowerShell** if it says **Launch →**. **Not detected** means the CLI is not on PATH (or the common x64 npm Codex package was not found).
3. Confirm the Windows dialog. It shows the executable and working directory.
4. Type in the terminal. **Ctrl+Shift+M** leaves terminal input so you can reach **Reconnect** / **Detach**.

Expected: a tab with the session name; **Interrupt**, **Reconnect**, **Detach**, **Stop**.

## If launch fails

| Symptom | What to do |
| --- | --- |
| Waiting for Windows… | Finish or cancel the confirmation dialog |
| Not detected | Install the Windows CLI, put it on PATH, restart BitCadence, **Check again** |
| Host did not acknowledge | Desktop looks up the original request ID, then shows an error. **Retry** |
| Runtime stop / maintenance | New launches are blocked. Clear that on [Machine](machine.md) first |
| Folder you do not trust | Do not launch. Interactive agents run as you |

Closing the window **does not** stop agents. Use **Stop** (confirms, kills the process tree) or sign out of Windows.

Next: [Workspaces](workspaces.md) or [Commands and shortcuts](commands-and-shortcuts.md).
