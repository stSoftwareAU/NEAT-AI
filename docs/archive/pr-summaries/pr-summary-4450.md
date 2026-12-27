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
- The executor explicitly prohibits delegation. No reviewer agents ran; the
  acceptance and standards assessments below are self-review, with no claim of
  independent-review provenance.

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

Self-assessed under the executor's no-delegation instruction.

- **met** — Every folder in `src` appears in the table with where it lives today
  and which step moves it. — evidence: `docs/TS_RUST_MIGRATION.md`; exact
  comparison against the 39 current folders, including nested folders.
- **met** — No other document still says that the evolution loop stays in
  TypeScript. — evidence: `docs/PERFORMANCE_RESEARCH.md`,
  `docs/PERFORMANCE_TUNING.md` and the final documentation sweep described
  above.

## Standards Review

Self-review only; independent reviews were not dispatched because this executor
was instructed not to delegate.

- **clean** — Documentation scope, Australian English, linked production
  evidence, mixed ownership, historical measurement preservation, roadmap
  dependencies and no runtime changes checked. No tests were added, removed or
  weakened, and no source-text unit tests were introduced for prose.
- **clean** — Staged paths contain only the scoped documentation and manifest;
  no hidden files, secrets, dependencies or lockfile changes were staged by this
  executor. The version increase follows #4449.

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
- No browser evidence is applicable to this documentation/manifest change.

## Merge verification

CI and independent review remain pending. The full local quality gate remains
unverified beyond its failing native-scorer preflight.

Skipped: runtime test execution, native integration and WASM verification after
that preflight failure; independent agent reviews per executor instruction.
Remaining risk: ownership assignments were checked from this checkout's callers,
but native runtime behaviour was not re-executed in this documentation change.
