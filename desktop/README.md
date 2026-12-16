# BitCadence Desktop

The Tauri 2 desktop is a Windows client built from a local React app. Native IPC exposes runtime status, Machine data and controls, typed reads of the job board, gateway activity, and the shell commands below.

## Local workspaces on Windows

Workspaces opens first. Choose a trusted folder and an installed Codex, Claude or PowerShell executable. Windows shows the resolved program and working directory before launch. The launcher checks for native executables and the common x64 npm Codex package. It does not install a CLI or verify its provider login. Sign in through the selected agent's own supported flow.

Use **New agent** to add a tab. Rename or reorder tabs, choose a second session in **Split with**, and use Ctrl+Shift+M to leave terminal input. **Detach** closes a view. **Agents** lists sessions across projects. **Interrupt** sends Ctrl+C, whose meaning depends on the agent. **Stop** confirms termination of the selected session and its process tree. It cannot undo remote actions.

### Workspace keyboard controls

Use **Commands** to search for agents, open sessions, Git status, layouts, jobs and app screens. Outside terminal input, Ctrl+K opens the same menu. Inside a terminal use Ctrl+Shift+P. Use the arrow keys and Enter to choose a result, or Esc to return. Starting a process still requires Windows confirmation.

Hold **Ctrl+Shift** and press a key below. Open **Shortcuts** to change the first seven bindings or reset them. Duplicate keys are unavailable. These settings stay on this device. Form fields retain their editing shortcuts.

| Default key | Action |
| --- | --- |
| P | Search commands |
| K | Customize shortcuts |
| Space | Open the agent launcher |
| F | Toggle focus mode |
| J | Focus the left or upper pane |
| L | Focus the right or lower pane |
| B | Save or restore a layout |
| 1–9 | Select a session by tab order |
| M | Switch between terminal input and Reconnect or Detach |

Ctrl+Shift+Arrow passes through to the terminal by default. Enable arrow navigation in **Shortcuts** to use left/up and right/down to switch panes as in Preview 3.

### Saved layouts

Open **Layouts**, enter a unique name and choose **Save layout**. The saved view records the project path, running tab IDs and order, active tab, split and focus mode. Restore from **Layouts** or search for the name in **Commands**. A restore preserves other projects and keeps hidden sessions accessible in **Agents**. It skips ended or missing sessions, even if another agent now has the same name. It never runs commands, starts new processes or stops existing ones. Once every saved session ends, the layout is unavailable. **Forget** removes the saved view only.

If the host fails to answer a read within ten seconds, terminal input pauses. An idle shell that answers with no output remains connected. Use **Reconnect** to replay the same session and check output before repeating any command.

### Session lifetime

Closing the desktop leaves local agents running. Reopen the same executable under the same Windows logon to reattach. The desktop remembers recent paths, tab names, layout and replay positions locally. Terminal bytes stay in memory in the background host. Each session keeps up to 512 KiB and the host retains up to 12 sessions, removing ended sessions first. Older output can be lost, and a replay may need a terminal redraw. An idle host with no running sessions exits after a minute without requests. Sign-out, restart or a host crash ends local sessions. Starting again creates a new process.

Open **Changes** in a session to review the current Git branch and changed paths without leaving the workspace. **Refresh changes** takes a new snapshot. The filter searches paths in the listed results. The view covers the whole working tree, including work by other tools. It distinguishes staged, modified, deleted, conflicted and untracked entries. It omits submodules, displays up to 200 entries, and stops if Git takes more than six seconds or produces over 256 KiB. Choose the repository root and use a standard Git for Windows installation. The request contains only a session ID. The native bridge gets the project path from the host.

Use **Focus mode** to reclaim the project header space. Return with **Exit focus**. Use **Recent projects** to switch folders or forget a path without stopping sessions. Restoring a view checks the host first. A missing session is dismissed from the layout without automatically relaunching an agent. A lost launch acknowledgement triggers a lookup by the original request ID before showing an error.

The desktop starts a separate copy of its executable in workspace-host mode on the first confirmed launch. It only manages those interactive sessions. It never adopts existing workers or takes over runtime supervision. A local named pipe checks the executable path and Windows logon of both peers. A private Windows job object contains each process tree. Local manual sessions can run without an enrolled gateway. Connected stop or maintenance state blocks new launches. Runtime stop does not terminate existing interactive sessions. Stop these explicitly before replacing the executable.

The **Connections** page shows runtime and gateway health. **Needs you** links to the existing approval queue. Desktop board enrollment remains read-only. Native job operations use a separately scoped operator identity. The Herdr cockpit remains an independent optional view.

### Workspace checks

Run `cargo test --locked -p bitcadence-desktop real_sessions` to exercise two real PowerShell sessions over the host pipe. On a machine with both CLI profiles, `cargo test --locked -p bitcadence-desktop installed_cli_paints -- --ignored --nocapture` checks startup bytes only. No model prompt is sent. The Edge workspace test in `ui/e2e/studio.spec.ts` uses deterministic IPC responses. It exercises the production UI, including restoration, independent input routing, detach and small-screen accessibility.

## Screens

Now, Jobs, Approvals, Activity, Portfolio, Helpers and Schedules are one UI with two transports (`ui/src/core/transport.ts`):

| | Desktop | Web (`/console`) |
| --- | --- | --- |
| Entry point | `ui/src/main.tsx` | `ui/src/main.web.tsx` |
| Reads | Native IPC through the `bcd-gateway` allowlist | Same-origin HTTP |
| Sign-in | Credential held natively; never in the webview | Gateway session cookie, or the access token saved for this gateway (shared with `/console-legacy`) |
| Decisions | None: the identity is read-only | Approve, reject, retry and cancel, checked by the gateway |
| Updates | Gateway events; read every 10 s while connected | WebSocket; read every 30 s while connected |

When the push channel is down, both read every 4 s and say so on screen. The job list covers the 500 most recent jobs; the approval queue is read separately.

[Machine](#machine) is desktop only; the web build says so. [Cockpit](#cockpit) is desktop only and appears only when herdr is found.

`pnpm build:web` writes the web build to `src/mco/static/app/`, which is committed and shipped as package data. Rebuild and commit it with any UI change; CI fails when it is stale. The gateway serves it at `/console` and keeps `/app/` as a compatible alias. The previous Babel console remains at `/console-legacy` for one release. Opening that URL on the same gateway is the rollback and needs no configuration change.

Portfolio shows project milestones, flow flags and queue totals. Helpers shows health and reported problems. Schedules shows the schedule list and the gateway's seven-day forecast. These views read on entry and offer manual refresh. The previous web console still provides job creation and advanced job controls, Score Live and Governance, Ask, Connect an AI, administration, Helper add/repair, schedule editing and calendar navigation, Drumline and Agent Exchange, and gateway settings and connectors.

## Shell

* **Design system:** brand tokens in `ui/src/styles/tokens.css` match `website/index.html`; fonts are bundled from `website/fonts`. Light, dark or match-the-system, and plain or expert wording.
* **Orange means a person is needed.** `pnpm lint:orange` allows the accent only in `[data-attention]` rules and the brand mark.
* **Command palette:** Ctrl+K, or the Commands button.
* **Notifications:** runtime changes are listed in the app. Windows notifications are off until turned on in Settings, and show only when the window is not in front. Their text is fixed in native code.
* **Tray:** open, jump to Approvals or Settings, or quit the desktop. Quitting never stops the runtime. Closing the window exits unless **Keep running in the tray when closed** is on. A second launch shows the running window.
* **Deep links:** `bitcadence://open/<now|jobs|approvals|activity|machine|cockpit|settings>`, `bitcadence://jobs/<job id>` and `bitcadence://approvals/<job id>`. A link only selects a screen. Turn on link handling in Settings.

Both Windows registrations are per user (`HKCU`) and are removed by turning the option off:
`Software\Classes\bitcadence` and `Software\Classes\AppUserModelId\org.bitcadence.desktop`. Turn them off before removing the app.

The main webview holds no core or plugin permissions. Every command is argument-free or takes closed, typed values (booleans, fixed notice kinds, canonical identifiers and plain action parameters), checked by the isolation hook and again natively.

## Plugins and Needs you

**Plugins** (desktop only) lists the local runtime's plugins. A plugin awaiting review shows its declared identity, commands, and each file's approved and current sha256, with **Approve**. Trusted plugins can be paused and enabled, and show their `bitcadence.view/1` views. **Now** adds plugin items (reviews, status `needs_you` messages, failing checks) to the board's items under **What needs you**.

Views are data: a closed set of components bound by metric name or JSON Pointer (`ui/src/core/view.ts`). There are no expressions, markup or plugin code in the webview. A view the renderer does not accept becomes an inline error card and the rest of the screen keeps working.

**Owner confirmation.** Approving, enabling and running an action open a Windows confirmation dialog drawn from a fresh native read of the runtime, then sign a 30-second single-use grant with an Ed25519 key kept in the Windows generic credential `BitCadence Desktop Plugin Owner` (created on first use). The key and grants never reach the webview. The Plugins screen shows the `plugin-owner.toml` lines to install; the runtime reads that file at start. Pausing needs no confirmation. Actions marked `dangerous` are refused here because this app does not perform platform user verification. Software running as the same user can read that credential and edit the runtime's files, so these controls guard the webview and the API, not a compromised user account.

The runtime bridge (`crates/bcd-runtime-client`) accepts only:

| Method | Path |
| --- | --- |
| GET | `/v1/runtime` |
| GET | `/v1/workers` |
| GET | `/v1/logs?tail=40` |
| POST | `/v1/runtime/stop` |
| POST | `/v1/runtime/maintenance` |
| GET | `/v1/plugins` |
| GET | `/v1/plugins/actions/<run>` |
| POST | `/v1/plugins/<plugin>/pause` |
| POST | `/v1/plugins/<plugin>/approve` |
| POST | `/v1/plugins/<plugin>/enable` |
| POST | `/v1/plugins/<plugin>/actions/<action>` |

## Gateway enrollment

Run enrollment under the Windows account that runs the desktop, with the target gateway's scoped agent registry configured for the CLI. The gateway defaults to the configured gateway origin.

```powershell
bitcadence desktop enroll --json --gateway https://gateway.example > desktop-enrollment.json
```

Redirect stdout to receive the JSON receipt, which identifies the new desktop agent and its read-only scopes. The CLI saves the gateway origin and token in the Windows generic credential named `BitCadence Desktop Gateway`. Enrollment creates a fresh identity. Keep the receipt so the prior identity can be revoked after re-enrollment or rollback. Desktops enrolled before R1-05 need to re-enroll for the `agents:read` scope used by Machine.

A gateway administrator can enroll the current Windows user for job operations under a separate credential.

```powershell
bitcadence desktop enroll --operator --json --gateway https://gateway.example > desktop-operator-enrollment.json
```

Use the same origin and organization as the board enrollment. The operator has only
job read, write and approval scopes. The app asks for a Windows confirmation for each operation.
Create assigns a role and optionally one worker ID. Reassignment creates a linked replacement for
a failed, rejected or cancelled job. Running jobs have no reassignment or retry controls.

The gateway bridge accepts only these, and nothing that writes:

| Method | Path | Query |
| --- | --- | --- |
| GET | `/api/jobs` | `compact=true&limit=500` |
| GET | `/api/agents` | |
| GET | `/api/jobs/approval-view` | |
| GET | `/api/events` | `limit=200` |
| GET | `/api/jobs/<job uuid>/events` | |
| WebSocket | `/ws/broadcast` | |

Responses are size-bounded, projected to a fixed set of fields with gateway tokens removed (`crates/bcd-gateway/src/project.rs`), and only then handed to the webview. The socket follows the gateway's existing per-identity routing. Each activity read checks the credential store and reconnects if the active credential changed. The webview receives an activity or idle value and never receives raw messages.

## Existing Windows workers

When Windows Task Scheduler already runs the gateway and workers, use the read-only runtime with the desktop user's account. Enroll against the existing gateway first. From an environment containing this package and its runtime dependencies, run `pythonw.exe -m mco.runtime.observe` at logon. Use a single instance with no execution time limit. Do not start the full supervisor alongside it.

The observer binds the user's loopback control port and publishes a heartbeat with state `observing`. It reads the fleet file and matches local Python wakers by Windows user, role and instance. The worker table shows the interpreter PID rather than the virtual environment launcher. Duplicate independent matches show as unknown. Restarts count observed process changes since this observer started. An externally launched process can appear even if its fleet entry is off. Online board presence alone does not prove that a worker can take jobs.

Check **Connections** for read-only board access and **Machine** for process IDs and board presence. Preview 4 labels observer mode **Another runtime is in charge**. Stop and maintenance controls are disabled. The observer exposes read-only runtime data. From **Machine**, use **Check setup and recovery** on a
local enrolled waker. The desktop can register a hidden Windows sign-in task for an existing trusted
profile, repair a stopped task's restart policy, or start a ready task. It checks the gateway and
runtime again after the Windows confirmation. Running and disabled tasks, active leases, remote workers,
and launchers with different owners are excluded. This does not add provider accounts or rotate credentials. To switch to a managed runtime, disable and stop only the observer task first. Stopping the observer leaves the external workers running.

## Machine

Machine compares supervised processes with the enrolled gateway's effective board presence. Runtime controls require a Windows confirmation dialog and an authenticated runtime check before and after confirmation. When the runtime goes offline, a terminal state from the local heartbeat can still be shown.

The runtime client signs the fixed `/v1` requests with per-user credentials. The unified log tail uses the separate logs credential. The desktop shows timestamps, recognised runtime events and redacted placeholders for free-form output.

The Scheduled tasks list is a read-only snapshot of tasks visible to this Windows account. Machine recognises the current account's bootstrap by its registered path and ownership marker.

To display node inventory, use `~/.mco/deployment/nodes.toml`. Add one entry per node using the format below. Use credential-free HTTP or HTTPS origins and capability values safe to display. Machine displays the declared health, which defaults to `unknown`. It exposes each entry as `bitcadence.node/1`.

```toml
[[nodes]]
id = "primary-node"
endpoint = "https://node.example"

[nodes.capabilities]
worker = true
```

## Cockpit

An optional view of the [herdr](https://github.com/herdrdev/herdr) session described in
[ADR 0003](../docs/adr/0003-herdr-cockpit.md). The desktop looks for herdr in `BITCADENCE_HERDR`, then the `herdr` key of
`~/.mco/cockpit.toml`, then PATH; there is no built-in location. Relative paths are ignored. A pinned path that is
missing, or a configuration that cannot be read, hides the tab, with no fallback to another herdr. The check runs at
start and when the window regains focus.

* **Terminal:** `herdr --session <name>` in a Windows pseudo console, drawn with xterm.js. The desktop first starts
  the headless herdr server, hidden, if it is not running. Leaving the screen ends the client within two seconds; the
  server and its panes keep running. A window kept in the tray has not left the screen. Ctrl+Shift+M moves the
  keyboard from the terminal to the pane list.
* **Panes:** the pane list, and the last 200 lines of one pane. Reading never starts a server.
* **Run a job:** a labelled pane in the `jobs` workspace, as `bitcadence cockpit run` does it. A label in use is
  refused. Windows asks for confirmation, showing the whole command.

A terminal is full command access as the signed-in user, so while this screen is open the webview can send
keystrokes without a further prompt. The content security policy, the isolation hook and the lack of remote content
are what protect it; the confirmation covers only **Run a job**. The webview never receives herdr's path.
xterm.js creates inline style elements, which the policy refuses, so their rules are applied through constructed
style sheets (`ui/src/screens/xterm.ts`); the policy is unchanged. Recheck that file when upgrading xterm.js.

Tests use a stand-in executable (`crates/bcd-cockpit/examples/fake-herdr.rs`), not herdr itself. After a release
build, from `desktop/`, in an interactive session with no other BitCadence Desktop running:

```powershell
cargo build --release --locked -p bcd-cockpit --example fake-herdr
python tests/smoke_cockpit.py target/release/bitcadence-desktop.exe target/release/examples/fake-herdr.exe
```

## Build and verify

Prerequisites are the MSVC build tools, Microsoft Edge WebView2, Rust via rustup, Node 24, pnpm 10.30.3 and Python 3.14. The workspace pins Rust and pnpm. Run the following from `desktop/` in PowerShell 7.

```powershell
Push-Location ui
pnpm install --frozen-lockfile && pnpm typecheck && pnpm test && pnpm build
Pop-Location
python tests/check_ui_assets.py
Push-Location ui
# needs Microsoft Edge, and Python with the gateway's dependencies; snapshots land in ui/e2e-results/
pnpm build:web && pnpm lint:orange && pnpm test:a11y
Pop-Location
cargo fmt --all --check && cargo clippy --locked --workspace --all-targets -- -D warnings && cargo test --locked --workspace
# example-hello against a real temporary runtime (needs Python with this package's dependencies)
cargo test --locked -p bcd-runtime-client --test round_trip -- --ignored
Push-Location app
../ui/node_modules/.bin/tauri.cmd build --no-bundle --ci -- --locked
Pop-Location
python tests/smoke_windows.py target/release/bitcadence-desktop.exe
```

The smoke test captures `--self-test` stdout and checks for the offline screen in a fresh profile. It verifies the executable's GUI subsystem and observes both launches for unexpected child processes and visible console windows. The normal launch stays open for 60 seconds. Run in an interactive Windows session with WebView2 installed.

Measure the desktop budgets from the same locally built release executable in an interactive Windows session:

```powershell
python tests/smoke_windows.py target/release/bitcadence-desktop.exe --budgets
```

This runs `--self-test --budgets` with a fresh profile and no live connections. The startup timer runs from native
entry to the first contentful paint report from the offline screen. The desktop samples the open window, hides it
using the normal tray behavior, then samples it hidden. Each phase settles for five seconds and samples every
500 ms for ten seconds. RSS is the peak sum of Windows working sets in the desktop process tree, including WebView2
and any shared pages counted in each process. The CPU value is the higher of the two idle averages, with 100% equal
to one fully occupied logical CPU. The JSON reports raw milliseconds, percent and bytes (one MB is 1,000,000 bytes).
The command exits 1 if a limit is exceeded or a measurement fails.

For UI-only development run `pnpm dev` from `ui/`.

## Install on Windows

Run the Windows x64 setup executable while signed in as the user who will run BitCadence. Setup installs the
desktop and a private Python runtime under your local app data, starts the runtime, and registers its single
Windows sign-in task. Keep the runtime's config, data, and logs under `~/.mco`. The first launch walks through
checking the background runtime. The desktop can be closed while the runtime works.

- For a silent install, run `<setup.exe> /S`. Close the desktop before replacing it.
- An in-place upgrade stages the new bundle before asking the running runtime to drain its children. Setup
  keeps the sign-in task, replaces the runtime directory, and waits for the new runtime's heartbeat. If the
  replacement fails, setup restores the previous runtime directory and restarts the task if it was running.
- A sign-in task registered by a separate Python installation blocks setup before it copies app files.
  Remove the task with that installation's runtime commands before migrating. Desktop uninstall leaves
  the separate task registered. Runtime setup failures write `%TEMP%\BitCadence-runtime-setup.log`.
- To roll back, uninstall BitCadence Desktop from Windows Settings and install the previous approved bundle
  or restore the previous standalone bootstrap. Use `uninstall.exe /S` for unattended removal. Leave the
  interactive app-data checkbox unchecked to retain desktop preferences. The runtime data and configuration
  stay under `~/.mco`.

The **Windows installer** workflow runs the install, self-test, running-runtime upgrade, foreign-task, and uninstall drills on
clean Windows runners. The **Prepare desktop release** workflow runs manually from `main` and retains the
unsigned setup executable, CycloneDX SBOM, and SHA-256 manifest as one Actions artifact. The SBOM inventories
staged Python dependencies plus the Rust and JavaScript dependency locks. `build-installer.ps1` verifies
the embedded interpreter, runtime wheels, build-backend wheels, and Tauri NSIS template against SHA-256.
When updating the Python locks, resolve `pyproject.toml` on Windows x64 with CPython 3.14 and record the
selected wheels' hashes in `installer-runtime.lock` and `installer-build.lock`. The signing hook in the
workflow stays disabled pending G4.
