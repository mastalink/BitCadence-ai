# Connections

**One next action:** open **Connections** and read three facts: runtime health, board access, whether herdr / CLIs exist.

Desktop only. Hash `#/connections`. Missing in the web build (unknown hash falls back to Now).

## Runtime

Shows the same health copy as the status card. **Inspect machine** jumps to [Machine](machine.md).

## Gateway

- **Board connected · Read-only desktop access** when the job list read works
- Failure copy from [Troubleshooting](troubleshooting.md) (`not_enrolled`, signed out, denied, unavailable)
- Link state: Connecting / live / polling
- **Test gateway** re-reads the board

Enrollment (PowerShell, stdout redirected):

```powershell
bitcadence desktop enroll --json --gateway https://gateway.example > desktop-enrollment.json
```

Credential name: Windows generic **BitCadence Desktop Gateway**. Desktops enrolled before R1-05 need re-enroll for `agents:read` (Machine board presence).

## Local terminals

- **Herdr detected.** or **Herdr is optional.**
- **Check agent availability** → [Agents](agents.md)

Expected: you can use Workspaces with **no** gateway. Board screens stay empty or show not enrolled until you enroll.
