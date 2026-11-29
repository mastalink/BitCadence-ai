# BitCadence Desktop

The Tauri 2 desktop is a Windows client. The shell renders the disconnected state with a local React build. Native IPC exposes runtime status, a bounded recent job count, and gateway activity for later screens.

## Gateway enrollment

Run enrollment under the Windows account that runs the desktop, with the target gateway's scoped agent registry configured for the CLI. The gateway defaults to the configured gateway origin.

```powershell
bitcadence desktop enroll --json --gateway https://gateway.example > desktop-enrollment.json
```

Redirect stdout to receive the JSON receipt, which identifies the new desktop agent and its read-only scope. The CLI saves the gateway origin and token in the Windows generic credential named `BitCadence Desktop Gateway`. Enrollment creates a fresh identity. Keep the receipt so the prior identity can be revoked after re-enrollment or rollback.

The gateway bridge accepts only HTTP `GET /api/jobs` with a fixed bounded query and WebSocket `/ws/broadcast`. The socket follows the gateway's existing per-identity routing. Each activity read checks the credential store and reconnects if the active credential changed. The webview receives an activity or idle value and never receives raw messages.

The runtime client discovers the control port from the per-user runtime heartbeat and signs its `GET /v1/runtime` request using the control token file created by the runtime. The main webview can invoke the argument-free read commands and report its first paint.

## Build and verify

Prerequisites are the MSVC build tools, Microsoft Edge WebView2, Rust via rustup, Node 24, pnpm 10.30.3 and Python 3.14. The workspace pins Rust and pnpm. Run the following from `desktop/` in PowerShell 7.

```powershell
Push-Location ui
pnpm install --frozen-lockfile && pnpm typecheck && pnpm test && pnpm build
Pop-Location
python tests/check_ui_assets.py
cargo fmt --all --check && cargo clippy --locked --workspace --all-targets -- -D warnings && cargo test --locked --workspace
Push-Location app
../ui/node_modules/.bin/tauri.cmd build --no-bundle --ci -- --locked
Pop-Location
python tests/smoke_windows.py target/release/bitcadence-desktop.exe
```

The smoke test captures `--self-test` stdout and checks for the offline screen in a fresh profile. It verifies the executable's GUI subsystem and observes both launches for unexpected child processes and visible console windows. The normal launch stays open for 60 seconds. Run in an interactive Windows session with WebView2 installed.

For UI-only development run `pnpm dev` from `ui/`.
