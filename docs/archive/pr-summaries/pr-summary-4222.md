## Summary

This PR checks where NEAT-AI calls the native scorer and benchmarks the scorer's
existing `--cohort` mode (NEAT-AI-scorer#683) on NEAT-AI-shaped synthetic
populations. No NEAT-AI path uses cohort mode today. The benchmark shows it pays
only for near-clone cohorts: 0.56–0.61× directory-mode wall time at 65,536
records. Mixed populations land at 0.84×, and diverse ones are 5–12% slower.
Production scoring is therefore unchanged: no flag is forwarded and no
TypeScript grouping is added. The audit, results, parity check, fallback cost
and the scorer-side changes that would reopen the decision are in
`docs/evidence/rust-scorer-cohort-4222.md`. The GPU backend and live
improvements per hour were not measured. Part of #4222.

## Spec

### Intent and Rationale

- The issue asks for the existing native cohort route to be measured before any
  of it is adopted, with only proven gains kept. So this PR delivers a benchmark
  and an audit, not a routing change.
- The bench drives the real `rust_scorer` binary on creature files written
  exactly as `src/score/BatchRustScorerBridge.ts` writes them. Both modes get
  the same corpus, cost (MSE), sample (none) and backend (CPU), and the mode
  order alternates on each repeat.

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

| Shape (65,536 records) | Activations/record, cohort vs directory | Cohort / directory wall |
| ---------------------- | --------------------------------------- | ----------------------: |
| near-clone (width 48)  | 0.30×                                   |                   0.61× |
| mixed (width 48)       | 0.65×                                   |                   0.84× |
| diverse (width 48)     | 1.00×                                   |                   1.11× |
| large-near-clone (256) | 0.08×                                   |                   0.56× |
| large-diverse (256)    | 1.00×                                   |                   1.05× |

The recurrent cohort falls back to directory mode with one `[cohort] fallback`
stderr line. At 8,192 records it took 1.37× directory wall time, because the
creatures were loaded twice.

```mermaid
flowchart LR
    F[Fitness.calculate] --> B[tryBatchScoreWithRustScorer] --> D["rust_scorer dir mode<br/>--cost / --race-stdio, no --cohort"]
    W[WorkerProcessor] --> E[Creature.evaluateDir] --> S[tryScoreWithRustScorer<br/>single-file mode]
    X[Discovery evaluateDiscoveryTasks / replay evaluateAll] --> W
```

## Acceptance Criteria

- **missing** — "Benchmark existing Rust cohort route ... equal wall budget" for
  the GPU backend — reason: this host has no GPU adapter, so both modes were
  measured on the CPU only (`NEAT_SCORER_GPU=off`).
- **missing** — "Record ... confirmed improvements per hour" — reason:
  `--cohort` is wired into no NEAT-AI path, and no live run with it exists to
  count confirmed improvements. The benchmark gives the per-cohort wall-time
  ratios instead.
- **missing** — "If native cohort eligibility/routing or partitioning needs an
  enhancement, put it in Rust scorer/core and link the dependency" — reason: the
  enhancement needed (a low-sharing automatic fallback, reusing parsed creatures
  on fallback, and compatibility with `--race-stdio`) belongs to
  `stSoftwareAU/NEAT-AI-scorer`. NEAT-AI's manifest does not declare that
  repository, so no branch was pushed there. The owning repository is named here
  so an operator can file it there.

## Test Plan

- No test was added or edited. The change adds a benchmark (`bench/`) and
  evidence docs, with no production code. Unit tests do not measure timing under
  AGENTS.md "Unit Tests vs Benchmarks".
- Ran `deno run -A bench/RustScorerCohort.ts` against the built scorer at 8,192
  and 65,536 records. It exited 0 and wrote the two committed JSONL files.
- Ran `deno fmt`, `deno lint` and `deno check` on `bench/RustScorerCohort.ts`.
  All were clean.
- Ran `./quality.sh --rust-scorer-bin=<built rust_scorer> < /dev/null` on the
  head commit. It passed: 10,881 passed, 0 failed, 55 ignored. Without
  `--rust-scorer-bin` the gate stops early because no native scorer is on this
  host's PATH.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
