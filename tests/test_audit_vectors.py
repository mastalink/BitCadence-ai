"""The shared audit-chain vectors must match the live implementation (docs/architecture/AUDIT-CHAIN.md)."""

import hashlib
import hmac
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("gen_audit_vectors", ROOT / "scripts" / "gen_audit_vectors.py")
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)

FILES = sorted(gen.VECTOR_DIR.glob("*.json"))
VECTORS = {p.stem: json.loads(p.read_bytes()) for p in FILES}
VALID = [n for n, v in VECTORS.items() if v["expected"]["ok"] and v["export"]["events"]]


def test_committed_vectors_are_exactly_what_the_live_code_generates():
    wanted = {name: gen.render(v) for name, v in gen.build().items()}
    assert {p.stem: p.read_bytes() for p in FILES} == wanted


def test_every_required_case_is_present():
    cases = {v["case"] for v in VECTORS.values()}
    assert cases >= {"valid", "broken_link", "reordered", "bad_hmac", "unicode", "numbers"}


@pytest.mark.parametrize("name", sorted(VECTORS))
def test_live_verifier_gives_the_expected_verdict(name):
    vector = VECTORS[name]
    assert gen.verdict(vector["export"], vector["hmac_key"]) == vector["expected"]
    assert gen.canonical_strings(vector["export"]["events"]) == vector["canonical"]


@pytest.mark.parametrize("name", [n for n in VALID if n != "valid_legacy_whole_second"])
def test_spec_formulas_reproduce_hashes_without_the_audit_module(name):
    """Independent restatement of the spec: if this drifts from audit.py, the document is wrong."""
    vector = VECTORS[name]
    previous = ""
    for row, text in zip(vector["export"]["events"], vector["canonical"]):
        content = json.loads(text)
        assert json.dumps(content, sort_keys=True, separators=(",", ":")) == text
        assert set(content) == {"job_id", "event", "actor_id", "actor_role", "detail", "created_at"}
        assert row["prev_hash"] == previous
        assert row["hash"] == hashlib.sha256(f"{previous}\n{text}".encode("utf-8")).hexdigest()
        if vector["hmac_key"]:
            expected = hmac.new(vector["hmac_key"].encode(), row["hash"].encode(), hashlib.sha256).hexdigest()
            assert row["signature"] == expected
        previous = row["hash"]


@pytest.mark.parametrize("name", ["valid_chain", "valid_signed", "unicode_escapes", "numbers_floats"])
def test_editing_any_one_hashed_byte_fails_the_verifier(name):
    """Fault injection: change each byte of each canonical string, hash, link and signature in turn."""
    vector = VECTORS[name]
    key = vector["hmac_key"]
    edits = 0
    for index, row in enumerate(vector["export"]["events"]):
        fields = ["hash", "prev_hash"] + (["signature"] if key else [])
        targets = [(f, row[f]) for f in fields] + [("content", vector["canonical"][index])]
        for field, value in targets:
            for position, char in enumerate(value):
                changed = value[:position] + ("1" if char == "0" else "0") + value[position + 1:]
                if field == "content":
                    try:
                        parsed = json.loads(changed)
                    except ValueError:
                        continue  # no longer JSON: a reader rejects it outright
                    if parsed == json.loads(value) or set(parsed) != set(json.loads(value)):
                        continue  # same data, or a renamed field rather than an edited value
                    bad = {**row, **parsed}
                    if gen.canonical_strings([bad]) == [value]:
                        continue  # another spelling of the same instant (see Timestamps in the spec)
                else:
                    bad = {**row, field: changed}
                events = list(vector["export"]["events"])
                events[index] = bad
                result = gen.verdict({**vector["export"], "events": events}, key)
                assert result["ok"] is False, (name, index, field, position)
                assert result["broken_at"] == index + 1
                edits += 1
    assert edits > 100


def test_editing_one_byte_of_a_vector_file_is_caught(tmp_path, monkeypatch):
    """--check compares bytes, so even an edit that parses to the same data is reported."""
    for path in FILES:
        (tmp_path / path.name).write_bytes(path.read_bytes())
    monkeypatch.setattr(gen, "VECTOR_DIR", tmp_path)
    assert gen.main(["--check"]) == 0

    target = tmp_path / "valid_chain.json"
    original = target.read_bytes()
    stored_hash = VECTORS["valid_chain"]["export"]["events"][0]["hash"].encode()
    flipped = (b"1" if stored_hash[:1] == b"0" else b"0") + stored_hash[1:]
    target.write_bytes(original.replace(stored_hash, flipped, 1))
    edited = json.loads(target.read_bytes())
    assert gen.verdict(edited["export"], edited["hmac_key"])["ok"] is False
    assert gen.main(["--check"]) == 1

    target.write_bytes(original.replace(b"\n", b" \n", 1))
    assert gen.main(["--check"]) == 1
