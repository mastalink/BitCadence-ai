# Cockpit

**One next action:** only open Cockpit if you intend to give the webview keystrokes as you. **Ctrl+Shift+M** leaves the terminal for the pane list.

Desktop only, and **only when herdr is found** at start or on window focus. Lookup order: `BITCADENCE_HERDR`, then `herdr` in `~/.mco/cockpit.toml`, then PATH. Relative paths ignored. A pinned missing path **hides the tab** (no fallback). Hash `#/cockpit`.

## Terminal

`herdr --session <name>` in a Windows pseudoconsole (xterm.js). Headless herdr server starts hidden if needed. Leaving the screen ends the **client** within two seconds; server panes keep running. A window in the tray has not left the screen.

## Panes

Pane list + last 200 lines of one pane. Reading never starts a server.

## Run a job

Labelled pane in the `jobs` workspace. Duplicate label refused. Windows shows the **whole command** before run.

## Recovery

If the tab vanished: herdr path broke. Fix env/config, refocus the window. Tests use `fake-herdr`, not real herdr.
