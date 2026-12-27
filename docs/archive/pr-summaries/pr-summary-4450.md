## Summary

Audited the Rust migration ledger against production callers, covering all 39
source folders and the root files. Corrected compaction and training ownership,
assigned remaining TypeScript work to the full Rust roadmap, and scoped the old
performance conclusions to the measured TypeScript–WASM boundary. Updated the
conflicting research, tuning and discovery documentation.

Closes #4450.

## Spec

### Intent and Rationale

- Historical crossing costs do not justify keeping the evolution loop in
  TypeScript when its model and callers move to Rust.
- This is a documentation change with the parent issue's required package
  version increment; it delivers no runtime migration.

### Essential Design Decisions

- Mixed rows distinguish Rust computation from TypeScript transport, metadata
  and orchestration. Supporting helpers move with their capability; obsolete
  adapters retire with the package.
- Preserve the child issues' explicit dependencies, including parallel paths
  after the creature model and separately planned reinforcement learning under
  #4457. Folder assignments are an audit breakdown, not new child criteria.
- Independent Spec and Standards reviewer agents assessed the branch diff in
  this retry. Their verdicts and input limits are recorded separately below.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@f5254989d6ba — since
  2026-12-27T02:34:30Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: actionable. No `INTENT.md` exists in
  this checkout.
- Graft's tool interface was not exposed; the installed CLI returned no matching
  nodes and `graft check` reported `NO GRAPH`. The audit used production files
  directly.
- The full quality gate failed its native-scorer preflight before running tests:
  `Native rust_scorer is required (quality.sh default) but was not found.`

## Evidence

- `docs/TS_RUST_MIGRATION.md` has 39 distinct folder rows plus the root-file
  row, current owners, production evidence links and migration assignments. A
  local inventory comparison confirmed exact folder coverage and resolved every
  local Markdown link in the ledger.
- Compaction ownership was checked through `src/compact/CompactCreature.ts`,
  `src/compact/CoreGraphAdapter.ts`, `src/compact/CompactUnused.ts`,
  `src/optimize/Simplify.ts` and `docs/COMPACTION_RUST_CUTOVER.md`. The
  epoch-loop correction follows `src/architecture/Training.ts` and
  `src/architecture/training/RustTrainDirBridge.ts`.
- Discovery edge removal was checked separately: `src/mutate/SubConnection.ts`
  calls core pruning, while
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoverySynapseOps.ts`
  filters the nominated edge in TypeScript and invokes core-backed cleanup.
- The documentation sweep covered README, agent guidance and Markdown under
  `docs/`, including archives, with whitespace normalised to catch wrapped
  retention claims. Current ownership statements remain; research conclusions
  are explicitly historical. No evolution-loop retention mandate remained.
- Roadmap issue titles and open states were read through `gh issue view`:

| Issue | Title                                                           |
| ----- | --------------------------------------------------------------- |
| #4449 | Finish the move of NEAT-AI from TypeScript to Rust              |
| #4450 | Update the migration ledger for a full move to Rust             |
| #4451 | Decide where the Rust library lives and what it offers          |
| #4452 | Move the creature, its validation and its JSON to one Rust type |
| #4453 | Move the mutation operators to Rust                             |
| #4454 | Move breeding to Rust                                           |
| #4455 | Move the discovery cycle to Rust                                |
| #4456 | Move the training and tuning steps to Rust                      |
| #4457 | Move the evolution loop and its options to Rust                 |
| #4458 | Retire the TypeScript package                                   |

The four cross-repository consumer dependency issues named by #4458 were also
confirmed open. This change preserves those prerequisites without claiming that
their consumer migrations have happened.

```mermaid
flowchart LR
    Ledger[Current ownership audit] --> Model[Creature model]
    Model --> Mutation[Mutation and breeding]
    Model --> Discovery[Discovery]
    Model --> Training[Training]
    Mutation --> Evolution[Options and evolution]
    Discovery --> Evolution
    Training --> Evolution
    Evolution --> Retirement[Package retirement after consumer cutovers]
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

Independent Spec review used only the diff from `origin/Develop` (`f5254989`) to
`c1ce1b77` and the #4450 issue body. The author's earlier audit evidence above
does not replace the independent review's limits.

- **partial** — Every folder in `src` appears in the table with where it lives
  today and which step moves it. — evidence: `docs/TS_RUST_MIGRATION.md` adds 39
  distinct folder rows plus the root-file row, with ownership, source links and
  migration assignments; compaction is corrected to core/WASM. — reviewer:
  partial — reason: The diff alone cannot confirm exact source-tree coverage or
  ownership accuracy.
- **partial** — No other document still says that the evolution loop stays in
  TypeScript. — evidence: `docs/PERFORMANCE_RESEARCH.md` and
  `docs/PERFORMANCE_TUNING.md` treat crossing costs as historical; tuning
  explicitly assigns the evolution loop to Rust. — reviewer: partial — reason:
  The diff cannot establish that no unchanged document retains a conflicting
  claim.
- **unrequested** — Package version increment in `deno.json`. — reviewer:
  unrequested — reason: Not traceable to the supplied issue; the author's
  rationale is the parent #4449 requirement, which was outside this review.
- **unrequested** — Archived PR summary. — evidence:
  `docs/archive/pr-summaries/pr-summary-4450.md` — reviewer: unrequested —
  reason: A review record is not requested by the issue body; this retry
  explicitly requires it. Reported audit and check results were not
  independently verified.

The reviewer found the ordered roadmap replacement and preserved historical
measurements met the requested change. The GPU-only link-description correction
was judged related, with no expansion of runtime scope.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

Independent Standards review used only the same branch diff and the worker's
`/home/vibe/auto-issue-work/VibeCoder/CODING-STANDARDS.md`. NEAT-AI has no
`CODING-STANDARDS.md`; VibeCoder-specific runtime, directory and command
conventions were not imposed. No concrete material violations were found in
added or modified lines.

- **clean** — Superseded guidance is replaced in `docs/PERFORMANCE_RESEARCH.md`
  and `docs/PERFORMANCE_TUNING.md`, consistent with replacing old rules and
  keeping documentation current.
- **clean** — `docs/TS_RUST_MIGRATION.md` distinguishes current ownership from
  planned work and includes a Mermaid diagram for architecture sequencing.
- **clean** — Failed and skipped verification is explicit in this summary. The
  diff changes no runtime implementation, dependencies or tests and adds no
  source-text tests or unnecessary abstractions.

Limits: the diff-only review cannot independently establish inventory
completeness, production ownership accuracy, unchanged-document coverage, issue
states or reported command results. These remain unverified, not confirmed
failures. The final summary replaces the review placeholders while preserving
those verification limits.

## Test Plan

- No tests added or modified: runtime behaviour is unchanged. Folder/link
  verification and documentation searches were one-off audit checks, not
  source-text unit tests.
- `markdownlint-cli2` on the changed documents: passed; the configured globs
  checked 615 Markdown files including this summary.
- `cspell --config docs/cspell.json` on the changed documents: passed after
  replacing one unrecognised prose word.
- `deno fmt --check` on changed documents and `deno.json`: passed.
- `deno lint src test bench mod.ts`: passed, 2,163 files checked.
- `./quality.sh --check-only`: passed (Deno type-check).
- `./quality.sh`: failed at preflight because the native `rust_scorer`
  executable was missing. The full tests, native checks and WASM sync did not
  run. No code workaround or weakened gate was introduced. Resume the full gate
  with `./quality.sh < /dev/null` in an environment providing the required
  native scorer and trainer.
- Retry validation: Markdown lint, spelling, Deno formatting and
  `git diff --check` passed for the summary correction.
- No browser evidence is applicable to this documentation/manifest change.

## Merge verification

Independent Spec and Standards reviews are recorded above. CI remains pending.
The full local quality gate remains unverified beyond its failing native-scorer
preflight.

Skipped: runtime test execution, native integration and WASM verification after
that preflight failure. Remaining risk: ownership assignments were checked from
this checkout's callers, but native runtime behaviour was not re-executed in
this documentation change.
