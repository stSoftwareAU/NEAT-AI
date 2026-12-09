## Summary

#4236 and #4238 delivered the benchmark and its evidence. This PR corrects the
backend claims in that evidence. They were checked against NEAT-AI-scorer
`c6af5d9`, the scorer commit the bench ran. Two statements were wrong:

- The evidence doc and the bench header said `COHORT_BENCH_DIRECTORY_GPU` moves
  the solo reference to the GPU. The scorer's single-creature path runs on the
  CPU under every mode, so the solo reference is always CPU.
- The doc said the GPU directory kernel hosts creatures of at most 256 neurons.
  Larger creatures use the scratch kernel instead of being refused.

A new "Backend routing" section records the backend each NEAT-AI path gets.
Racing (`--race-stdio`) runs are always CPU. Under `--gpu auto`, only private-
kernel or shallow pools go to the GPU, so of the bench's shapes only the
width-48 ones would. Decision (c) and "Not measured" now say what forwarding
`--cohort` actually gives up, and "Not measured" gives the command a GPU host
would run, now with every width-48 shape, `recurrent` included. No production
code changed.

Two parts of the issue stay open, both outside this run's reach: the GPU-host
run, and linking a NEAT-AI-scorer dependency. Part of #4222.

## Spec

### Intent and Rationale

- The issue asks the evidence to "record actual backend". The earlier text
  assumed a 256-neuron GPU cap and a solo reference on the GPU. Neither holds in
  the scorer source, so a reader would have overrated what a GPU host changes.
- With the routing corrected, the CPU comparison already is the backend
  `--gpu auto` picks on a GPU host for the width-256 and production-scale
  shapes, and for every racing generation run. Only the width-48 shapes and
  shallow production shapes the bench does not model are still unmeasured on a
  GPU.

### Essential Design Decisions

- Documentation and a bench header comment only. The decision not to forward
  `--cohort` is unchanged, and the bench's code is unchanged.
- Each routing claim cites the scorer source at `c6af5d9` by `file:line`, so a
  later scorer change can be checked against it.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@67cf68aa590a — since
  2026-12-07T00:55:56Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. #4236 and #4238, the
  earlier PRs for this issue, are already on the base.
- The scorer source was read from a clone of stSoftwareAU/NEAT-AI-scorer at
  `c6af5d9` ("Replace yanked pin-project-lite dependency (Issue #698)"). Cohort
  code lives only in that repository (`rust_scorer/src/cohort.rs`). A code
  search of NEAT-AI-core finds no cohort implementation.
- A REST search of NEAT-AI-scorer for "cohort" on 2026-12-09 found one issue,
  #683 (closed), and two merged PRs, #684 and #692. No open issue tracks the
  scorer changes listed in the evidence doc
  (`gh issue list -R stSoftwareAU/NEAT-AI-scorer --state open --search cohort`
  returns nothing).
- At `c6af5d9`, the scorer's GPU hostability check ignores `forwardOnly`
  (`rust_scorer/src/multi_score.rs:1104-1107`). A recurrent creature is as
  GPU-hostable as a forward-only one of the same shape, so the bench's width-48
  `recurrent` shape belongs in the GPU-host command.
- This host has no GPU (`/dev/dri` absent, no `nvidia-smi`).

## Evidence

Backend/CLI-only change (an evidence doc and a bench comment); there is no UI.

- `docs/evidence/rust-scorer-cohort-4222.md` has a new §Backend routing and
  rewritten §Decision (c) and §Not measured.
- `bench/RustScorerCohort.ts`: the header now says the solo reference always
  runs on the CPU.

```mermaid
flowchart TD
    G["Generation scoring<br/>BatchRustScorerBridge.ts"] -->|"--race-stdio"| CPU1["CPU (cli.rs:471-476)"]
    G -->|"no racing, --gpu auto"| P{"pool topology"}
    P -->|"all ≤ 256 neurons, or shallow scratch"| GPU["GPU (width-48 shapes)"]
    P -->|"mixed or deep scratch"| CPU2["CPU (width-256, production-scale)"]
    S["Solo / worker single file"] --> CPU3["CPU under every mode (cli.rs:397-400)"]
    C["--cohort"] --> CPU4["CPU only"]
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — "Benchmark existing Rust cohort route on representative
  near-clone, diverse, mixed, recurrent and large cohorts, same
  scores/corpus/sample/cost and equal wall budget" — evidence:
  `docs/evidence/rust-scorer-cohort-4222.md` (§Results, §Backend routing, §Not
  measured), `bench/RustScorerCohort.ts` — reviewer: partial — reason: the CPU
  comparison of every shape is measured (#4236, #4238), but the GPU-backend run
  is not, because this host has no GPU adapter (`/dev/dri` absent, no
  `nvidia-smi`, no Vulkan ICD). An operator or a worker with GPU access runs the
  command in §Not measured on a GPU host. That command now lists every width-48
  shape, `recurrent` included.
- **partial** — "If native cohort eligibility/routing or partitioning needs an
  enhancement, put it in Rust scorer/core and link the dependency" — evidence:
  `docs/evidence/rust-scorer-cohort-4222.md` §"Scorer-side changes that would
  reopen the decision" — reviewer: partial — reason: the three enhancements are
  named and assigned to their owning repository, stSoftwareAU/NEAT-AI-scorer
  (`rust_scorer/src/cohort.rs`), and no grouping logic went into TypeScript. No
  dependency is linked: no open scorer issue tracks the changes, and NEAT-AI's
  manifests do not declare that repository, so this run cannot file there. An
  operator files the three changes with the worker's `route-issue` command, then
  links the new issue from that section.

## Test Plan

- No test was added or edited. The diff is an evidence doc and a comment in
  `bench/RustScorerCohort.ts`, with no code change.
- Every shape name in the §Not measured command, `recurrent` included, is a
  `SHAPES` entry in `bench/RustScorerCohort.ts`, so `selectShapes` accepts it.
- `deno fmt`, `deno lint` and `deno check` on `bench/RustScorerCohort.ts` were
  clean. `markdownlint-cli2` with the repository config reported 0 issues.
- `./quality.sh < /dev/null` ran twice:
  - On `5edba4b0`, steps 1–8 passed (format, lint, type-check, builds). Its
    1,700 s timeout stopped it in step 9, the test suite, after 4,463 tests had
    passed and none had failed. The host's load average was about 4.
  - On `7c2b26b8`, it finished with 10,830 passed, 8 failed and 104 ignored. All
    8 failures had one cause: the `rust_scorer` binary the gate built at start
    (`/var/tmp/vibe-cargo-target/NEAT-AI-5d15f9f9/release/rust_scorer`) was
    deleted from the shared cargo target directory during the tests. The errors
    read "Failed to spawn '…/rust_scorer': No such file or directory", and the
    file was gone afterwards. The failures were in
    `bench/score_per_hour_harness_test.ts` (4),
    `test/creature/EvolveScorerUtilisation.ts` (1) and
    `test/scripts/RustBuildCleanup.ts` (3).
- Re-run alone against a scorer built privately from NEAT-AI-scorer `c6af5d9`,
  the same three files gave 23 passed and 0 failed:
  `NEAT_AI_RUST_SCORER_BINARY_PATH=<built rust_scorer> deno test -A test/creature/EvolveScorerUtilisation.ts test/scripts/RustBuildCleanup.ts bench/score_per_hour_harness_test.ts`.
  This diff changes no code that those tests run.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
