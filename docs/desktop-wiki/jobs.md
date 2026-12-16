# Jobs

Use **New job** to enter instructions and choose a worker role or a specific worker ID. Open an existing job for approval, retry, or reassignment when its status permits.

Hash `#/jobs` or `#/jobs/<uuid>`.

## Controls

- Search jobs
- Order: Priority then oldest, Newest first, Oldest first, Status, Assigned role, Title A–Z
- Filters: All, Active, Needs approval, Waiting, Done, Problems
- **Show more** (pages of 50)
- Status line: “N of M recent jobs” (M is at most 500)

View is stored in `sessionStorage` key `bitcadence.job_view`.

Web only: **Create a job in the legacy console**.

## Job detail

Title, status, progress, assignment, timestamps, description, error, result, event history.

**Desktop:** no Approve / Reject / Retry / Cancel. The identity cannot `decide`.

**Web:** those buttons appear when the job status allows them (`needs_approval` for approve/reject; failed/rejected/halted for retry).

If the job is not in the recent 500 and desktop has no per-job fetch: “This job is not in the recent list this app can read.”
