# Preview 6: prepare work before you step away

Use **Now → Before you step away** to review a bounded plan for local Overture. This guide describes the Preview 6 autonomous-work contract. It requires a compatible gateway and explicit owner configuration. Earlier preview guides describe their own features; installing an older version does not add this flow.

## Starter: decide exactly what may happen

Think of this as a short list of helpers with a hard limit. Pick the named workers allowed to take the work, the number of managed claims, and the amount of new spending allowed. A claim is permission to attempt one unit of managed work. It is not proof that the task finished.

Example owner configuration: **named pool only, 24 managed claims, $0 new spend**. Existing included subscriptions are accounted for separately. A $0 new-spend limit does not mean that subscriptions are free, or that the UI has measured your actual provider bill.

## What the limits cover

Machine displays the daily totals. Your local gateway administrator sets the worker list and limits in `overture-policy.json` beside the local database. Only listed workers in the default organization are metered. The gateway reserves the larger of the configured worker amount and the job's declared `input_payload.max_cost_cents` at claim time. A claim uses its reservation even if the job later fails. A fresh attempt needs a new reservation.

The gateway cannot see an undeclared provider charge. Enable only included plans or workers with their own enforced cost ceilings. Set billing limits at the provider too. When a limit is reached, existing leases can finish and new claims wait. Manual work outside the board is separate.

## Before you step away

1. Open **Now**, then **Before you step away**. Read the checklist, then choose **Dispatch and quotas** to open Machine.
2. Verify that local Overture and its gateway support the flow. Confirm the owner configuration is present.
3. Check that every eligible worker is in the named pool. A visible worker outside that pool is not implicitly authorized.
4. Read the managed-claim cap and reserved-spend cap. In the example, stop at 24 claims and permit no new spending.
5. Review which tasks are approved for equivalent reassignment and which depend on a particular worker or identity.
6. Inspect existing work. Leave active leases with their current owners.
7. Check **Approvals** for decisions that require you. If compatibility, ownership, or required evidence is missing, resolve it before relying on unattended work.

## Everyday: understand Machine while you are away

Machine reports the **UTC managed claim count** and **reserved cents**. These are control and reservation measurements. They are not actual billing, subscription usage, or proof that a provider charged you. UTC can cross midnight at a different local time. Read the UTC reporting window before comparing counts across a day boundary.

When you return, compare the plan with claims, worker state, and job results. A reserved amount may differ from what a provider ultimately bills. Use the provider's own billing record for actual charges.

## Advanced: quota exhaustion and equivalent siblings

If one worker has exhausted its quota, reassignment may target an **equivalent, approved sibling** within the named pool. The replacement must fit the task's existing authorization and capabilities. Similar model names alone do not establish equivalence.

Never move an active lease. Never move identity-bound work, such as a task authorized for one specific account or worker identity. An exhausted quota does not authorize a broader pool, a paid substitute, a new grant, or a change in task scope. If there is no eligible sibling, leave the work waiting for its owner.

## Expert: one evidence-bound recovery

A recovery is allowed **once**, after **120 seconds**, only when all required evidence agrees:

- The matching terminal has exited.
- Prior host-launch proof identifies that same attempt.
- The attempt was **never leased**.

A silent terminal, missing UI row, slow provider, or connection failure does not meet these conditions by itself. Match attempt identity and host evidence before deciding. If the attempt was leased at any point, do not use this recovery path. Do not repeat recovery after the single allowed attempt.

## Diagnose before changing the plan

| What you see | What to establish | Next step |
| --- | --- | --- |
| Pool has no eligible worker | Quota and approved equivalence within the named pool | Wait when no approved sibling qualifies |
| Machine shows reserved cents | Reservation window and configured cap | Compare actual charges in the provider billing record |
| Claims changed after local midnight | UTC accounting window | Compare the same UTC period |
| Worker looks quiet | Terminal exit, matching launch evidence, and lease history | Preserve ownership unless every recovery condition is met |
| Plan controls are absent | Installed version, gateway compatibility, owner configuration | Use supported version guidance; do not infer unattended readiness |
| A task is still active | Current lease holder and job history | Keep the active lease with its owner |

## Reduce desk time without losing the thread

Write a clear outcome and completion check before leaving. Keep the pool small and explicit. Use the bounded plan to avoid watching terminals, then review recorded results when you return. Treat claims, reservations, leases, and completed results as separate facts.

Related: [Now](now.md), [Machine](machine.md), [Jobs](jobs.md), [Fleet](fleet.md), and [earlier preview limits](unsigned-preview.md).
