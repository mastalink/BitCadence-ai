# Approvals

**One next action:** on desktop, **read** the pinned request. Approve it in `/console` (or ask someone with a deciding identity).

Hash `#/approvals` or `#/approvals/<uuid>`. Deep link `bitcadence://approvals/<id>` only **opens** this screen.

## Queue behavior

- First pending job is pinned so a refresh cannot swap another job under your eyes
- Opening a specific id shows that job first
- If the pinned job leaves the queue: “The request you were reading is no longer waiting” + **Show the next one**
- Truncated read: “Showing N pending decisions from a limited read”
- Empty: “Nothing needs your OK.” (plain) / “The approval queue is empty.” (expert)
- **Recent decisions** (up to 6 jobs that have `approved_by` and are no longer `needs_approval`)

## Desktop vs web

Desktop lists the queue and job text. It does **not** send approve/reject. Native plugin/runtime confirms are a different path ([Plugins](plugins.md), [Machine](machine.md)).

If the queue fails: last successful list may still show, with a warning. The gateway re-checks each decision on the web.
