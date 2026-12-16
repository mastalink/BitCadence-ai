# Machine

**One next action:** read runtime state. Use **Stop runtime** or **Enter maintenance** only when you mean to halt work, then confirm the Windows dialog.

Desktop only. Web shows “Open BitCadence Desktop to see this machine.” Hash `#/machine`.

## Runtime controls

Enabled only while authenticated runtime is `running` or `maintenance` and Stop is not already on.

- **Stop runtime** — confirm, then “Stop requested.”
- **Enter maintenance** / **Leave maintenance**
- Cancelled dialog: “Action cancelled.”
- Rejected: “The runtime did not accept the request.”

Interactive Workspaces sessions are **not** killed by runtime stop. Stop those with pane **Stop** before replacing the exe.

## Workers

Compares local supervised processes with the enrolled gateway’s board presence. Board errors: “Board presence is unavailable.”

## Logs

Last ~40 unified log lines, timestamps, recognised events, redacted free-form text.

## Inventory

- **Scheduled tasks** visible to this Windows account (read-only). Bootstrap is recognised by registered path + ownership marker.
- **Nodes** from `~/.mco/deployment/nodes.toml` (`bitcadence.node/1`). Credential-free HTTP(S) origins only. Health defaults to `unknown`.

## Fleet vs this screen

Machine is inventory and runtime. It does not start Codex/Claude/PowerShell tabs. That is [Workspaces](workspaces.md). See [Fleet](fleet.md).
