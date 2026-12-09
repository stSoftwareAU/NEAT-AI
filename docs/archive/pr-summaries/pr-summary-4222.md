## Summary

This PR checks where NEAT-AI calls the native scorer and benchmarks the scorer's
existing `--cohort` mode (NEAT-AI-scorer#683) on NEAT-AI-shaped synthetic
populations. No NEAT-AI path uses cohort mode today. Each mode gets the same
wall budget, and the bench records confirmed improvements per hour. Cohort mode
pays only for near-clone cohorts. At 65,536 records they take 0.56–0.59× the
directory-mode wall time and give 1.62–1.77× the confirmed improvements per
hour. Mixed populations give 1.19× at 65,536 records but 0.96× at 8,192, and
diverse ones give 0.92–0.99×. Production scoring is therefore unchanged: no flag
is forwarded and no TypeScript grouping is added. The audit, results, parity
check, fallback cost and the scorer-side changes that would reopen the decision
are in `docs/evidence/rust-scorer-cohort-4222.md`. The GPU backend was not
measured (this host has none), and the improvements are from synthetic cohorts,
not a live evolution run. Part of #4222.

## Spec

### Intent and Rationale

- The issue asks for the existing native cohort route to be measured before any
  of it is adopted, with only proven gains kept. So this PR delivers a benchmark
  and an audit, not a routing change.
- The bench drives the real `rust_scorer` binary on creature files written
  exactly as `src/score/BatchRustScorerBridge.ts` writes them. Both modes get
  the same corpus, cost (MSE), sample (none) and backend (CPU), and the mode
  order alternates on each repeat. Each mode then gets an equal wall budget on
  the same cohort, interleaved, so the bench can report runs and confirmed
  improvements per hour for each mode. A confirmed improvement is a creature
  whose full-corpus error beats the incumbent's.

### Essential Design Decisions

- **`--cohort` is not forwarded.** The gain is not proven for ordinary
  evolution, which scores bred, mixed populations. The scorer's preflight only
  refuses cohorts it cannot host and does not decline a hostable one that shares
  little. `--cohort` is rejected with `--race-stdio` and runs only on the CPU. A
  cohort refused after loading (the recurrent case measured) loads every
  creature twice (`rust_scorer/src/cli.rs`, cohort branch,
  NEAT-AI-scorer@c6af5d90).
- **No TypeScript grouping or mode-choosing scan.** The issue rules both out.
  Discovery candidates, the near-clone case, are scored one `worker.evaluate`
  call at a time, so there is no native directory call to put the flag on.
- **The scorer-side changes that would reopen this belong to
  `stSoftwareAU/NEAT-AI-scorer`:** an automatic fallback when the shared
  fraction is low, reusing parsed creatures on fallback, and `--cohort` working
  with `--race-stdio`. NEAT-AI's manifest does not declare that repository (the
  binary is resolved at run time), so this run pushed nothing there.
- The bench is kept in `bench/` as the tool that decides the question again once
  those scorer changes land. No production code was added, so there is no
  experimental path to remove.

### Undiscoverable Facts

- Intent revalidation record: "Intent revalidation: clear — reviewed
  Develop@43d688f98cb0 — since 2026-12-07T00:55:56Z (issue opened) — 0
  overlapping, 0 cited by an owner, 0 delivered by this issue". Classification:
  **actionable**.
- Benchmark host: x86_64 Linux container with 9 logical CPUs, 15 GiB RAM and no
  GPU, so `NEAT_SCORER_GPU=off`. Scorer: NEAT-AI-scorer
  `c6af5d9037cdc423bace4a3471f75c7e5a8f0290`, release build, rustc 1.99.1.
  Timings are indicative only: the host is shared.
- Cohort results differ from the multi-creature directory run by at most about
  7e-16 in `error`, and the ranking is identical in every shape.
  NEAT-AI-scorer#683 reports that cohort is bit-identical to scoring each
  creature alone.
- #2593 named in the issue is the NEAT-AI-Discovery issue on error-guided
  removal. It is closed and does not touch scorer routing.

## Evidence

Backend/CLI-only change (a benchmark plus docs); there is no UI.

- `docs/evidence/rust-scorer-cohort-4222.md` has the audit table, method,
  results, parity, fallback and I/O cost, decision, and the reproduce commands.
- `docs/evidence/issue-4222-cohort-bench.jsonl` (8,192 records) and
  `docs/evidence/issue-4222-cohort-bench-65k.jsonl` (65,536 records) hold the
  raw per-shape results.

| Shape (65,536 records) | Activations/record, cohort vs directory | Cohort / directory wall | Confirmed improvements/hour, cohort / directory |
| ---------------------- | --------------------------------------- | ----------------------: | ----------------------------------------------: |
| near-clone (width 48)  | 0.30×                                   |                   0.59× |                                           1.62× |
| mixed (width 48)       | 0.65×                                   |                   0.82× |                                           1.19× |
| diverse (width 48)     | 1.00×                                   |                   1.11× |                                           0.92× |
| large-near-clone (256) | 0.08×                                   |                   0.56× |                                           1.77× |
| large-diverse (256)    | 1.00×                                   |                   1.08× |                                           0.99× |

Both modes count the same improvements per cohort in every row. The recurrent
cohort falls back to directory mode with one `[cohort] fallback` stderr line. It
took 1.36× directory wall time at 8,192 records and 1.06× at 65,536, and gave
0.76× and 0.93× the confirmed improvements per hour, because the creatures were
loaded twice.

```mermaid
flowchart LR
    F[Fitness.calculate] --> B[tryBatchScoreWithRustScorer] --> D["rust_scorer dir mode<br/>--cost / --race-stdio, no --cohort"]
    W[WorkerProcessor] --> E[Creature.evaluateDir] --> S[tryScoreWithRustScorer<br/>single-file mode]
    X[Discovery evaluateDiscoveryTasks / replay evaluateAll] --> W
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Audit the deployed native scorer entry points for ordinary evolution
  and Discovery scoring, including whether cohort is already used — evidence:
  `docs/evidence/rust-scorer-cohort-4222.md` §Audit — reviewer: met
- **partial** — Benchmark the existing Rust cohort route on representative
  near-clone, diverse, mixed, recurrent and large cohorts, with the same
  scores/corpus/sample/cost and an equal wall budget — evidence:
  `bench/RustScorerCohort.ts` (`runEqualBudget`),
  `docs/evidence/rust-scorer-cohort-4222.md` §Results — reviewer: partial —
  reason: all six shapes now run at both corpus sizes under an equal wall
  budget, but only on the CPU. This host has no GPU, so cohort mode (CPU only)
  was never measured against directory mode on the GPU. The bench can run that
  comparison on a GPU host (`COHORT_BENCH_DIRECTORY_GPU`). "Large" means wide
  creatures, not larger cohorts, and production-scale creatures were not run.
- **met** — Use the existing native scorer only; unsupported modes, union caps
  and fallback are explicit; selection and score semantics never change —
  evidence: `docs/evidence/rust-scorer-cohort-4222.md` §Fallback, §Parity —
  reviewer: met
- **partial** — If native cohort eligibility/routing or partitioning needs an
  enhancement, put it in the Rust scorer/core and link the dependency —
  evidence: `docs/evidence/rust-scorer-cohort-4222.md` §"Scorer-side changes
  that would reopen the decision" — reviewer: partial — reason: the three
  enhancements are named and none was put in TypeScript, but no NEAT-AI-scorer
  issue or PR is linked. None exists, and this run is not authorised to file one
  in a repository NEAT-AI's manifest does not declare.
- **partial** — Record actual backend, fallback, setup and I/O cost, and
  score/order parity — evidence: `docs/evidence/rust-scorer-cohort-4222.md`
  §Fallback, setup and I/O cost, §Parity — reviewer: partial — reason: the
  backend recorded is the CPU, not production's default; scorer-side setup
  (parsing, union build) is not timed apart from the run; parity is checked
  between the two modes only, with no solo-scoring reference.
- **partial** — Record confirmed improvements per hour — evidence:
  `docs/evidence/rust-scorer-cohort-4222.md` §"Equal wall budget and confirmed
  improvements per hour", `confirmedImprovementsPerHour` fields in both JSONL
  files — reviewer: partial — reason: these are rates from re-scoring one
  synthetic cohort, not from a live evolution run, and in the diverse shapes
  they are only a throughput proxy.
- **met** — Preserve deadlines, ordinary full-corpus confirmation and diversity
  — evidence: no production change; §Decision — reviewer: met
- **met** — No extra scoring scans in production merely to choose a mode —
  evidence: §Decision (b) — reviewer: met
- **partial** — Retain only proven gains and remove experimental dead code;
  coordinate Discovery #2593 and scorer #683, avoid parallel implementations —
  evidence: only the bench is retained; #683 is the route benchmarked —
  reviewer: partial — reason: #2593 is covered only in this summary (§Spec, a
  closed Discovery issue that does not touch scorer routing), not in the
  evidence doc.
- **met** — Public synthetic fixtures only — evidence: seeded generators in
  `bench/RustScorerCohort.ts` — reviewer: met

## Test Plan

- No test was added or edited. The change adds a benchmark (`bench/`) and
  evidence docs, with no production code. Unit tests do not measure timing under
  AGENTS.md "Unit Tests vs Benchmarks".
- Ran `deno run -A bench/RustScorerCohort.ts` against the built scorer at 8,192
  records (equal budget 10 s per mode) and 65,536 records (20 s per mode; the
  recurrent shape was a separate run appended to the same file). All exited 0
  and wrote the two committed JSONL files.
- Ran `deno fmt`, `deno lint` and `deno check` on `bench/RustScorerCohort.ts`,
  and `cspell` on the bench and both docs. All were clean.
- Ran `./quality.sh --rust-scorer-bin=<built rust_scorer> < /dev/null` on commit
  82f09646, before the equal-budget change. It passed: 10,881 passed, 0 failed,
  55 ignored. The change since then is confined to the bench and the docs.
  Without `--rust-scorer-bin` the gate stops early because no native scorer is
  on this host's PATH.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
