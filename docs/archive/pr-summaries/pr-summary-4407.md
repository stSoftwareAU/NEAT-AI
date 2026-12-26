## Summary

CI now restores the commit-pinned Rust engines from the Actions cache instead of
compiling them on every pull request run. A new composite action,
`.github/actions/native-engine`, owns the three pins, the portable `RUSTFLAGS`
and the cache key. `coverage.yaml`, `native-backprop.yml` and
`discovery-gpu-off.yml` call it, and it builds only on a cache miss. A new
workflow, `seed-native-engines.yml`, fills the caches on pushes to Develop.

Closes #4407.

## Spec

### Intent and Rationale

- The same pinned sources were compiled on every run, and two workflows built
  the same NEW backprop engine. Both now share one cache entry.
- The seeding run would have needed a third copy of each pin, so the pins moved
  into the action. The three workflows now hold none.

### Essential Design Decisions

- Seeding is a separate workflow, not a `push` trigger on the three existing
  ones. The existing tests forbid that trigger on `native-backprop.yml` and
  `discovery-gpu-off.yml`, and the fleet rule keeps test workflows off
  default-branch pushes. The seed workflow builds and saves, and runs no tests.
- Only a push to Develop saves, matching `setup-neat`. A pull request that moves
  a pin therefore rebuilds on each run until it merges.
- The key holds engine, rev, OS, runner image, architecture, `rustc --version`,
  `RUSTFLAGS` and the hash of `scripts/native_engine.sh`. There are no
  `restore-keys`, so a near match can never supply a different engine.
- The script sets every source file's mtime to the pinned commit's time. Cargo
  judges freshness by mtime, so a fresh checkout would otherwise make it rebuild
  Discovery despite the restored target directory.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@8a7dc81160a0 — since
  2026-12-25T09:01:16Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. The overlapping
  commit, `cfaea6f1e86b` (#4430), narrows token scopes on the coverage shards
  and the version bump, and is untouched here.
- GitHub shares caches from the default branch with pull requests, so the first
  saving appears after this merges and the seed run finishes. This pull request
  itself misses the cache and builds from source.
- The Discovery target directory measured 2.0 GB on disk and 662 MB compressed
  on an aarch64 container. The x86-64 size on GitHub is not measured.

## Evidence

CI-only change; there is no UI. The real script was run in the container
(aarch64, `-C target-cpu=generic`, cargo 1.99.1) against the real engine
repositories:

| Step                                                            | Result                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| `build discovery` with no cache                                 | full release build, about 11 minutes                     |
| Archive the target, delete everything, `prepare` again, restore | the workflow's three `cargo test` commands: no recompile |
| Control: one source file given a new mtime                      | cargo reports `Dirty neat_ai_discovery` and rebuilds     |
| `build backprop-new`                                            | library built, then used by the full test run            |

Timings are indicative (shared, parallel host). The round trip used `tar`, not
the GitHub cache service.

The fleet's file-scoped workflow checks (`workflow_file_checks.ts`) report
nothing for the new or changed files. Their one finding, `gitleaks-drift` in
`quality.yml`, is in a file this change does not touch.

```mermaid
flowchart LR
    P["Push to Develop"] --> S["seed-native-engines.yml"]
    S -- "key missing: build, save" --> C[("Actions cache")]
    PR["Pull request job"] --> A["native-engine action"]
    C -- "exact key" --> A
    A -- "miss: build, do not save" --> E["Engine"]
    A -- "hit" --> E
```

## Test Plan

- Added `test/scripts/NativeEngineScript.ts`. It runs the real script with real
  git and stub `rustc`/`cargo`. Each key input changes the key on its own; the
  checkout is the pinned commit with its commit time; bad pins, an unknown
  engine or command, and missing variables are refused by name; the backprop and
  Discovery builds place the library; a failing or empty cargo run fails.
- Added `test/ci/NativeEngineCache.ts`, with shared loaders in
  `test/ci/_nativeEngine.ts`. It validates the action (pins, `RUSTFLAGS`,
  restore, `lookup-only`, build on a miss, Develop-only save) and the seed
  workflow (trigger, permissions, matrix equal to the engines the callers use).
  Every rule has a negative case.
- Edited `test/ci/NativeBackpropWorkflow.ts`: the pin tests read the action
  instead of job `env`, because the pins moved. The check that coverage and the
  native job use the same NEW engine now compares their `engine` inputs, and
  switching coverage to LEGACY is still rejected. The export assertions are
  unchanged and follow the renamed step.
- Edited `test/ci/CoverageBackpropEnv.ts`: the 40-hex pin and portable-CPU
  assertions now follow the job to the action. The upload assertions are kept.
- Edited `test/ci/DiscoveryGpuOffWorkflow.ts`: the `DISCOVERY_REV` rule and its
  three negative cases now target the action, with two new cases for the wrong
  or missing engine step. The trigger and timeout rules are unchanged.
- `test/architecture/training/RustTrainDirFrozen.ts`: comment only.
- Ran
  `./quality.sh --skip-discovery --rust-scorer-bin=<built outside the checkout>`:
  9961 passed, 0 failed, 45 ignored. `--skip-discovery` leaves out the local
  Discovery library build.
- Not checked: the save, restore and lookup steps on GitHub's own runners, the
  x86-64 build of Discovery under `target-cpu=x86-64-v2`, and the actual minutes
  saved. This pull request's CI exercises the x86-64 build; the cache steps are
  first exercised by the seed run after merge.
