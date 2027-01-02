# Every desktop route: starter to expert

Choose a screen below. **Starter** uses plain steps. **Practice** solves a real task. **Expert** explains system limits and evidence. These are source-checked walkthroughs, not a claim of a completed live run. Actions that launch, stop, decide, or change settings can affect real work.

## Find the right screen

| Screen | App route | Detailed controls |
| --- | --- | --- |
| Workspaces | `#/workspaces` | [Workspaces](workspaces.md) |
| Agents | `#/agents` | [Agents](agents.md) |
| Connections | `#/connections` | [Connections](connections.md) |
| Now | `#/now` | [Now](now.md) |
| Jobs | `#/jobs` | [Jobs](jobs.md) |
| Approvals | `#/approvals` | [Approvals](approvals.md) |
| Activity | `#/activity` | [Activity](activity.md) |
| Governance | `#/governance` | [Governance](governance.md) |
| Portfolio | `#/portfolio` | [Portfolio](portfolio-helpers-schedules.md) |
| Helpers | `#/helpers` | [Helpers](portfolio-helpers-schedules.md) |
| Schedules | `#/schedules` | [Schedules](portfolio-helpers-schedules.md) |
| Plugins | `#/plugins` | [Plugins](plugins.md) |
| Machine | `#/machine` | [Machine](machine.md) |
| Cockpit | `#/cockpit` | [Cockpit](cockpit.md) |
| Settings | `#/settings` | [Settings](settings.md) |

Routes are addresses inside the app, not links that launch processes. Jobs and Approvals can also carry a job UUID. The desktop starts at Workspaces when no route is provided. Unknown or unavailable routes fall back to Now.

## Workspaces

**Grade 7** Open a folder, launch one agent, and ask it to explain a file without editing it.

**High school practice** Rename the tab by task; split with a second live session to compare output, then return to one pane.

**College and graduate level** A session belongs to the folder selected at launch. A switch of project does not stop other processes. The host retains up to 512 KiB per session and up to 12 sessions; old output can fall out of the buffer.

**If something goes wrong:** If input pauses after a host timeout, reconnect and read output before repeating commands.

**Save desk time:** Use focus mode and Detach while waiting.

[Controls, keyboard details, and limits](workspaces.md).

**PhD experiment** Open two disposable folders containing different marker files. Switch tabs and verify that each session still reads only its intended marker. Record the working directory separately from the selected tab.

## Agents

**Grade 7** Find one running session and choose Open session.

**High school practice** Move between projects through All sessions instead of launching duplicate agents. Read output for ended sessions.

**College and graduate level** The catalog covers desktop-hosted sessions. It does not adopt fleet workers. Sign-out, restart, or host loss can end sessions. A familiar name is not proof of the same process.

**If something goes wrong:** If a prior session is unavailable, a fresh launch creates a new process; recover project state from files.

**Save desk time:** Reuse the running session instead of repeating setup.

[Controls, keyboard details, and limits](agents.md).

**PhD experiment** Detach and reconnect during numbered output. Compare the recovered sequence with the original log. Report any missing prefix separately from gaps within the retained buffer.

## Connections

**Grade 7** Read runtime health, board access, and local CLI availability separately.

**High school practice** Use Test gateway once, then compare its message with Machine and the board.

**College and graduate level** Runtime availability, gateway enrollment, and provider CLI login are separate prerequisites. A local workspace can work without gateway access. Enrollment scopes control board capabilities.

**If something goes wrong:** Match not enrolled, signed out, denied, or unavailable to the troubleshooting table. Do not paste credentials into a terminal transcript.

**Save desk time:** Diagnose the failed layer before changing configuration.

[Controls, keyboard details, and limits](connections.md).

**PhD experiment** Simulate an offline gateway while the runtime is healthy in a test environment. Identify which controls still work locally. Check that reconnecting does not create another job.

## Now

**Grade 7** Open the first item under What needs you.

**High school practice** Resolve one decision, refresh, and check what remains before switching projects.

**College and graduate level** Lists show up to 20 attention items and 20 running jobs. A plus sign indicates a limited read. Plugin or approval read failures must be resolved before treating the list as empty.

**If something goes wrong:** Use Commands → Refresh now or Connections → Test gateway.

**Save desk time:** Make this your brief supervision check instead of watching every terminal.

[Controls, keyboard details, and limits](now.md).

**PhD experiment** Create a pending job and a running job with no progress. After ten minutes, compare the attention list with their actual states. Neither warning should change ownership.

## Jobs

**Grade 7** Search for a known title, open it, and read its status and result.

**High school practice** Filter Problems or Needs approval; choose a sort, then inspect assignment and event history. For a new job, state the desired result and completion check.

**College and graduate level** The board reads up to 500 recent jobs and shows 50 at a time. Search filters this read, not an unlimited archive. Operator enrollment and current status govern mutations; native confirmation precedes changes.

**If something goes wrong:** If a deep-linked job is absent, check the broader web view. After a timeout inspect existing state before creating or retrying again.

**Save desk time:** Write acceptance criteria once; review the recorded result when work finishes.

[Controls, keyboard details, and limits](jobs.md).

**PhD experiment** Submit one inert request and disconnect after acceptance. Search for its ID before retrying. Count distinct IDs to detect accidental duplicate work.

## Approvals

**Grade 7** Read the pinned request, its target, and its requested effect.

**High school practice** Approve or reject only the request you intend, complete Windows confirmation, and inspect the new state.

**College and graduate level** The selected request stays pinned across refreshes. A link only opens it. Gateway scope and current status are checked independently of the cached queue. Recent decisions show up to six decided jobs.

**If something goes wrong:** If the request is no longer waiting, read the notice and choose Show the next one. A stale list is not authority to act.

**Save desk time:** Handle a bounded batch of decisions rather than checking constantly.

[Controls, keyboard details, and limits](approvals.md).

**PhD experiment** On an isolated board, try the same decision twice. Check that only one transition releases work and that the actor is recorded. Repeat with a read-only identity.

## Activity

**Grade 7** Read the newest event and its timestamp.

**High school practice** Follow a known job through recent events, then inspect its actual result in Jobs.

**College and graduate level** This is a read-only feed of up to 200 gateway events. It is a bounded observation, not a complete forensic archive or proof that omitted events never occurred.

**If something goes wrong:** Read the problem card and use Refresh now. Preserve the exact error for diagnosis.

**Save desk time:** Use events to answer a specific question instead of watching a continuous feed.

[Controls, keyboard details, and limits](activity.md).

**PhD experiment** Compare the displayed order with the recorded UTC sequence after a reconnect. Distinguish replayed display rows from duplicate job transitions using event IDs.

## Governance

**Grade 7** Read one pending gate and one recent decision.

**High school practice** Compare who decided with the matching job history.

**College and graduate level** This desktop view summarizes gates and audit information. Standing grants and Score governance editing belong to the supported web or legacy console. It does not replace the Approvals decision screen.

**If something goes wrong:** If you need to decide a request, open Approvals and verify its current state.

**Save desk time:** Review governance after a meaningful decision rather than reopening every detail.

[Controls, keyboard details, and limits](governance.md).

**PhD experiment** Compare two otherwise identical test jobs on opposite sides of a gate. Verify both the blocked action and a permitted control action.

## Portfolio

**Grade 7** Choose a project and read its milestone and queue summary.

**High school practice** Use flow flags to identify which project needs a closer look, then open its relevant jobs.

**College and graduate level** The report is read on entry and remounts on Refresh now. GPU running or waiting counts are reported when present. A project summary does not establish a specific job outcome.

**If something goes wrong:** Refresh before diagnosing a mismatch and compare timestamps and job IDs.

**Save desk time:** Use the summary to choose the next project to inspect.

[Controls, keyboard details, and limits](portfolio-helpers-schedules.md).

**PhD experiment** Sample one job from each project. Compare the underlying status and update time with the aggregate before drawing conclusions from totals.

## Helpers

**Grade 7** Read a helper’s health and reported problem.

**High school practice** Compare the helper report with job assignment and Machine worker presence.

**College and graduate level** Desktop provides a report. Adding or repairing a helper uses web or legacy controls. Provider connectivity, worker presence, and successful job completion are separate observations.

**If something goes wrong:** Refresh the report; diagnose the exact helper or worker instead of starting duplicates.

**Save desk time:** Investigate only helpers tied to blocked work.

[Controls, keyboard details, and limits](portfolio-helpers-schedules.md).

**PhD experiment** Compare worker presence, lease ownership and actual results. Record false positives when a connected worker has no capacity.

## Schedules

**Grade 7** Read the next planned occurrence and its timezone context.

**High school practice** Inspect the seven-day forecast and compare expected jobs with the board.

**College and graduate level** Desktop displays the schedule list and gateway forecast. Editing and calendar navigation are web or legacy capabilities. A forecast is not proof of execution.

**If something goes wrong:** Refresh a stale view. Check the resulting job and history before assuming a scheduled run happened.

**Save desk time:** Use recurring tasks for well-defined work and inspect outcomes at planned intervals.

[Controls, keyboard details, and limits](portfolio-helpers-schedules.md).

**PhD experiment** In a disposable schedule, compare the next three expected UTC instants with local clock times around a daylight-saving change. Record skipped and repeated times.

## Plugins

**Grade 7** Read a plugin’s identity, declared commands, and changed files.

**High school practice** Compare approved and current hashes before Approve, then complete the native confirmation. Pause a trusted plugin when needed.

**College and graduate level** Owner setup uses the native Windows credential store and plugin-owner.toml. Review grants are single use and last 30 seconds. Views render through the closed component format. Dangerous actions are refused.

**If something goes wrong:** Credential unavailable, confirmation cancelled, and runtime refused require different recovery. Read Machine logs for a runtime refusal.

**Save desk time:** Approve a specific reviewed version; do not repeatedly reapprove an unexplained change.

[Controls, keyboard details, and limits](plugins.md).

**PhD experiment** Compare startup with the optional integration available and unavailable. Verify that unrelated local controls remain usable without granting more access.

## Machine

**Grade 7** Read runtime state, worker presence, quota freshness, and recent logs.

**High school practice** For a stopped enrolled worker, inspect Check setup and recovery. Review the proposed repair before confirming.

**College and graduate level** Local supervised processes and gateway board presence are separate evidence. Quota rows distinguish current and last reported values. A background-start handoff to Windows is not a returned worker. Runtime Stop does not kill interactive workspace tabs.

**If something goes wrong:** If presence is unavailable, fix the board read before declaring a worker missing. Use targeted recovery rather than broad restarts.

**Save desk time:** Use quota freshness and worker evidence to decide when intervention is necessary.

[Controls, keyboard details, and limits](machine.md).

**PhD experiment** Give two managed workers one remaining claim on a test board. Race their claims and restart the gateway. The ledger should show one reservation, and the losing job should remain pending.

## Cockpit

**Grade 7** If the tab is present, read the pane list before opening interactive input.

**High school practice** Choose a pane and inspect its last 200 lines. Use Ctrl+Shift+M to leave terminal input.

**College and graduate level** Availability follows absolute herdr path discovery. A missing pinned path hides the tab without fallback. Reading panes does not start a server. Leaving the screen ends the client while server panes keep running. Run a job shows the whole command in Windows confirmation.

**If something goes wrong:** Fix the configured herdr path and refocus the window if the tab disappears. Duplicate pane labels are refused.

**Save desk time:** Use named panes for ongoing work; inspect output when needed.

[Controls, keyboard details, and limits](cockpit.md).

**PhD experiment** Detach the view while a test process prints numbered lines. Reconnect and verify that the process identity and output sequence are preserved within the buffer.

## Settings

**Grade 7** Choose readable wording and a comfortable theme.

**High school practice** Set tray behavior, enable notifications if useful, and send a test notification. Review whether app links should be enabled.

**College and graduate level** Deep links select screens only. Protocol and notification registration are per-user Windows settings. Shortcuts are customized in Workspaces, not here. Closing to tray and quitting have different effects from stopping agents.

**If something goes wrong:** Restart under the same Windows account if settings cannot be read. Turn link handling off before uninstalling.

**Save desk time:** Use plain wording, a consistent theme, and useful alerts to reduce scanning effort.

[Controls, keyboard details, and limits](settings.md).

**PhD experiment** Change one preference, restart the test desktop and compare the saved value. Check that an unrelated setting and job ownership stay unchanged.

## Web-session routes: Ask and Score Live

`#/ask` and `#/score-live/<run-id>` require a web session and are hidden from desktop navigation. Ask turns a request into a proposed plan; read the steps before authorizing the work. Score Live follows a run, not every terminal session. A draft plan has not executed. Use the [Ask guide](/wiki/Ask.html), [Live Score guide](/wiki/Score-live.html), and [Score contracts](/wiki/scores-and-autonomy.html) for progression from a small request to governed autonomy. If these routes take you to Now, verify that you are in the signed-in web build and that the run ID is valid.

## Controls that cross several screens

[Commands and shortcuts](commands-and-shortcuts.md) cover navigation, theme, wording, refresh, notifications, job lookup, and workspace actions. [Layouts](layouts.md) save view state and running IDs. [Git Changes](git-changes.md) reports the whole repository, including other tools' edits. [Alerts](notifications.md) report runtime state transitions and retain the last 20 notices. [First run](quick-start.md) and [unsigned-preview limits](unsigned-preview.md) explain setup and version identity.

## Research-grade diagnosis

For each assertion, ask what was measured, when, and over what scope. Reconnection may replay terminal bytes; a fresh screen may still show a bounded board snapshot. Compare session identity, job identity, process lifetime, and gateway status separately. Reproduce problems with disposable projects and non-mutating requests before attempting recovery against important work. Report fixture checks separately from installed-app behavior, provider behavior, and live-job evidence.
