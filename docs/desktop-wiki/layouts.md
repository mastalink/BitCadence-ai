# Layouts

**One next action:** with live tabs in one project, open **Layouts**, type a unique name, **Save layout**.

## What a layout stores

Project path, running tab IDs and order, active tab, split partner, focus mode. Names are unique (case-insensitive). Max 48 characters.

It does **not** store commands, terminal bytes, or “start Codex”.

## Restore

From **Layouts** or Commands (**Restore layout · \<name\>**).

Expected:

- Other projects’ tabs stay put
- Hidden sessions remain in Agents
- Ended or missing IDs are skipped (even if a new agent reused the display name)
- No new processes, no stops
- Status: “Restored \<name\>. Unavailable sessions skipped: N” when some IDs are dead
- When **every** saved session has ended, Restore is disabled (“No running sessions”)

## Forget

**Forget** removes the saved view only. Processes keep running.

## Failure recovery

| Symptom | What to do |
| --- | --- |
| “Windows couldn’t save this layout” | Check disk / profile permissions. Sessions are still under Agents |
| Restore does nothing | Host not ready, or no live IDs for that folder |
| Mixed-folder surprise | Restore never starts the other project’s missing agents; it only reattaches live IDs |

Related: [Workspaces](workspaces.md).
