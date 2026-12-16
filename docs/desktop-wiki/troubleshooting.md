# Troubleshooting

**One next action:** match the exact sentence on screen, then run the recovery in the same row.

## Gateway copy (plain / expert)

| Kind | Plain (desktop) | Recovery |
| --- | --- | --- |
| not_enrolled | This desktop isn’t connected to a gateway yet. | Enroll; redirect stdout to a file |
| signed_out | The gateway no longer accepts this desktop. Connect it again. | Re-enroll; revoke the old identity |
| denied | You don’t have permission for that. | Scopes/role on the gateway |
| unavailable | The gateway can’t be reached right now. Trying again. | Wait / Test gateway |
| rejected | The gateway didn’t accept the request. | Check payload / rate limit on web |
| invalid | The gateway sent an answer this app can’t read. | Oversized or unexpected JSON |

## Workspaces

| Symptom | Recovery |
| --- | --- |
| Waiting for Windows… | Complete UAC/confirm |
| Not detected | Install CLI, PATH, restart, Check again |
| Host timeout 10 s | Reconnect; do not blindly repeat a command |
| Forgotten session | New process |
| Layout skipped sessions | Those IDs ended; layout is not a launcher |
| Save layout failed | Device storage; Agents still lists processes |
| Stop / maintenance blocks launch | Machine: leave maintenance or clear stop; Stop does not kill interactive tabs |

## Runtime health

Orange **needs a person**: crashed, stop_active, observing, unknown, etc. Open Machine. Details follow `COPY` in `copy.ts`.

## First run

Esc or Skip still marks the wizard done. Delete `bitcadence.desktop.firstRunCompleted` from the webview origin storage only if you need the wizard again.

## Tray / links / notifications

Windows settings could not be read → restart desktop as the same user. Test notification disabled until Windows notifications are on. Turn link handling off before uninstall.

## Preview unsigned

SmartScreen, 0.1.0 version string, no Authenticode: [unsigned-preview.md](unsigned-preview.md).
