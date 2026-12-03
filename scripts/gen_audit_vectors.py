"""Generate the shared audit-chain test vectors from the live Python implementation.

The format is specified in docs/architecture/AUDIT-CHAIN.md. Chains are written by the real recording path in
mco.orchestrator.audit (with a fixed clock and a public test key); broken cases are then damaged on purpose, and
every expected verdict is checked against verify_chain before it is written.

    python scripts/gen_audit_vectors.py            # rewrite tests/vectors/audit_chain/
    python scripts/gen_audit_vectors.py --check    # exit 1 if the committed files differ
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import sys
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import mco.localstore as localstore  # noqa: E402
from mco.orchestrator import audit  # noqa: E402

VECTOR_DIR = ROOT / "tests" / "vectors" / "audit_chain"
TEST_KEY = "public-test-key-not-a-secret"
JOB = "job-0001"

REASONS = (  # (text in verify_chain's reason, stable code used by the vectors)
    ("prev_hash mismatch", "prev_hash_mismatch"),
    ("invalid audit timestamp", "invalid_timestamp"),
    ("content hash mismatch", "content_hash_mismatch"),
    ("signature mismatch", "signature_mismatch"),
    ("checkpoint signature", "checkpoint_signature"),
    ("deleted audit tail", "checkpoint_truncated"),
    ("checkpoint head", "checkpoint_head_mismatch"),
)


class _Query:
    """Just enough of the table client for the recording path."""

    def __init__(self, rows: list):
        self.rows, self.filters, self.pending = rows, [], None

    def select(self, *_):
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def order(self, *_, **__):
        return self

    def insert(self, record):
        self.pending = record
        return self

    def execute(self):
        if self.pending is not None:
            self.rows.append(copy.deepcopy(self.pending))
            data = [self.pending]
        else:
            data = [r for r in self.rows if all(r.get(c) == v for c, v in self.filters)]
            data = sorted(data, key=lambda r: r["created_at"])
        return type("Result", (), {"data": copy.deepcopy(data)})()


class _Store:
    def __init__(self):
        self.rows: list = []

    def table(self, _name):
        return _Query(self.rows)


@contextmanager
def _patched(key: str | None, clock: list[str] | None = None):
    """Pin the signing key and clock so output does not depend on the machine."""
    saved_key, saved_now = audit._audit_hmac_key, localstore._now_iso
    audit._audit_hmac_key = lambda: key.encode("utf-8") if key else None
    if clock is not None:
        ticks = iter(clock)
        localstore._now_iso = lambda: next(ticks)
    try:
        yield
    finally:
        audit._audit_hmac_key, localstore._now_iso = saved_key, saved_now


def _stamp(second: int) -> str:
    return f"2026-01-02T03:04:{second:02d}.000001+00:00"


def _chain(events: list[tuple], key: str | None = None, clock: list[str] | None = None) -> list[dict]:
    """Rows written by the live recorder. events = (name, actor_id, actor_role, detail)."""
    store = _Store()
    with _patched(key, clock or [_stamp(i) for i in range(len(events))]):
        for name, actor_id, actor_role, detail in events:
            audit.record_event(store, JOB, name, actor_id, actor_role, detail)
    return [{"id": i, **row} for i, row in enumerate(store.rows, 1)]


def _checkpoint(rows: list[dict], key: str = TEST_KEY) -> dict:
    store = _Store()
    store.rows = copy.deepcopy(rows)
    with _patched(key):
        return audit.make_checkpoint(store, JOB)


def verdict(export: dict, key: str | None) -> dict:
    """verify_chain's answer for one export, reduced to the fields every verifier must agree on."""
    with _patched(key):
        report = audit.verify_chain(None, export["job_id"], export.get("checkpoint"), events=export["events"])
    reason = None
    if report["reason"] is not None:
        reason = next(code for text, code in REASONS if text in report["reason"])
    return {"ok": report["ok"], "count": report["count"], "broken_at": report["broken_at"],
            "reason": reason, "signed": report["signed"]}


def canonical_strings(rows: list[dict]) -> list:
    """The exact text each row contributes to its hash (null when the timestamp cannot be normalised)."""
    out = []
    for row in rows:
        try:
            out.append(audit._canonical(audit._content_of(row)))
        except (ValueError, TypeError):
            out.append(None)
    return out


def _vector(name, case, description, rows, *, key=None, checkpoint=None, ok=True, broken_at=None, reason=None):
    export = {"format": "bitcadence.audit-chain", "version": 1, "job_id": JOB, "events": rows}
    if checkpoint is not None:
        export["checkpoint"] = checkpoint
    expected = {"ok": ok, "count": len(rows), "broken_at": broken_at, "reason": reason, "signed": key is not None}
    actual = verdict(export, key)
    if actual != expected:
        raise AssertionError(f"{name}: live implementation says {actual}, vector expects {expected}")
    return {"name": name, "case": case, "description": description, "hmac_key": key,
            "export": export, "canonical": canonical_strings(rows), "expected": expected}


def _legacy_rows() -> list[dict]:
    """An older writer hashed whole-second timestamps without a fraction. The live writer no longer does."""
    rows, prev = [], audit.GENESIS_HASH
    for i, name in enumerate(("created", "leased"), 1):
        content = {"job_id": JOB, "event": name, "actor_id": "worker-1", "actor_role": "builder", "detail": {},
                   "created_at": f"2026-01-02T03:04:0{i}+00:00"}
        digest = hashlib.sha256(f"{prev}\n{audit._canonical(content)}".encode("utf-8")).hexdigest()
        rows.append({"id": i, **content, "prev_hash": prev, "hash": digest})
        prev = digest
    return rows


def build() -> dict[str, dict]:
    life = [("created", "operator-1", "admin", {"title": "demo"}),
            ("leased", "worker-1", "builder", {"attempt": 1}),
            ("status:completed", "worker-1", "builder", {"ok": True, "note": None})]
    rows = _chain(life)
    signed = _chain(life, key=TEST_KEY)
    out: list[dict] = []
    add = lambda *a, **k: out.append(_vector(*a, **k))  # noqa: E731

    add("valid_empty", "valid", "A job with no events.", [])
    add("valid_single", "valid", "One event linked to the empty genesis hash.", _chain(life[:1]))
    add("valid_chain", "valid", "Three linked events.", rows)
    add("valid_signed", "valid", "Every row carries an HMAC and the verifier holds the key.", signed, key=TEST_KEY)
    add("valid_signed_no_key", "valid", "Signed rows read without a key: signatures are not checked.", signed)
    add("valid_checkpoint", "valid", "Signed chain with a matching checkpoint of its first two events.",
        signed, key=TEST_KEY, checkpoint=_checkpoint(signed[:2]))
    add("valid_unstored_columns", "valid", "Storage-only columns may differ without changing any hash.",
        [{**r, "id": r["id"] + 900, "org_id": "other", "outbox_id": "x", "canonical_content": "ignored"}
         for r in rows])
    add("valid_timestamp_forms", "valid", "The same instants written with Z or a numeric offset.",
        [{**rows[0], "created_at": rows[0]["created_at"].replace("+00:00", "Z")},
         {**rows[1], "created_at": "2026-01-02T05:04:01.000001+02:00"}, rows[2]])
    add("valid_clock_regression", "valid", "The clock went backwards; the writer bumped the later timestamp.",
        _chain(life[:2], key=TEST_KEY, clock=[_stamp(30), _stamp(10)]), key=TEST_KEY)
    add("valid_legacy_whole_second", "valid", "Legacy hashes over a timestamp with no fraction.", _legacy_rows())
    add("valid_null_fields", "valid", "Unknown actor, empty detail.", _chain([("restore_fenced", None, None, None)]))

    add("unicode_text", "unicode", "Non-ASCII, astral, combining and right-to-left text, in values and keys.",
        _chain([("created", "wörker-é", "管理者", {
            "emoji": "\U0001F600", "composed": "é", "decomposed": "é", "rtl": "שלום",
            "separators": "  ", "bmp_high": "￿"})]))
    add("unicode_escapes", "unicode", "Quotes, backslashes, slashes, control characters, DEL and NUL.",
        _chain([("created", "a\"b\\c/d", "r", {"controls": "\b\t\n\f\r\x00\x1f\x7f", "html": "<&>"})]))
    add("unicode_key_order", "unicode", "Keys sort by code point, which differs from UTF-16 order here.",
        _chain([("created", "a", "r", {"\U0001F600": 1, "～": 2, "z": 3, "A": 4, "a": 5, "10": 6, "9": 7,
                                       "nested": {"b": [{"d": 1, "c": 2}], "a": []}})]))
    add("numbers_integers", "numbers", "Integers beyond 2^53 and 2^64 stay exact.",
        _chain([("created", "a", "r", {"zero": 0, "neg": -1, "i53": 2**53 + 1, "i64": 2**63 - 1,
                                       "i128": 2**100, "bool": False, "text": "1"})]))
    add("numbers_floats", "numbers", "Float spellings: .0 suffix, signed zero, exponent thresholds, extremes.",
        _chain([("created", "a", "r", {"one": 1.0, "tenth": 0.1, "negzero": -0.0, "small_plain": 0.0001,
                                       "small_exp": 1e-05, "tiny": 1e-07, "big_plain": 1e15, "big_exp": 1e16,
                                       "max": 1.7976931348623157e308, "min": 5e-324,
                                       "sum": 0.30000000000000004})]))

    missing = copy.deepcopy([rows[0], rows[2]])
    add("broken_link", "broken_link", "The middle event was deleted.", missing,
        ok=False, broken_at=2, reason="prev_hash_mismatch")
    add("broken_genesis", "broken_link", "The first event was deleted.", copy.deepcopy(rows[1:]),
        ok=False, broken_at=1, reason="prev_hash_mismatch")
    add("reordered", "reordered", "The second and third events were swapped.",
        copy.deepcopy([rows[0], rows[2], rows[1]]), ok=False, broken_at=2, reason="prev_hash_mismatch")

    def damaged(source, index, **changes):
        bad = copy.deepcopy(source)
        bad[index].update(changes)
        return bad

    add("edited_event", "edited", "An event name was changed.", damaged(rows, 1, event="approved"),
        ok=False, broken_at=2, reason="content_hash_mismatch")
    add("edited_detail", "edited", "A detail value changed type from true to 1.",
        damaged(rows, 2, detail={"ok": 1, "note": None}), ok=False, broken_at=3, reason="content_hash_mismatch")
    add("edited_job_id", "edited", "A row claims another job.", damaged(rows, 0, job_id="job-0002"),
        ok=False, broken_at=1, reason="content_hash_mismatch")
    add("naive_timestamp", "edited", "A timestamp without a zone is rejected.",
        damaged(rows, 1, created_at="2026-01-02T03:04:01.000001"), ok=False, broken_at=2, reason="invalid_timestamp")

    add("bad_hmac", "bad_hmac", "One signature was altered; hashes are intact.",
        damaged(signed, 1, signature="0" * 64), key=TEST_KEY, ok=False, broken_at=2, reason="signature_mismatch")
    add("wrong_key", "bad_hmac", "The chain was signed with a different key.",
        _chain(life, key="some-other-test-key"), key=TEST_KEY, ok=False, broken_at=1, reason="signature_mismatch")
    add("missing_signature", "bad_hmac", "Unsigned rows fail when the verifier holds a key.",
        rows, key=TEST_KEY, ok=False, broken_at=1, reason="signature_mismatch")

    head = _checkpoint(signed)
    add("checkpoint_truncated_tail", "checkpoint", "The last event was removed after the checkpoint.",
        signed[:2], key=TEST_KEY, checkpoint=head, ok=False, reason="checkpoint_truncated")
    add("checkpoint_bad_signature", "checkpoint", "The checkpoint count was edited.",
        signed, key=TEST_KEY, checkpoint={**head, "count": 2}, ok=False, reason="checkpoint_signature")
    other = _chain([("created", "operator-2", "admin", {}), *life[1:]], key=TEST_KEY)
    add("checkpoint_head_differs", "checkpoint", "A consistent, re-signed history that is not the checkpointed one.",
        other, key=TEST_KEY, checkpoint=head, ok=False, reason="checkpoint_head_mismatch")

    return {v["name"]: v for v in out}


def render(vector: dict) -> bytes:
    """ASCII only and LF only, so the bytes are the same on every platform."""
    return (json.dumps(vector, indent=2, ensure_ascii=True, allow_nan=False) + "\n").encode("ascii")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="compare only; do not write")
    args = parser.parse_args(argv)
    wanted = {f"{name}.json": render(v) for name, v in build().items()}
    present = {p.name: p.read_bytes() for p in VECTOR_DIR.glob("*.json")}
    if args.check:
        stale = sorted(n for n in wanted.keys() | present.keys() if wanted.get(n) != present.get(n))
        for name in stale:
            print(f"stale: {name}")
        return 1 if stale else 0
    VECTOR_DIR.mkdir(parents=True, exist_ok=True)
    for name in present.keys() - wanted.keys():
        (VECTOR_DIR / name).unlink()
    for name, data in wanted.items():
        (VECTOR_DIR / name).write_bytes(data)
    print(f"wrote {len(wanted)} vectors to {VECTOR_DIR.relative_to(ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
