## Summary

The NEAT-AI package change for this tracker merged earlier in #4213. This PR
fixes a defect it left in its tests, and records which family follow-ups have
since merged.

Fleet hosts export `CARGO_TARGET_DIR`. The child `quality.sh` and helper runs in
`test/scripts/RustBuildCleanup.ts` inherited it. Production then correctly
treated that directory as an operator-owned target and kept it. So 9 of the 13
owned-target cases failed on every such host, and `./quality.sh` went red there.
The tests now clear inherited Cargo target overrides in their child processes.

`docs/RUST_BUILD_CLEANUP.md` now lists each follow-up with its pull request and
status. Six family pull requests are still awaiting review, so the tracker stays
open. Part of #4212.

## Spec

### Intent and Rationale

- Production behaviour is right: an operator-set target must be preserved. The
  defect is that the test inherited host state, so only the test changes.
- The issue asks for follow-ups to be linked as they close, so the audit record
  gains a pull-request and status column instead of a second document.

### Essential Design Decisions

- `isolatedEnv` copies the host environment with `clearEnv: true`, minus
  `CARGO_TARGET_DIR` and `CARGO_BUILD_TARGET_DIR`. Explicit per-test overrides
  are spread last, so the operator-target cases still set and test their own
  override.
- The two small `release` spawns pass no environment and read no Cargo
  variables, so they are unchanged.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@442c505b0022 — since
  2026-12-05T06:55:38Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **partially superseded**. #4213
  (merged 2026-12-05T09:16:46Z) already delivered the NEAT-AI package work and
  the Examples/Explore triage.
- Follow-up states were read through the GitHub API on 5 December 2026:
  - Merged, with their follow-up issues closed: core #915, Ockham #307, Rebase
    #153, Refinery #93, Snapshot #59 and Predict #66.
  - Merged, with no follow-up issue: Explore #682.
  - Open, mergeable and `REVIEW_REQUIRED`: Backpropagation #223, Discovery
    #2592, Forests #169, Lamarck #304, scorer #695 and Examples #902. Re-checked
    later the same day: none has changed state. All checks pass, except one
    still pending on Discovery #2592.
- `scripts/cargo-build-cleanup.sh` is byte-identical (`cmp`) to the copy on
  NEAT-AI-core `Develop`. So are the copies on the default branches of Ockham,
  Rebase, Refinery and Predict.
- This worker container sets
  `CARGO_TARGET_DIR=/var/tmp/vibe-cargo-target/NEAT-AI-5d15f9f9`. That is how
  the defect showed up.

## Evidence

Backend/test-only change; no UI files.

```mermaid
flowchart LR
    H[Host env: CARGO_TARGET_DIR set] -->|before: inherited| Q[quality.sh in test fixture]
    Q --> P[Target treated as operator-owned and preserved]
    P --> F[9 of 13 owned-target tests fail]
    H -->|after: isolatedEnv strips it| Q2[quality.sh in test fixture]
    Q2 --> O[Private run-* target, reclaimed]
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — Link repository-level follow-ups as they close — evidence:
  `docs/RUST_BUILD_CLEANUP.md` ("Follow-up status" table: 11 follow-up issues
  and 13 companion pull requests, each with its live status) — reviewer: partial
  — reason: the follow-ups closed so far are linked (core, Ockham, Rebase,
  Refinery, Snapshot and Predict, plus Explore #682). Still open:
  Backpropagation #222/#223, Discovery #2591/#2592, Forests #168/#169, Lamarck
  #303/#304, scorer #694/#695 and Examples #902, all awaiting review in
  repositories this run cannot merge. The table needs another update when they
  close.
- **partial** — Confirm cleanup after success, failure and interruption, and
  bounded reclamation of abandoned outputs on a later safe run — evidence:
  `test/scripts/RustBuildCleanup.ts`: "quality cleans owned nested targets after
  success / test failure / build failure", "INT/TERM cleans the owned target and
  preserves status", "a later run reclaims abandoned owned output" and
  "abandoned reclamation is bounded and progresses on later runs" (13 passed on
  this host). Merged on core, Ockham, Rebase, Refinery and Predict, each with a
  byte-identical `scripts/cargo-build-cleanup.sh`. Snapshot and Explore are
  audit-only. — reviewer: partial — reason: in Backpropagation, Discovery,
  Forests, Lamarck, scorer and Examples the change has passed CI on its open
  pull request but is not reviewed or merged, so it is not yet confirmed
  family-wide.

## Test Plan

- Edited `test/scripts/RustBuildCleanup.ts`. Three bash spawns now use
  `clearEnv: true` with `isolatedEnv(...)`: the quality.sh success/test
  failure/build failure loop, `helperRun`, and the concurrent-run test. No
  assertion or test name was removed or changed, so every behaviour it protected
  is still asserted.
- Base, with the host's `CARGO_TARGET_DIR` set: 9 failed, 4 passed. The first
  failure was
  `owned build output remains: /var/tmp/vibe-cargo-target/NEAT-AI-5d15f9f9`.
  With `env -u CARGO_TARGET_DIR` on base, all 13 passed, which confirms the
  inherited variable as the cause.
- Head, with the host's `CARGO_TARGET_DIR` set:
  `deno test -A test/scripts/RustBuildCleanup.ts < /dev/null` gave 13 passed, 0
  failed. The executor also saw 13 passed with
  `CARGO_TARGET_DIR=/tmp/host-shared-target`, which was not created, and with
  the variable unset.
- The operator-target cases ("preserves relative/absolute operator target")
  still pass their own `CARGO_TARGET_DIR` through `isolatedEnv`. They still
  assert that the operator target is kept, so the fix does not hide the
  preservation path.
- `deno test -A test/scripts/QualityScript.ts` gave 36 passed (this file is
  unchanged).
- `./quality.sh --skip-tests --skip-discovery < /dev/null` exited 0: format,
  lint, bash syntax, type check and WASM sync. The full `./quality.sh` exited 1
  before tests with
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`
  This host has no `../NEAT-AI-scorer` checkout and no `rust_scorer` on PATH, so
  the full test suite was not run here.

<!-- vibe-quality-gate-skipped reason="full ./quality.sh test stage needs a native rust_scorer absent on this host; --skip-tests --skip-discovery run passed and the touched tests passed" -->

Not checked: the full test suite (native scorer unavailable here), and CI on the
six open family pull requests beyond reading their current check states.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
