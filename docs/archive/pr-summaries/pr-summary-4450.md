## Summary

Finishes the migration ledger started in #4460. One document still said that the
evolution loop stays in TypeScript: `docs/RUST_LIBRARY.md`, added by #4459 after
the ledger was rewritten. It now says that the loop moves to Rust last, in
#4457.

- **Ledger rows corrected** (`docs/TS_RUST_MIGRATION.md`):
  - Backpropagation runs in native NEAT-AI-Backpropagation, not in the
    WebAssembly (WASM) bundle.
  - `src/propagate` names its two calls into core.
  - The root-file row covers `src/globalAccessors.ts`.
  - #4451 is recorded as decided, with a link to the decision.
- **Scope note** in `docs/WASM_RESIDENT_TOPOLOGY.md`: its "defer" recommendation
  does not decide who owns the topology in the long run.
- **Links to the roadmap** in three documents pointed at an anchor that GitHub
  does not create. They now use `#-migration-roadmap`.

Closes #4450.

## Spec

### Intent and Rationale

- #4460 already replaced "What should NOT be migrated" with the ordered roadmap
  and kept the measurements as history. This PR delivers only what was still
  false at the head.

### Essential Design Decisions

- "No other document" is read as current documents. `docs/archive/` and past
  `CHANGELOG.md` entries record what was true when written, so they are
  unchanged.
- Sentences that say what runs in TypeScript today stay when they also name the
  step that moves it, as in `docs/PERFORMANCE_TUNING.md`.
- The WASM auto-initialisation flag is assigned to #4458, with the WASM bundle,
  and the debug flag to #4457. No issue names either flag.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@68776f95781f — since
  2026-12-27T02:34:30Z (issue opened) — 1 overlapping, 0 cited by an owner, 1
  delivered by this issue. Classification: partially superseded. #4460 delivered
  the roadmap and the folder table. #4459 overlaps, does not conflict with the
  issue, and brought in the sentence fixed here.
- #4460 left the issue open because its reviewer saw only the diff and could not
  confirm either criterion. This time the reviewers could read the whole
  checkout.
- The version increment in `deno.json` follows the rule "Raise the version in
  every PR" on #4449.

## Evidence

Documentation only, so there is no screenshot.

- A script compared the table with `src/`: 39 folders plus the root files, 40
  rows, none missing, extra or repeated. Every row names a step from #4452 to
  #4458 and links to a source file. Every relative link in the ledger and in
  `docs/RUST_LIBRARY.md` resolves to a file.
- Each corrected row was checked against its code:
  - `src/propagate/RemoveSyntheticSynapses.ts` calls core compaction, and
    `dropSyntheticProbes` in the same file makes no core call after the
    deadline.
  - `src/propagate/GradientDepthProbe.ts` calls the WASM derivative.
  - Nothing under `src/` calls the bundle's training-state exports. Training
    goes through `src/architecture/training/RustTrainDirBridge.ts`.
- The Markdown was searched with line breaks removed, so wrapped phrases were
  included. No current document says that the evolution loop stays in
  TypeScript.
- Issues looked up:
  - #4449: Finish the move of NEAT-AI from TypeScript to Rust
  - #4451: Decide where the Rust library lives and what it offers (closed)
  - #4457: Move the evolution loop and its options to Rust
  - #4458: Retire the TypeScript package
  - #4461: Correct the docs that say the backpropagation loop runs in
    WebAssembly. Filed in this run as separate `idle-task` work: three other
    documents still have that older error.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Every folder in `src` appears in the table with where it lives today
  and which step moves it. — evidence: `docs/TS_RUST_MIGRATION.md`, folder table
  under "Where things live today" — reviewer: met
- **met** — No other document still says that the evolution loop stays in
  TypeScript. — evidence: `docs/RUST_LIBRARY.md`, last paragraph of "How
  TypeScript calls the Rust while both exist" — reviewer: met
- **unrequested** — Package version 9.1.104 to 9.1.105 in `deno.json`. —
  reviewer: unrequested — reason: the rules on the parent issue #4449 ask every
  PR to raise the version.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — No violations. Checked: each new claim against the source at the
  head, planned work not described as present, no contradicting sentences in the
  edited documents, superseded wording removed, issue numbers, Australian
  English, commit safety, and acronym expansion. No tests are touched. This
  repository has no `CODING-STANDARDS.md`, so Vibe Coder's was used with
  `AGENTS.md` and `docs/DOC_STYLE.md`.

Both reviews read the first commit. The second commit was not reviewed again. It
adds the scope note and the anchor fixes, and takes up two optional wording
points from the Standards review.

## Test Plan

No tests were added or changed, because no behaviour changes.

- `markdownlint-cli2`: passed, 617 files, 0 issues.
- `cspell --config docs/cspell.json` on the changed documents: passed.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: passed.
- `deno test -A test/docs/EngineeringPrinciples.ts`: 18 passed. It checks that
  the ledger defers to the engineering principles.
- `./quality.sh`: failed before running any test, with
  `Native rust_scorer is required (quality.sh default) but was not found.` This
  container has no scorer binary, so the full test suite was not run here.

Not checked: the full test suite, and every ownership claim in rows that this PR
does not change. Those rows were sampled.
