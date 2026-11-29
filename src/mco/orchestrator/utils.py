"""Shared utility functions for the orchestrator module.

Home for helpers needed by both routes and auth, so neither has to import
the other (breaks the routes <-> auth import cycle).
"""

from datetime import datetime, timezone
from typing import Any, Callable

from mco.config import get_config

# Roles allowed to approve/reject jobs paused at the human-in-the-loop gate.
DEFAULT_APPROVER_ROLES = "owner,admin,human,operator,approver"


def get_approver_roles() -> set:
    """Lower-cased roles permitted to decide approval gates (MCO_APPROVER_ROLES)."""
    raw = get_config().get("MCO_APPROVER_ROLES") or DEFAULT_APPROVER_ROLES
    return {r.strip().lower() for r in raw.split(",") if r.strip()}


def job_org(job: dict) -> str:
    return job.get("org_id") or "default"


def parse_job_timestamp(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        ts = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


def eligible_since(
    job: dict, *, parse: Callable[[Any], datetime | None] = parse_job_timestamp,
) -> datetime | None:
    """Start of eligibility, floored at creation even if not_before is earlier."""
    created = parse(job.get("created_at"))
    deferred_until = parse(job.get("not_before"))
    if created is None:
        return deferred_until
    return max(created, deferred_until) if deferred_until is not None else created
