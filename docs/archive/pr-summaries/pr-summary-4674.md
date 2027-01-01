<!-- cspell:ignore opensnoop -->

## Summary

`scripts/runlib.sh` now retries a release build once when cargo fails with
`could not parse/generate dep info`. The retry uses the same target directory,
so finished crates are kept. No other failure gets this retry.

The error was reproduced. Cargo names a `.d` file, but what vanished was the
crate's own source under `$CARGO_HOME/registry/src`. The downstream production
repository's background cache purge deletes that folder without checking for a
running build.

The purge itself is not fixed here. It belongs to that repository, which has two
issues open for this failure.

`scripts/runlib.sh` is copied from NEAT-AI-core, the file's one home, where the
retry is stSoftwareAU/NEAT-AI-core#1157, still open. The two files are not
identical: `_runlib_version_ge` here sets `IFS` on each `read` instead of with
`local IFS`, which Semgrep's `ifs-tampering` rule flagged. That difference stays
until the core PR takes the same lines.

Part of #4674

## Spec

### Intent and Rationale

- One deleted source folder cost a host an hour of building. A second attempt in
  the same target directory fetches the sources again and compiles only what had
  not finished.
- The change was made in NEAT-AI-core and copied here, because the header of
  `runlib.sh` forbids downstream edits and a later re-copy would undo one.

### Essential Design Decisions

- There is one dep-info retry per run, shared with the existing `E0658` path. A
  run that loses dep info, is healed by `rustup update`, then loses it again
  stops with cargo's status.
- The retry reacts to cargo's message, not to which path vanished, so it also
  covers a deleted `.d` file.
- Assumption: "regression test in `scripts/`" means `test/scripts/`, where this
  repository keeps its script tests.
- A source folder deleted before rustc opens it gives a different error, and
  that is still not retried, as the issue asks.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@29f853a6283d — since
  2027-01-01T03:06:05Z (issue opened). Checked by hand: `Develop` has no commit
  since then. Classification: **actionable**.
- The issue rules out GRQ's `worker/cleanup_cache.sh`. That is wrong: at
  `c8db0c60`, line 225 calls `purge_toolchain_caches`, which removes
  `registry/cache`, `registry/src`, `git/checkouts` and `git/db`.
- The failed run's log shows that purge being detached at 10:34. It also shows
  Deno downloading `@std/cli` again straight after the failure at 11:39, though
  the previous run on that host had used the same version. The purge clears
  Deno's cache immediately before Cargo's, so it had very likely reached that
  step. The deletion of `registry/src` itself is inferred, not observed.
- `rust_scorer` at `e6c804d3` has no build script and does not depend on arrow
  or parquet, so no scorer fix or new pin is needed.

## Evidence

Command-line change only, so there is no screenshot. Two comments on the issue
carry the findings:
[the reproducer](https://github.com/stSoftwareAU/NEAT-AI/issues/4674#issuecomment-8272909487)
and
[what the failed run's log shows](https://github.com/stSoftwareAU/NEAT-AI/issues/4674#issuecomment-8273126242).

Both versions of `runlib.sh` built a crate that uses `arrow-cast` and `parquet`
60.3.0 with real cargo 1.99.1, while GRQ's `purge_rust_cache` emptied a
throwaway `CARGO_HOME`:

| `runlib.sh` | Exit | Result                                                    |
| ----------- | ---- | --------------------------------------------------------- |
| Before      | 101  | `could not parse/generate dep info at: …/arrow_cast-….d`  |
| After       | 0    | Installed; the second attempt compiled 3 of the 50 crates |

```mermaid
flowchart LR
    B["cargo build"] -->|succeeds| I["install"]
    B -->|"lost dep info"| R["same build once more,<br/>same target directory"]
    R -->|succeeds| I
    R -->|"fails again"| X["cargo's exit status,<br/>nothing installed"]
    B -->|"any other failure"| O["as before"]
```

- `./quality.sh`: passed, 5469 passed, 0 failed, 1 ignored. The container had no
  `rust_scorer`, so one was built from the sibling checkout for the run.
- NEAT-AI-core: `tests/scripts/runlib.bats`, 117 of 117 passed. Its full
  `quality.sh` was not run here.

## Reproduction

- **symptom** — a long `runlib.sh` build exits 101 with
  `error: could not parse/generate dep info at: …/deps/arrow_cast-65540dfc9b67531e.d`
  and `No such file or directory (os error 2)`, and everything built is lost
- **status** — `verified` — the regression test was observed failing against the
  unfixed script (exit 101 after one build) and passing after the fix; the same
  happened with real cargo and the real purge
- **regression test** —
  `test/scripts/RunlibDepInfoRetry.ts::runlib retries once when cargo loses a crate's dep info, and installs`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what removes files under `run-*/target/release/deps/` during a
  live build, and quote the evidence (a reproducer, or an `fs_usage`/`opensnoop`
  capture on the Mac) in this issue. If it is rust_scorer's build script, fix it
  at NEAT-AI-scorer and pin the fixed rev here. — evidence: the reproducer and
  the log lines quoted in the two issue comments linked under Evidence; nothing
  removes the `.d` files, the crate sources go instead — reviewer: met (it
  repeated the reproducer, and notes that the purge causing the failure on the
  Mac is a strong inference, not observed)
- **met** — Until then, runlib retries the build **once** when cargo fails with
  `could not parse/generate dep info`, in the same scratch target so finished
  crates are reused. It logs one line naming the retry. Any other build failure
  is still not retried. — evidence: `scripts/runlib.sh`,
  `test/scripts/RunlibDepInfoRetry.ts::runlib does not retry any other build failure`
  — reviewer: met
- **met** — Regression test in `scripts/`: a fake `cargo` that deletes one
  `deps/*.d` file and exits 101 on its first call, then succeeds. The test
  asserts that runlib retries exactly once and installs. A second test fails the
  same way twice and asserts that runlib exits non-zero with both failures
  reported. — evidence:
  `test/scripts/RunlibDepInfoRetry.ts::runlib gives up when the dep info is lost twice, reporting both failures`
  — reviewer: met
- **missing** — Because this is a capability outage on a host, closing needs a
  quoted line from a later portfolio@Mac-Ultra-M2 sampler run where the neat-ai
  runlib build finished (``Finished `release` profile …`` followed by the
  install path), not inspection. — reviewer: missing — reason: external: needs a
  sampler run on that host after this merges; at 04:33 UTC on 1 January 2027 its
  newest published log was still the failed run
- **unrequested** — one extra stderr line when the retry fails the same way —
  reviewer: unrequested — reason: it tells the operator to look for a process
  deleting `$CARGO_HOME`, which cargo's own message hides
- **unrequested** — `_runlib_version_ge` sets `IFS` on each `read` — reviewer:
  unrequested — reason: Semgrep blocks the old line in a changed file
- **unrequested** — entries in `CHANGELOG.md` and `docs/RUST_BUILD_CLEANUP.md` —
  reviewer: unrequested — reason: they document the retry

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — canonical file edited downstream — evidence:
  `scripts/runlib.sh:311` — reason: still open. The retry is the same as in
  NEAT-AI-core#1157, but the two `IFS` lines in `_runlib_version_ge` are changed
  only here. Reverting them brings back a blocking Semgrep finding, so the core
  PR must take them
- **violation** — the second call site and the one-retry limit had no test here
  — evidence: `scripts/runlib.sh:939` — reason: fixed in this diff; two tests
  added to `test/scripts/RunlibDepInfoRetry.ts`
- **clean** — Australian English, no timing or source-grepping in tests,
  isolated temp directories, macOS and bash 3.2 portability, failure handling,
  exit status, secrets and dependencies. Three optional wording points (`above`
  for `below`, `same target directory`, the cause stated less absolutely) were
  also taken

## Test Plan

- Added `test/scripts/RunlibDepInfoRetry.ts` (5 passed):
  - lost dep info, then success: two builds, same target directory, installed
  - lost twice: exit 101, both failures reported, nothing installed
  - any other failure: one build, no retry (a control, green before the fix too)
  - `E0658`, then lost dep info: still retried once, and installed
  - lost dep info, `E0658`, lost dep info: no second dep-info retry
- No existing test was changed. `test/scripts/RustBuildCleanup.ts` and
  `test/scripts/BashScriptSyntax.ts` still pass.
- Not checked: a macOS run, and NEAT-AI-core's full gate.
- Remaining risk: until NEAT-AI-core#1157 merges with the two `IFS` lines,
  copying `runlib.sh` from core again would undo changes made here.
- Remaining risk: GRQ's purge can still delete sources mid-build. If it is still
  deleting when the retry runs, the build fails as before.
