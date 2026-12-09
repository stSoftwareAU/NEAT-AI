## Summary

This PR finishes the measurement #4236 started. It extends
`bench/RustScorerCohort.ts` and re-runs it at 8,192 and 65,536 records. The
bench now scores every creature alone in single-file mode as a parity reference,
and times setup on a one-record corpus. It also adds two new pairs of shapes.
The 512-creature cohorts are `many-near-clone` and `many-diverse`. The
production-scale creatures, 1,498 neurons and 19,764 synapses, are
`production-near-clone` and `production-diverse`. Production-scale diverse
cohorts exceed the scorer's 65,536-node union cap and fall back to directory
mode, so the union-cap fallback is now measured. Production-scale near-clones
gain the most: 0.33× the directory wall time and 2.82× the confirmed
improvements per hour at 65,536 records. Bred and diverse populations still do
not gain (0.59–1.03×), so production scoring stays unchanged. The evidence doc
also records the coordination with Discovery #2593. The GPU comparison and a
scorer-side issue link are still outstanding. Part of #4222.

## Spec

### Intent and Rationale

- The earlier PR left five criteria partial. This one closes the gaps a CPU-only
  host can close: a solo reference, setup apart from the run, larger cohorts,
  production-scale creatures, and #2593 named in the evidence doc.
- The bench is still the only deliverable. The issue rules out TypeScript
  grouping and mode-choosing scans, and the decision is unchanged, so no
  production code changes.

### Essential Design Decisions

- "Production scale" uses the size AGENTS.md gives for a production creature
  (about 1,500 neurons and 20,000 synapses). It is built as four sparse layers
  (fan-in 13), so `creature.fix()` prunes nothing.
- The solo reference runs on the same backend as directory mode, which is the
  path NEAT-AI's worker uses today (`src/score/RustScorerBridge.ts:348-350`).
- `--cohort` is still not forwarded (§Decision in the evidence doc).
- `deno.lock` is restored to the base: the entries a local `cspell` run had
  added trace to no source change.

### Undiscoverable Facts

- Intent revalidation record: "Intent revalidation: clear — reviewed
  Develop@dc2639de44ee — since 2026-12-07T00:55:56Z (issue opened) — 0
  overlapping, 0 cited by an owner, 0 delivered by this issue". Classification:
  **actionable**. #4236, the earlier PR for this issue, is already on the base.
- Host: x86_64 Linux container, 9 CPUs, no GPU. Scorer: NEAT-AI-scorer
  `c6af5d9037cdc423bace4a3471f75c7e5a8f0290`, release build. Timings are from a
  shared host and are indicative only.
- NEAT-AI-Discovery#2593 ("Verify and improve error-guided harmful synapse and
  hidden-neuron removal against actual ablation loss") is closed. A search of
  NEAT-AI-scorer's issues for "cohort" finds only #683 and unrelated issues.
- Against the solo reference, directory mode is bit-identical in every
  forward-only shape. Hosted cohort runs differ by at most 7.2e-16, and the
  ranking is identical in all 20 rows.

## Evidence

Backend/CLI-only change (a benchmark, its data and docs); there is no UI.

- `docs/evidence/rust-scorer-cohort-4222.md` holds the method, results, parity,
  fallback, setup and I/O cost, decision and reproduce commands.
- The raw per-shape results are `docs/evidence/issue-4222-cohort-bench.jsonl`
  (8,192 records) and `docs/evidence/issue-4222-cohort-bench-65k.jsonl` (65,536
  records), 10 shapes each.

| Shape (65,536 records)        | Activations/record, cohort vs directory | Cohort / directory wall | Confirmed improvements/hour, cohort / directory |
| ----------------------------- | --------------------------------------- | ----------------------: | ----------------------------------------------: |
| near-clone (width 48)         | 0.30×                                   |                   0.68× |                                           1.48× |
| mixed (width 48)              | 0.65×                                   |                   1.00× |                                           1.03× |
| diverse (width 48)            | 1.00×                                   |                   1.32× |                                           0.84× |
| many-near-clone (512 × 48)    | 0.23×                                   |                   0.62× |                                           1.66× |
| production-near-clone         | 0.04×                                   |                   0.33× |                                           2.82× |
| production-diverse (fallback) | union cap: 65,537 nodes                 |                   1.28× |                                           0.77× |

```mermaid
flowchart LR
    C[64 or 512 creature files] --> D["directory mode"]
    C --> H["--cohort"]
    C --> S["solo: one file per run"]
    H -->|hosted| U[union network]
    H -->|"recurrent or > 65,536 nodes"| FB["fallback: parse again, directory path"]
    D & U & FB & S --> P["parity: keys, bits, ranking, improvements"]
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Audit actual deployed native scorer entrypoints for ordinary
  evolution and Discovery scoring, including whether cohort is already used —
  evidence: `docs/evidence/rust-scorer-cohort-4222.md` §Audit — reviewer: met
- **partial** — Benchmark existing Rust cohort route on representative
  near-clone, diverse, mixed, recurrent and large cohorts, same
  scores/corpus/sample/cost and equal wall budget — evidence:
  `bench/RustScorerCohort.ts`, `docs/evidence/issue-4222-cohort-bench-65k.jsonl`
  — reviewer: partial — reason: everything is measured on the CPU only, because
  this host has no GPU adapter. A GPU host can run the comparison with
  `COHORT_BENCH_DIRECTORY_GPU`. The scorer never hosts a recurrent cohort, so
  only its fallback is measured.
- **met** — Use the existing native scorer only; unsupported modes/union
  caps/fallback are explicit, never change selection or score semantics —
  evidence: `docs/evidence/rust-scorer-cohort-4222.md` §Fallback, setup and I/O
  cost, §Parity — reviewer: met
- **partial** — If native cohort eligibility/routing or partitioning needs an
  enhancement, put it in Rust scorer/core and link the dependency; TS may only
  forward existing native API/flags, not own grouping/optimisation — evidence:
  `docs/evidence/rust-scorer-cohort-4222.md` §"Scorer-side changes that would
  reopen the decision" — reviewer: partial — reason: the three scorer changes
  are named and TypeScript owns no grouping. No NEAT-AI-scorer issue exists to
  link, and this run cannot file one there, because NEAT-AI's manifest does not
  declare that repository.
- **met** — Record actual backend, fallback, setup and I/O cost, score/order
  parity, confirmed improvements per hour, and preserve deadlines/ordinary
  full-corpus confirmation and diversity — evidence:
  `docs/evidence/rust-scorer-cohort-4222.md` §Results, §Parity, §Fallback, setup
  and I/O cost — reviewer: met
- **met** — No extra scoring scans in production merely to choose a mode; use
  cheap existing topology evidence or scorer's own preflight — evidence:
  §Decision (b), no `src/` change — reviewer: met
- **met** — Retain only proven gains and remove experimental dead code;
  coordinate Discovery #2593 and existing scorer #683, avoid parallel
  implementations — evidence: `docs/evidence/rust-scorer-cohort-4222.md`
  §Decision — reviewer: met
- **met** — Public synthetic fixtures only — evidence: seeded `buildSpec` and
  `buildSparseSpec` in `bench/RustScorerCohort.ts` — reviewer: met

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repository has no `CODING-STANDARDS.md`, so the reviewer read `AGENTS.md`
and `docs/ENGINEERING_PRINCIPLES.md` instead.

- **clean** — Areas checked:
  - Timing (`performance.now()`) appears only in `bench/`.
  - No existing test was edited.
  - No `Deno.env.set`/`delete` and no `console.*` under `src/`.
  - Creatures are written as UUID-only `exportJSON`.
  - No fallback or shadow implementation (principle 7).
  - Principles 11 and 12.
  - Fail-fast configuration (`validateConfig`).
  - Review-enforced rules: Australian English, NEAT vs NEAT-AI, and "what"
    tests.

  The reviewer raised two optional points, both fixed in this diff: the lockfile
  churn is reverted, and the bench header now states the solo reference's
  backend.

## Test Plan

- No test was added or edited. The change is a benchmark (`bench/`), its JSONL
  output and docs, with no production code. Under AGENTS.md "Unit Tests vs
  Benchmarks", timing stays out of unit tests.
- Ran the bench against the built scorer at 8,192 records (10 s budget per mode)
  and 65,536 records (20 s per mode). Both exited 0 and wrote the committed
  JSONL files. Smoke runs at 64 records also exited 0: all ten shapes, the
  production-scale shapes at default size, and `COHORT_BENCH_SOLO=off`.
- `deno fmt`, `deno lint` and `deno check` on `bench/RustScorerCohort.ts` were
  clean. `cspell` found no issues on the bench and the evidence doc.
- Ran `./quality.sh --rust-scorer-bin=<built rust_scorer> < /dev/null` three
  times, the retry cap: twice on `424b220d` and once on `12a1e098`, which adds
  only this summary. None passed. Every failure was in a test this diff does not
  touch:
  - Run 1: 10,879 passed, 2 failed
    (`test/NEAT/AbandonedCommitKeepsPreviousPopulation_test.ts`,
    `test/creature/EvolveDirGenerationTwoAbandonCaller_test.ts`).
  - Runs 2 and 3: 10,880 passed, 1 failed. The failure was
    `refineRound adopts an improving perturbation and scores what it returns` in
    `test/scripts/ProtectedRefinementStudy.ts`.

  Each failing file passes when run alone: 2 passed and 32 passed, 0 failed. The
  `refineRound` test builds `new Creature(2, 1, …)` with unseeded squashes (the
  failing run drew ABSOLUTE and SELU). Whether any seed from 1 to 50 improves
  the score therefore depends on chance. No `src/` or `test/` file is in this
  diff, and the test is left as it is because it is out of this issue's scope.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
