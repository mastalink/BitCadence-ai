# bitcadence.ai website v3: design brief

Status: **proposed** (2026-12-02). Builds on the shipped v2 site (`website/index.html`) and keeps every rule in
`design/website-v2/BRIEF.md` (visual system, licensing language, neutrality, performance, motion). This brief only
says what changes. Build packages: `docs/plan/web-rust.toml` (stage W).

## 1. Why update now

The site describes v0.6.0. Main now carries a native desktop app, a plugin system with owner-signed trust, an NVIDIA
NIM worker, and cross-family review in the build harness. None of these is on the site. Meanwhile, single-vendor
"software factory" samples are appearing that run one agent from one issue tracker through to a merged PR. The site
should make plain, without naming anyone, what BitCadence does that those do not:

1. **Any work, not only code.** Incidents, changes, publishing and code go through one board and one set of gates.
2. **Any model, and no model grades its own work.** A second model family must review what the first one built.
3. **Proof you can hand an auditor.** Events are hash-chained and the store rejects edits and deletes.
4. **Gates where you choose them,** not only at the spec and the merge.

Positioning line (new, under the hero lede or as the Controls lede): **"A software factory merges code. BitCadence
governs any work an AI does, on any model, with a human hand on every gate."**

## 2. Rules that stay (from v2)

- Licensing wording, no prices, no trial, no sales address, no owner employer, no bank, synthetic names only.
- **No competitor names** anywhere on the site, in meta tags, alt text or video captions.
- **Never claim an unreleased feature.** The version constant changes only after the release tag exists and is
  marked Latest. Features that are on main but unreleased go live with that release, not before. W-01 gates on it.
- Orange only for the baton tip and "a person is needed".

## 3. Page changes

| Section | Change |
|---|---|
| Nav | Add "Desktop" anchor. Version pill reads the one version constant. |
| Hero | Lede gains one clause: "...and a second model checks the first one's work." Add the positioning line in small type under the buttons. |
| Controls | Add two cards. **Independent review**: "The model that built it never signs off on it. A second model family must approve." **Tamper-evident audit**: replace "Append-only audit trail" copy with "Every event is chained to the one before it. The database refuses edits and deletes." |
| New: Desktop (night) | "The whole band, in one window." Windows app built in Rust: Now, Jobs, Approvals, Activity, Machine, Plugins. Copy points: credentials stay in native code and never reach the window; runs in the tray; quitting the app never stops the work. One screenshot (desktop Now screen, light theme), one caption. |
| New: Plugins (paper) | "Bring your own instruments, on your terms." A plugin is a manifest that points at your own commands. First use needs the owner's approval; any changed file pauses it for review with a diff; owner actions are confirmed and signed. Small diagram: manifest -> review -> approved hash -> run, with a "changed? paused" branch in orange. |
| The band | Add "NVIDIA NIM" to the pills row (hosted catalog or self-hosted). |
| AI Ops | Add one line on the post-release check once it ships (see comparison follow-ups); until then, no change. |
| New: For regulated teams (paper, short) | Three plain rows: runs on your machine or air-gapped; independent review; an audit trail you can verify. Links to docs/AIRGAP.md and docs/GOVERNANCE.md. When the RS-02 verifier ships, add: "Check the trail with a separate tool that shares no code with the writer." |
| FAQ | Add: "Is BitCadence a coding agent?" -> "No. It conducts the agents you already use, for code and for everything else." Add: "Which models?" -> the band list. |
| Install | Unchanged apart from the version constant; add the desktop installer card only when R4-02 ships a signed installer. |

## 4. Assets

| Asset | Spec | Status |
|---|---|---|
| Desktop screenshot | Now screen, light theme, 1440 px, WebP, synthetic data only | to capture from a demo profile |
| Plugin trust diagram | Inline SVG, brand tokens, no raster | to draw |
| OG image | Unchanged unless the hero copy changes length | keep |
| Demo re-cut | Optional: 30 s desktop segment appended to the full demo | later |

## 5. Acceptance

- Lighthouse mobile: LCP under 2 s, CLS under 0.05, accessibility 100 (same budgets as v2).
- `python scripts/check_neutrality.py --diff origin/main` clean.
- No string in the diff matches the private competitor list (kept with the private denylist).
- Every claim on the page maps to a shipped, released feature; the PR lists each claim beside the file or doc
  that proves it.
- Preview deploy on `preview/<release>` checked on desktop and mobile before production, per `website/README.md`.

## 6. Open questions for the owner

1. Put the positioning line in the hero, or only as the Controls lede?
2. Ship Desktop and Plugins sections with 0.7.0, or wait for the signed installer (R4-02)?
