# Audit chain format

Version 1. This describes what `src/mco/orchestrator/audit.py` does today, precisely enough to write a second,
independent verifier. If this document and that module disagree, the module is right and this document has a bug.
Test vectors are in `tests/vectors/audit_chain/`.

## Model

Each job has its own chain of events in `agent_job_events`. Chains are independent. The order of a chain is
`created_at` ascending, as returned by `get_events`. A verifier checks rows in the order it is given and never
re-sorts them.

## Columns

Hashed (the row's *content*, exactly these six keys, all always present):

| Column | Type | Notes |
|---|---|---|
| `job_id` | string | |
| `event` | string | |
| `actor_id` | string or null | |
| `actor_role` | string or null | |
| `detail` | JSON value | The writer stores `{}` when there is none. The verifier hashes what is stored, so `null` stays `null`. |
| `created_at` | string | Normalised first, see below. |

A missing column hashes as `null`.

Not hashed: `id`, `org_id`, `outbox_id`, `canonical_content`, `prev_hash`, `hash`, `signature`, and any other column.
`prev_hash` enters the hash as a prefix, not as part of the content. Changing an unhashed column such as `org_id` is
**not** detected by the chain. `canonical_content` is never used as verification input.

## Timestamps

Parse ISO 8601 with a zone (`Z` or a numeric offset), convert to UTC, and write
`YYYY-MM-DDTHH:MM:SS.ffffff+00:00`: always six fraction digits and `+00:00`. A timestamp without a zone is invalid.
The writer always produces this form; other forms of the same instant verify because they normalise to it. Writers
should not rely on other ISO 8601 variants: what Python's `fromisoformat` accepts differs between versions.

Because the hash covers the normalised form, an edit that only respells the same instant is **not** detected. In
particular Python accepts any single character in place of the `T`. A second verifier that is stricter would disagree
with this one only on such already-altered rows.

If a new `created_at` would not be later than the previous event's, the writer stores previous + 1 microsecond.

**Legacy rows.** Older writers dropped the fraction on whole seconds. If the hash does not match and the normalised
timestamp has zero microseconds, try once more with `YYYY-MM-DDTHH:MM:SS+00:00`. The HMAC is over the stored hash, so
it is unaffected.

## Canonical JSON

Equal to Python's `json.dumps(content, sort_keys=True, separators=(",", ":"), default=str)`. This is **not**
RFC 8785 (JCS).

- No whitespace. `,` and `:` as separators.
- Object keys sorted at every depth by **Unicode code point**. (UTF-16 code unit order, as in JCS, differs.)
  Array order is kept.
- Output is pure ASCII. Strings are escaped as: `\"`, `\\`, `\b`, `\t`, `\n`, `\f`, `\r`; every other character
  below U+0020, U+007F and everything above it as `\uxxxx` with **lowercase** hex. Characters above U+FFFF become a
  surrogate pair. `/`, `<`, `>`, `&` are not escaped. No Unicode normalisation is applied.
- `true`, `false`, `null` as usual.
- Integers (a JSON number with no `.`, `e` or `E`): plain decimal at **any size**. Do not pass them through a
  64-bit float.
- Floats (any other number): Python `repr`. Shortest digits that round-trip. Exponent notation when the decimal
  exponent is below -4 or at least 16, written with a sign and at least two digits (`1e-05`, `1e+16`); otherwise
  plain with at least one fraction digit (`1.0`, `-0.0`, `1000000000000000.0`).
- `NaN`, `Infinity` and unpaired surrogates are outside this format. Python would emit them; a verifier should
  reject such input as unreadable. `default=str` only affects non-JSON Python objects, which an export cannot hold.

Each vector's `canonical` array gives the exact string for every row.

## Hash

```
GENESIS   = ""                      (empty string, the prev_hash of a job's first event)
hash      = hex( SHA-256( UTF-8( prev_hash + "\n" + canonical(content) ) ) )
signature = hex( HMAC-SHA-256( key, UTF-8(hash) ) )        optional
```

Hex is lowercase. The HMAC message is the 64-character hex hash, not the raw digest. The key is the UTF-8 bytes of
`MCO_AUDIT_HMAC_KEY`. A genesis event's text therefore starts with a newline.

## Verification

For each row in order, numbered from 1, stopping at the first failure:

1. `prev_hash` (null or missing counts as `""`) equals the previous row's `hash`, or `""` for the first row.
   Otherwise `prev_hash_mismatch`.
2. The timestamp normalises. Otherwise `invalid_timestamp`.
3. The recomputed hash (or the legacy form) equals `hash`. Otherwise `content_hash_mismatch`.
4. Only if the verifier has a key: `signature` is present and correct. Otherwise `signature_mismatch`. Without a key
   signatures are ignored and the result says `signed: false`.

A chain with no events is intact.

`signed` reports that the verifier had a key, not that the rows carry signatures.

### Checkpoint

A checkpoint is `{"job_id", "count", "head_hash", "signature"}`, where `signature` is HMAC-SHA-256 over
canonical(`{"count", "head_hash", "job_id"}`) and `head_hash` is `""` for an empty chain. Keep it outside the database.
It is checked only after every row passes, and a failure has no `broken_at`:

1. A key is available and the signature matches. Otherwise `checkpoint_signature`.
2. The checkpoint's `job_id` is the job being verified and there are at least `count` events. Otherwise
   `checkpoint_truncated`.
3. If `count` > 0, event number `count` has hash `head_hash`. Otherwise `checkpoint_head_mismatch`.

Events after `count` are allowed.

## What the chain does not prove

- Without a checkpoint, removing events from the **end** is not detected.
- Without a key, anyone with write access can recompute a consistent chain.
- The verifier does not compare each row's `job_id` with the requested job. A complete, genuine chain of another job
  passes on its own. A reader of exports should show the `job_id` values it verified; a checkpoint also binds the job.

## Export format

One UTF-8 JSON document per job. Use `mco audit export JOB_ID` for stdout or
`mco audit export JOB_ID --output audit.json` for a new file. With `--checkpoint saved.json`, the exporter
includes a checkpoint you previously retained. The exporter reads the stored rows in chain order.
Version 1:

```json
{
  "format": "bitcadence.audit-chain",
  "version": 1,
  "job_id": "job-0001",
  "events": [ { "job_id": "...", "event": "...", "actor_id": null, "actor_role": null,
                "detail": {}, "created_at": "...", "prev_hash": "", "hash": "..." } ],
  "checkpoint": { "job_id": "...", "count": 1, "head_hash": "...", "signature": "..." }
}
```

`events` is in chain order. Rows may carry unhashed columns; readers ignore them. `signature` is present only on signed
rows and `checkpoint` is optional. A key is never part of an export. Number spellings must survive: an exporter or
transport that rewrites `1e+16` as `10000000000000000` changes the hash. Duplicate object keys are invalid.

## Offline verifier

From the repository root:

```sh
cargo run --manifest-path desktop/Cargo.toml -p bcd-verify -- audit.json
cargo run --manifest-path desktop/Cargo.toml -p bcd-verify -- tests/vectors/audit_chain
```

The CLI accepts `--key-file FILE` with the exact UTF-8 key bytes, including any trailing newline.
The verifier reads local files and prints a JSON report for each document. Exit 0 means the chain is intact.
Exit 1 means a broken chain or failed checkpoint, with the first bad event and a reason where applicable.
Exit 2 means invalid usage, an unreadable file, or malformed JSON.

Exit 0 does **not** mean the events belong to the job the export names (see "What the chain does not prove").
A caller that relies on job identity must require `observed_job_id` to be null or equal to `job_id` and
`mixed_job_ids` to be false, or supply a signed checkpoint with the key. When that comparison fails, the CLI
also writes a warning to stderr; the verdict and exit code are unchanged. Directory mode compares each Rust verdict
against the corresponding RS-01 vector's full expected Python verdict and exits 0 when they all match.

The gateway's evidence JSON envelope and its extracted `audit-trail.json` are also accepted. The verifier
checks the `audit_events` in their original order, with a separate chain for each job. The cover PDF,
decision history, and other pack metadata are outside the hash chain. A date filter can omit a job's
first event, so verification requires the complete prefix for each included chain.

A per-job export is processed one event at a time. A historical checkpoint may require a second read to
find its event hash. Raw evidence trails retain one small chain state per job. For larger evidence packs,
extract `audit-trail.json` first to avoid holding its embedded text in memory.

## PostgreSQL writer

On PostgreSQL the append runs in `mco_append_event`: Python sends the canonical string, the function replaces the
timestamp text with its own clock value and hashes that string. Verification still recomputes from the stored columns,
with `detail` having passed through `jsonb`. `jsonb` stores numbers as `numeric`, so exponent floats and `-0.0` in
`detail` are expected to come back spelled differently and fail verification. This is read from the code, **not tested**
against a live database, and the vectors do not cover it.

## Vectors

Regenerate with `python scripts/gen_audit_vectors.py`; check with `--check`. `tests/test_audit_vectors.py` fails if the
committed bytes differ from what the live code produces. Each file holds:

| Field | Meaning |
|---|---|
| `name`, `case`, `description` | identification |
| `hmac_key` | public test key the verifier holds, or null |
| `export` | an export document as above |
| `canonical` | the hashed string for each event, null where the timestamp is invalid |
| `expected` | `ok`, `count`, `broken_at` (1-based or null), `reason` (code above or null), `signed` |

Cases: `valid`, `unicode`, `numbers`, `broken_link`, `reordered`, `edited`, `bad_hmac`, `checkpoint`.
