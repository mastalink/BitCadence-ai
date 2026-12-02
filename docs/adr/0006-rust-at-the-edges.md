---
status: proposed
---

# 0006 - Rust at the edges

**Related:** `docs/architecture/DECISIONS.md` §5 (the agentd decision) and §10 (invariants), ADR 0004 (runtime),
`desktop/` (the existing Rust workspace), build packages in `docs/plan/web-rust.toml` (stage RS).

## Context

BitCadence is a Python product (gateway, runtime, scheduler, workers, CLI) with one Rust workspace: the Tauri
desktop and its `bcd-gateway`, `bcd-runtime-client` and `bcd-cockpit` crates. The owner wants to move toward Rust
"on some ends". Two facts limit where that makes sense:

- §5 already decided, on evidence, to **deploy agentd as the runtime with no rewrite**. A Rust runtime was the named
  fallback and was judged not needed. This ADR does not reopen that.
- The install story is `pip install` plus a venv, on Windows, macOS and Linux. A compiled Python extension would
  need per-platform wheels and a toolchain on every contributor's machine.

## Decision

Rust goes where a component must be **small, standalone, independently trustworthy, or present before Python is**.
The core stays Python.

| Component | Language | Why |
|---|---|---|
| Desktop app and its bridges | Rust (exists) | Holds credentials natively; the webview never sees them. |
| Audit verifier (`bcd-verify`) | **Rust, new** | An auditor's tool should share no code with the writer it checks. A static binary runs on a reviewer's laptop with nothing installed. |
| External watchdog (`bcd-watchdog`) | **Rust, new** | Runs on a separate node. One binary with no Python install is less to keep healthy on the machine whose only job is to notice failure. |
| Bootstrap launcher (`bcd-launch`) | **Rust, new** | The single OS entry (DECISIONS §3, §4) runs before any venv is known good. It owns exit codes, single-instance and the 3-retry rule. Pairs with the R4-02 installer. |
| Gateway, runtime (agentd), scheduler, Drumline, workers, CLI | Python, unchanged | Speed of change, model SDKs, and the §5 verdict. Revisit only through RS-05. |

Rules for every Rust component:

1. **Standalone binaries, never Python extensions.** `pip install` stays pure Python. A missing binary degrades to
   the existing Python path; it never breaks an install.
2. **Contract first.** Each binary implements a written, language-neutral contract with shared test vectors
   (`schemas/` or `tests/vectors/`). Python and Rust both pass the same vectors in CI.
3. **Parity before switch-over.** A Rust replacement runs beside the Python one until parity evidence is attached;
   making it the default is an activation package with owner sign-off (invariant 11).
4. **Same workspace, same gates.** New crates join `desktop/Cargo.toml`'s workspace, so the existing
   `cargo fmt --check && cargo clippy -D warnings && cargo test` gate covers them.
5. **Neutrality holds.** No deployment names, hosts or paths in crates, fixtures or vectors (invariant 13).

## When the core would move

Only if a measured budget fails. RS-05 adds load benchmarks for job claim (`lease_next`), event append with hash
chaining, and approval-view reads, with budgets set by the owner. A failed budget opens a new ADR for that one hot
path. No budget failure, no core rewrite.

## Consequences

- Three new binaries to build and sign per platform. The release workflow (R4-02) gains a Rust matrix.
- The audit chain gets a formal spec (canonical JSON, per-job chains, genesis, optional HMAC), which also helps the
  website's "verifiable audit" claim and enterprise reviews.
- The Python watchdog and launcher remain as fallbacks for at least one release after their Rust replacements
  become default.

## Rejected

- **Rewrite the gateway in Rust now.** No measured need; high cost; would stall the R-stage plan.
- **PyO3 extension for hashing or leases.** Breaks the pure-Python install for a gain nobody has measured.
- **Rust runtime replacing agentd.** Already decided against in DECISIONS §5.
