# Choose your learning path

You do not need to know how agents work to begin. An **agent** is an AI program that can work in a folder. A **job** is a recorded request on the shared board. A local terminal session and a board job have separate lives.

## Grade 7 / Get your first answer in 15 minutes

1. Read [first launch](quick-start.md). Open one folder you trust.
2. Launch one installed agent. Read the Windows confirmation before accepting.
3. Ask: “Read this project and explain how to run it. Do not edit files.”
4. Read the answer. Confirm that its named files exist before using its advice.
5. Use **Detach** to leave the process running, then find it in [Agents](agents.md). Use **Stop** only when you intend to end it.

Success means you can find your project, understand the answer, and return to the same session. A running tab alone does not prove a task is complete.

## High school / Finish work with fewer interruptions

1. Give one task with an outcome: “Find why the settings form fails; show a small fix and the check that proves it.”
2. Keep related tabs in one project. Rename them by purpose, such as “fix” and “review.”
3. Use [split panes](workspaces.md) only when comparing two things. Use focus mode while reading.
4. Inspect [Git Changes](git-changes.md), including files changed by other tools. Ask for the relevant validation result.
5. Save a [layout](layouts.md). Detach when waiting. Return through Agents or Commands.
6. If the task is on the board, inspect its result and event history in [Jobs](jobs.md).

## College / Supervise several projects

Use [Portfolio](portfolio-helpers-schedules.md) for project flow, [Now](now.md) for decisions, and [Machine](machine.md) for local runtime evidence. Use [fleet guidance](fleet.md) to distinguish interactive agents from supervised workers. Match a reported problem to one job ID, one worker, and one timestamp before taking action. A healthy process and a completed result answer different questions.

## Graduate level / Reason from evidence

Treat the UI as an observation of several systems, each with a refresh time and limited read size. The [route walkthroughs](route-walkthroughs.md) describe these limits. A missing row does not prove no work exists; an approval queue failure does not prove there is nothing to approve. After a timeout, inspect the existing request before resubmitting. After a reconnect, inspect replayed output before repeating a command.

For an incident, record the route, exact message, source/build version, timestamp, job or session ID, scope of the read, and the smallest reproduction. Compare transport behavior in [Desktop vs web](desktop-vs-web.md). Keep credentials out of reports. Use the [complete CLI reference](/wiki/mco-cli-reference.html) for exact command syntax rather than guessing flags.

## PhD / Test a claim about reliability

Try the [screen-by-screen experiments](route-walkthroughs.md) on a disposable board. Start with the same small task twice. In the second run, change one condition, such as a delayed approval. Predict the event sequence first. Record the job ID, UTC time, worker, lease history, terminal state and independent output check. A completed status alone cannot establish correctness.

For a larger comparison, randomly alternate configurations on equivalent tasks. Report duplicate claims, missing results, median time to completion, long-tail delay and human interventions per verified result. Count timeouts and preserve unfinished trials. Record provider limits and model versions so a quota reset does not masquerade as an improvement.

## Preview 6: work while you step away

Use the [autonomous-work guide](autonomous-work.md) for **Now → Before you step away**, named pools, UTC managed claims, reserved cents, quota exhaustion, and evidence-bound recovery. It explains the example limit of 24 claims and $0 new spend separately from included subscriptions.

## Use the keyboard comfortably

Outside a terminal, **Ctrl+K** opens Commands. In a terminal, use **Ctrl+Shift+P** by default. Type a page or action, use arrows, then Enter. Esc closes the palette. **Ctrl+Shift+M** leaves terminal input so you can reach pane controls. Tab and Shift+Tab move between regular controls. Change workspace bindings in **Shortcuts** when defaults clash with your tools.

In this help site, **Ctrl+K**, **Cmd+K**, or **/** opens search. Esc closes it. The **Skip to guide** link bypasses navigation. Tables can receive keyboard focus and scroll horizontally on small screens. Browser zoom can enlarge text.

## Spend less time at the desk

- Give an outcome, constraints, and proof of completion in the first request. This reduces follow-up messages.
- Save named layouts for real work patterns. Restore reattaches running sessions; it does not restart agents.
- Enable Windows notifications in [Settings](settings.md) if you want runtime state changes while away from the window. These are not a promise of every job's completion.
- Check Now at chosen intervals instead of watching terminal text. Resolve the item that needs your decision, then leave the app alone.
- Use the existing schedule view to inspect upcoming work. Create or change recurring work only through the supported web controls after reviewing its scope.
- Before leaving, distinguish **Detach**, closing to tray, runtime Stop, and session Stop. They have different effects.

## Learning checkpoints

| Level | You can explain and demonstrate |
| --- | --- |
| Starter | Open the right folder, launch one agent, locate its output |
| Everyday | Compare changes, recover a detached session, restore a layout |
| Advanced | Trace a board job to assignment, decision, and recorded result |
| Expert | Explain incomplete reads, transport boundaries, stale data, and retry risk |

Continue with [every route](route-walkthroughs.md), or choose a task from [Desktop home](Home.md).
