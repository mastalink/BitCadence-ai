# BitCadence Desktop

The Tauri 2 desktop is a Windows client built from a local React app. Native IPC exposes runtime status, Machine data and controls, typed reads of the job board, gateway activity, and the shell commands below.

## Screens

Now, Jobs, Approvals and Activity are one UI with two transports (`ui/src/core/transport.ts`):

| | Desktop | Web (`/app`) |
| --- | --- | --- |
| Entry point | `ui/src/main.tsx` | `ui/src/main.web.tsx` |
| Reads | Native IPC through the `bcd-gateway` allowlist | Same-origin HTTP |
| Sign-in | Credential held natively; never in the webview | Gateway session cookie, or the access token saved for this gateway (shared with `/console`) |
| Decisions | None: the identity is read-only | Approve, reject, retry and cancel, checked by the gateway |
| Updates | Gateway events; read every 10 s while connected | WebSocket; read every 30 s while connected |

When the push channel is down, both read every 4 s and say so on screen. The job list covers the 500 most recent jobs; the approval queue is read separately.

[Machine](#machine) is desktop only; the web build says so. [Cockpit](#cockpit) is desktop only and appears only when herdr is found.

`pnpm build:web` writes the web build to `src/mco/static/app/`, which is committed and shipped as package data. Rebuild and commit it with any UI change; CI fails when it is stale. `/console` is a separate, unchanged page.

## Shell

* **Design system:** brand tokens in `ui/src/styles/tokens.css` match `website/index.html`; fonts are bundled from `website/fonts`. Light, dark or match-the-system, and plain or expert wording.
* **Orange means a person is needed.** `pnpm lint:orange` allows the accent only in `[data-attention]` rules and the brand mark.
* **Command palette:** Ctrl+K, or the Commands button.
* **Notifications:** runtime changes are listed in the app. Windows notifications are off until turned on in Settings, and show only when the window is not in front. Their text is fixed in native code.
* **Tray:** open, jump to Approvals or Settings, or quit the desktop. Quitting never stops the runtime. Closing the window exits unless **Keep running in the tray when closed** is on. A second launch shows the running window.
* **Deep links:** `bitcadence://open/<now|jobs|approvals|activity|machine|cockpit|settings>`, `bitcadence://jobs/<job id>` and `bitcadence://approvals/<job id>`. A link only selects a screen. Turn on link handling in Settings.

Both Windows registrations are per user (`HKCU`) and are removed by turning the option off:
`Software\Classes\bitcadence` and `Software\Classes\AppUserModelId\org.bitcadence.desktop`. Turn them off before removing the app.

The main webview holds no core or plugin permissions. Commands use fixed argument shapes checked by the isolation hook and native types.

## Gateway enrollment

Run enrollment under the Windows account that runs the desktop, with the target gateway's scoped agent registry configured for the CLI. The gateway defaults to the configured gateway origin.

```powershell
bitcadence desktop enroll --json --gateway https://gateway.example > desktop-enrollment.json
```

Redirect stdout to receive the JSON receipt, which identifies the new desktop agent and its read-only scopes. The CLI saves the gateway origin and token in the Windows generic credential named `BitCadence Desktop Gateway`. Enrollment creates a fresh identity. Keep the receipt so the prior identity can be revoked after re-enrollment or rollback. Desktops enrolled before R1-05 need to re-enroll for the `agents:read` scope used by Machine.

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
Push-Location app
../ui/node_modules/.bin/tauri.cmd build --no-bundle --ci -- --locked
Pop-Location
python tests/smoke_windows.py target/release/bitcadence-desktop.exe
```

The smoke test captures `--self-test` stdout and checks for the offline screen in a fresh profile. It verifies the executable's GUI subsystem and observes both launches for unexpected child processes and visible console windows. The normal launch stays open for 60 seconds. Run in an interactive Windows session with WebView2 installed.

For UI-only development run `pnpm dev` from `ui/`.
