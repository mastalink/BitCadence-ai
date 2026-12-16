# Desktop vs web

**One next action:** if you need to **approve a gateway job** or **create a job**, use `/console` (or `/console-legacy`). If you need a local terminal, use the desktop.

| | Desktop | Web (`/console`) |
| --- | --- | --- |
| Entry | `ui/src/main.tsx` + Tauri | `ui/src/main.web.tsx` |
| Reads | Native IPC allowlist | Same-origin HTTP |
| Sign-in | Credential in Windows store; never in the webview | Cookie or saved access token |
| Job decisions | None (read-only) | Approve, reject, retry, cancel |
| Push | Gateway events; poll 10 s connected | WebSocket; poll 30 s connected |
| Push down | Both poll every 4 s and say so | Same |
| Default screen | Workspaces | Now |
| Workspaces / Agents / Connections | Yes | Hidden (link → Now) |
| Plugins | Yes | Hidden |
| Machine | Yes | “Desktop only” card |
| Cockpit | If herdr found | No |
| Ask / Score Live | No (no web session) | Yes when signed in |
| Alerts / tray / deep links | Yes | No |
| Job list | 500 most recent | Same |

Unknown hash → Now. Ask/Score Live without a session → Now. Plugins without a plugin transport → Now. Cockpit when herdr missing → Now.
