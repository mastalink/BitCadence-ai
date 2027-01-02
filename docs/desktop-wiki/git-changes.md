# Changes (Git)

**One next action:** in a live session, click **Changes**. Read the snapshot. Do not treat it as “only my agent”.

## Steps

1. Focus a session whose folder is a Git working tree (repository **root**, Git for Windows on PATH).
2. **Changes** or command **Review project changes**.
3. **Refresh changes** for a new snapshot.
4. Filter box searches **already listed** paths.

## What you get

Staged, modified, deleted, conflicted, untracked. Whole tree, including other tools.

## Limits

- No submodules
- At most 200 entries
- Stops if Git takes more than 6 seconds or prints more than 256 KiB
- The UI request is only a session ID; native code resolves the project path from the host

## Failure recovery

If the panel is empty or errors: open a real repo root, wait for Git, **Refresh changes**. This view never commits, stages, or pushes.
