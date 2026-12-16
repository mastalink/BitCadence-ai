# Approvals

Read the pinned request. An enrolled desktop operator can approve or reject it here.

Hash `#/approvals` or `#/approvals/<uuid>`. Deep link `bitcadence://approvals/<id>` only **opens** this screen.

## Queue behavior

- First pending job is pinned so a refresh cannot swap another job under your eyes
- Opening a specific id shows that job first
- If the pinned job leaves the queue: “The request you were reading is no longer waiting” + **Show the next one**
- Truncated read: “Showing N pending decisions from a limited read”
- Empty: “Nothing needs your OK.” (plain) / “The approval queue is empty.” (expert)
- **Recent decisions** (up to 6 jobs that have `approved_by` and are no longer `needs_approval`)

## Desktop vs web

Desktop job actions show a Windows confirmation before sending the decision. The gateway checks the operator’s scope and the job’s current status.

If the queue fails: last successful list may still show, with a warning. The gateway checks each decision independently of the displayed queue.
