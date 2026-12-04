"""Bounded, reproducible fuzz coverage for the runtime manifest parser."""

import random
from pathlib import Path

from pydantic import ValidationError

from mco.runtime.plugins.trust import parse_manifest, tomllib

EXAMPLES = Path(__file__).resolve().parents[1] / "plugins"


def test_manifest_parser_accepts_or_rejects_mutated_documents():
    accepted = rejected = 0
    for folder in sorted(EXAMPLES.iterdir()):
        path = folder / "bitcadence-plugin.toml"
        if not path.is_file():
            continue
        seed = path.read_bytes()
        assert parse_manifest(seed).identity.instance
        for case in range(512):
            rng = random.Random(case)
            start = rng.randrange(len(seed))
            stop = min(start + rng.randrange(16), len(seed))
            replacement = rng.randbytes(rng.randrange(16))
            if case % 2:
                replacement = rng.choice((b"", b" ", b"0", b"false", b"[]", b"{}", b"example"))
            candidate = seed[:start] + replacement + seed[stop:]
            try:
                parse_manifest(candidate)
            except (tomllib.TOMLDecodeError, UnicodeDecodeError, ValidationError):
                rejected += 1
            except Exception as error:
                raise AssertionError(f"Manifest corpus {folder.name}, deterministic case {case}") from error
            else:
                accepted += 1
    assert accepted > 0
    assert rejected > 0
