# R1-03 evidence: design system and shell

The pictures are written by `pnpm test:a11y` (`desktop/ui/e2e/shell.spec.ts`): the production build in Microsoft Edge,
under the desktop's content security policy, with the native commands replaced by a test double. CI uploads a fresh set
as the `desktop-visual-snapshots` artifact.

Names are `<state>-<width>-<theme>.png` for widths 1280 and 390, light and dark:

| State | Shows |
|---|---|
| `now-offline` | Shell with the runtime unreachable |
| `settings` | Theme, wording and per-user Windows options |
| `palette` | Ctrl+K command palette |
| `stop-notifications` | A state that waits for a person (orange), with the notification list |

The same run requires no serious or critical axe findings and no sideways scrolling in every pictured state, and on the
Jobs, Approvals and Activity placeholders.

Not shown by these pictures: the tray menu and Windows notification toasts, which are drawn by Windows.
