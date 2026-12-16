# Unsigned Preview 4 limits

**One next action:** treat this build as a local preview. Do not ship it unsigned.

## Version identity

The bundled app reports **0.1.0** in `desktop/app/tauri.conf.json`. Product docs still talk about 0.6.x. That mismatch is real. If someone asks “am I on the new version?”, check the **features** (Workspaces, customizable shortcuts, named layouts, independent split restore), not the installer version string.

## What Preview 4 includes

- Local agent workspaces (Codex, Claude, PowerShell) with Windows confirmation before launch
- Command search, customizable Ctrl+Shift bindings, optional arrow pane navigation
- Named layouts that reattach **running session IDs only**
- Git **Changes** panel (read-only snapshot)
- Read-only gateway board (jobs, approvals list, activity)
- Runtime Machine controls (stop / maintenance) with Windows confirmation
- Plugin owner approve / enable / action with Windows confirmation
- Optional herdr Cockpit

## What is missing or disabled

| Capability | Status |
| --- | --- |
| Authenticode / public-safe installer | Disabled pending signing (G4) |
| `bundle.active` in tauri.conf | `false` in this tree; installer is a separate NSIS path |
| Desktop **approve / reject / retry / cancel** of gateway jobs | Not offered. Identity is read-only |
| Ask and Score Live | Web session only |
| Job creation | Legacy console (`/console-legacy`) on web |
| Helper add/repair, schedule edit, Drumline UI, Agent Exchange, Connect an AI | Legacy / web console |
| Windows notifications | Off until you turn them on in Settings |
| Deep links | Off until you enable **Open BitCadence links** |
| Arrow-key pane switch | Off by default (Preview 3 behavior is opt-in) |
| CLI install / provider login | Desktop **detects** executables; it does not install or log you in |
| Adopting existing fleet workers into Workspaces | Never. Interactive sessions only |
| Dangerous plugin actions | Refused (no platform user verification) |

## Unsigned installer risks

- Windows SmartScreen / “Unknown publisher”
- Current-user NSIS only; per-user HKCU protocol and AppUserModelId
- Close the desktop before replacing the executable
- Runtime data stays under `~/.mco`; uninstall can keep preferences if you leave the app-data checkbox unchecked

## Failure recovery

If SmartScreen blocks the exe: this preview is unsigned. Run only a build you compiled or received from a trusted local path.

If version still looks like 0.1.0 after a Preview 4 feature drop: expected. Confirm Workspaces + Layouts + Shortcuts instead.
