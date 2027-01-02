# Agents

**One next action:** open **Agents** to find a session you Detached or that belongs to another folder.

Desktop only. Hash `#/agents`. Same Studio UI as Workspaces with `catalog` true: launcher plus **All sessions**.

## What you see

- Count of **running** sessions
- Each row: display name, Running or Ended, folder path, **Open session** or **Read output**
- **Start an agent** still needs a project folder (switch back to Workspaces or pick Open folder)

## Expected

Opening a running session focuses it and takes you to that project’s tabs. Ended sessions are output-only.

## Failure recovery

| Symptom | What to do |
| --- | --- |
| “A previous session is no longer available” | The host dropped it. Launching starts a **new** process |
| Empty list after relaunch | Host idle-exited or crashed. Sessions are gone |
| CLI **Not detected** | Install, PATH, restart, **Check again** |

The desktop never takes over an existing worker that it did not launch.
