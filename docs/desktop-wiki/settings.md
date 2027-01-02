# Settings

**One next action:** pick a theme and wording you can scan. Then decide tray, notifications, and links.

Hash `#/settings`.

## Theme

Match the system / Light / Dark. Also via Commands.

## Wording

**Plain** (everyday) or **Expert** (identifiers, HTTP codes). Screen **titles** stay the same.

## This computer (desktop)

- **Keep running in the tray when closed** — quit from the tray. Second launch focuses the running window. Quitting never stops the runtime.
- **Windows notifications** — only when the window is not focused; text is fixed in native code. Off until enabled.
- **Open BitCadence links in this app** — `bitcadence://open/<now|jobs|approvals|activity|machine|cockpit|settings>`, `bitcadence://jobs/<uuid>`, `bitcadence://approvals/<uuid>`. A link **only selects a screen**.
- **Send a test notification** (needs notifications on)

HKCU keys (removed when you turn the options off):

- `Software\Classes\bitcadence`
- `Software\Classes\AppUserModelId\org.bitcadence.desktop`

Turn them off before removing the app.

Web Settings replace this fieldset with gateway session / access token (shared with `/console-legacy`) plus a link to the legacy console.

Workspace shortcut customization is **Shortcuts** on Workspaces, not this page.
