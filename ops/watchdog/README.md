# External watchdog

On a separate watchdog host, share the runtime directory or sync it to that
host. Set `runtime_dir` in the watchdog configuration to the shared or synced
directory so the watchdog can read `heartbeat.json` and `bootstrap-status.json`.

Run `python -m ops.watchdog check --config path/to/watchdog.json` from the
repository on a recurring schedule. Relative runtime paths are resolved
against the config file. The example uses `stdout`. To deliver notifications
to your own endpoint, set `transport` to `webhook` and set `webhook_url`
to an HTTPS URL in your private config. Keep the synced snapshot and the
endpoint private because the plugin's attention text can contain operational
details.

The running runtime includes each trusted, enabled plugin's status and
health probes in its heartbeat. Three failed executions of the same probe
in a row produce a `plugin-probe-failed` alert. A successful probe reporting
`ok` or `degraded` clears the streak. The count also starts again when the
runtime restarts or the plugin is paused or re-approved. A running heartbeat
that carries unreadable monitoring data raises `plugin-monitoring-invalid`.

The watchdog sends nonempty `needs_you` messages through the same transport.
A webhook receives them when a message is new, and again if it clears and
later returns. Alerts repeat on every check and carry the current messages.
`stdout` prints them on every check. Duplicate messages from a plugin's probes
are combined. Paused probes and stale heartbeats supply no plugin
notifications.

Set `daily_digest` to `true` to deliver a JSON `daily-digest` on the first
scheduled check of a UTC day that finds a fresh, validated running heartbeat
from that day in which every enabled probe has a result. The digest includes
the heartbeat timestamp and the most recent observations for enabled probes.
A day without such evidence produces no digest.

Delivered messages and digest dates are recorded in a local
`<config filename>.state.sqlite3` file beside the config. Keep that directory
writable and use one persistent config path per monitored runtime. A delivery
failure is retried on a later eligible check. If a webhook accepts a message
but its response or the local commit is lost, delivery can repeat.

Exit code 1 indicates an active runtime or plugin failure alert. Exit code 2
indicates invalid configuration or failed delivery. A delivered attention
message or digest alone leaves the exit code at 0.

If the bootstrap exhausts its retries, the watchdog may briefly report
`recovery-failed` before Windows Task Scheduler's restart-on-failure policy
relaunches the bootstrap.
