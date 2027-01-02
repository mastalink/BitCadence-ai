# Overture dispatch on Windows

Overture owns the dispatcher. A single per-user Startup shortcut points to BitCadence-Overture.exe with the argument --background-switch. A regular desktop shortcut opens the same executable without arguments. A second background launch leaves the active window alone. The second Overture process seen during terminal use is the existing workspace host.

## Install layout

Build the desktop with cargo build --release -p bitcadence-desktop --features custom-protocol. Install the resulting executable beside app/Run-Worker.ps1, dispatch.json and the two named CPython hosts. For this installation BitCadence-Gateway.exe and BitCadence-Runtime.exe are copies of the base interpreter's python.exe, matching the environment's Python version. Refresh both after upgrading Python. The gateway and runtime source roots each need a src directory. Keep this directory writable only by trusted local accounts.

The JSON file requires these fields.

| Key | Value |
| --- | --- |
| python | Absolute path to the base Python installation |
| packages | Absolute path to the matching virtual environment's Lib/site-packages |
| runtime | Overture source checkout |
| gateway | Gateway source checkout |
| max_workers | Optional. Set to 1 or 2. Values above 2 are capped. |
| cost_rank | Optional object keyed by enabled worker ID. A lower integer from 0 to 65535 is preferred. Unranked workers sort last. |
| enabled | Array of allowed worker instance names |
| hold | Array of existing job IDs excluded from automatic pickup |

Keep all legacy fleet modes off. Do not register independent worker tasks. Startup attaches to existing local services or starts missing ones with hidden consoles. The native dispatcher checks runtime state and the local queue every 15 seconds. The worker's authenticated inbox must confirm the first pending job before launch. The provider retains its existing lease, quota and completion logic. One automatic worker is the default. A second slot is available only for explicitly assigned jobs on a different worker. Manual terminals are separate.

## Operate and recover

- Open Workspaces to see Worker sessions and Jobs for results. A completed terminal remains available until evicted. The provider may direct its detailed logs to its existing log file.
- Create an empty file named pause beside the executable to prevent new dispatches. Remove it to resume. Existing work is left alone. Use Machine for runtime maintenance.
- Review dispatch.log and runs before clearing a failure. Each job ID gets one launch receipt. A failed or ambiguous launch needs review. Use a fresh job ID for a deliberate retry after checking the original lease.
- A pending held job blocks workers eligible for that job because the provider leases from its own inbox. Resolve or explicitly reassign that work before removing a hold. Removing a hold makes that job eligible immediately.
- To roll back, pause dispatch, let active work finish, exit Overture, remove its startup shortcut and restore the previous shortcuts and fleet configuration from backup. Keep legacy scheduled tasks disabled unless deliberately migrating back.


## Two-slot operation

Before starting a second worker the dispatcher checks Windows memory twice and samples CPU over two seconds. It defers the second launch at 60% CPU, 70% physical memory usage or less than 8 GiB available. Missing readings also defer the launch. Existing workers are never killed to enforce these thresholds. The admission decision is recorded in dispatch.log. These guards limit new launches and cannot prevent a load spike once a job is running.

Change max_workers to 1 in dispatch.json for single-file execution without restarting the desktop. Legacy Windows worker tasks must remain unregistered. Worker preparation uses noninteractive Git. When origin cannot be fetched the Windows worktree helper checks for a local base commit, warns and uses that ref. Verify remote freshness before publishing repository changes.
## Optional integrations

Only enable locally installed and authorized worker adapters. The example worker names refer to deployment-specific launchers under the current user's .mco/bin. The Via collector, its configuration and Muse adapter are private deployment components excluded from this preview. Leave muse-via disabled and omit via_collector.json without those components. The optional OpenShell sidecar is supplied independently.

## Overture Preview 5

Open **Now** for the recent board snapshot and grouped steps. Queued work with no update for ten minutes appears under **What needs you**. It retains its queue state. **Machine** shows up to 40 local pending assignments visible to the signed-in board and explains holds, existing receipts, external assignments, cooldowns and busy workers. A receipt only proves that a launch was attempted. Check the lease and terminal before intervening.

For example, setting `"cost_rank": {"agy-studio-7": 1, "agy-studio-5": 2}` prefers Studio 7 for unpinned work matching its role. This is an operator preference. It does not measure dollars or enforce a spending cap. Ties prefer higher remaining quota, followed by the original lane order. Explicit destinations never change. Zero slots pauses new launches.

The dispatcher reads existing local quota files. It uses the smaller of the weekly and five-hour percentages. Positive readings expire after 15 minutes. Exhausted windows with credible reset times stay excluded until reset or a newer reading, for at most eight days from measurement. Unknown readings retain eligibility. No quota command is sent to worker terminals. One empty or unavailable inbox cannot suppress other inboxes. Uncertain launches retain their receipts.

### Upgrading an existing Windows installation

Build the UI before compiling the desktop. Use the signed-in board and operator enrollment checks in README.md. The release monitor consumes the existing local OpenShell snapshot when configured. The monitor does not install the sandbox or start a release.

Use `scripts/Install-OverturePreview.ps1` for an offline executable replacement. Supply the installation directory, candidate path, expected SHA-256 from the build receipt and installed SHA-256. The script refuses an active desktop or workspace host, preserves the previous executable beside the target, and leaves shortcuts, credentials, gateway and runtime alone. Use the saved backup as the candidate with the hashes reversed to roll back while idle.

## Overture Preview 6

The local gateway and desktop have separate responsibilities. Use a matching build of each. In dispatch.json set `recover_unleased` to true for one automatic recovery. The original ID and completed terminal are checked after 120 seconds. An existing lease, a previous attempt with a lease, a hold, a missing host record or uncertain startup prevents replay. Files in runs preserve launch evidence across restarts. Never remove those records to force a retry.

For the embedded SQLite gateway only, create overture-policy.json beside local.db. Keep both files private to the service account and replace configuration files atomically. Example for two included subscription workers on the same Windows host

```json
{
  "desktop": "C:/AI/BitCadence/Overture",
  "daily_jobs": 24,
  "daily_cents": 0,
  "workers": {"agy-studio-7": 0, "agy-studio-5": 0},
  "pools": {"antigravity": ["agy-studio-7","agy-studio-5"]},
  "meters": {}
}
```

The named workers share one UTC allowance for the default organization. The gateway reserves the larger of the configured per-attempt amount in cents and input_payload.max_cost_cents. An attempt with a lease consumes the reservation even on failure. Configure a conservative upper bound and a separate hard provider limit. These counters cannot intercept provider overages, CLI calls outside the board or undeclared charges. A zero worker amount is appropriate only when usage is included. Unlisted identities are outside this policy. Removing the file disables the policy.

The gateway evaluates the authenticated inbox and rechecks inside the local lease transaction. Machine shows totals after the ledger initializes. Quota files use the worker name unless meters maps it to a shared provider key. The delivery watchdog can move a never-leased job once when a fresh meter reports zero, or while a credible exhausted window remains in force. Only group interchangeable, enabled, locally enrolled workers with equivalent access. A named assignment inside a pool permits substitution. Set input_payload.no_reroute to true for a fixed identity. Approval-bound jobs, active work, dependencies and protected gates stay in place. With no eligible peer, work waits. A quota indication alone cannot justify replaying work.

Run the fast gateway suite with `python -m pytest tests/test_overture.py tests/test_leases.py tests/test_delivery_watchdog.py` from the source root.

For Studio 5 through 8 the local gateway can also recognize an explicit quota refusal and reset duration from the last 64 KiB of that slot's local worker log. The run must end with exit code 3, and a more recent meter reading or subsequent run supersedes it. A generic failure or stale percentage alone cannot trigger a move. No worker command is issued to check a quota.
