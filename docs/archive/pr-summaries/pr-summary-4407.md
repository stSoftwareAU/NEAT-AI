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
- Pull requests can restore a matching default-branch cache. The first Develop
  seed run and the resulting savings remain unverified.

## Evidence

At `bb196b75`, the coverage library build, native deadline tests, GPU-off
Discovery tests and quality job passed. Seven coverage shards passed.
[Shard 1](https://github.com/stSoftwareAU/NEAT-AI/actions/runs/51977352316/job/160706484814)
received HTTP 403 during the unchanged Deno and WASM setup, before downloading
the library. The merge job failed because the shard uploaded no status. Both
checks passed on the pull request merged as the Develop base (#4428).

Locally, `./build.sh --verify-only` passed with Deno 2.9.9. The partition check
covered all 1,455 files exactly once across eight shards. Replaying the merge
failure step with one missing status exited 1 as designed. The hosted setup
failure could not be reproduced locally.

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

The following five suites passed locally with `deno test -A` (45 passed, 0
failed). The workflow tests follow the engine selection to the shared action
because the individual jobs no longer declare their own pins or CPU flags.

- `test/scripts/NativeEngineScript.ts` exercises pinned checkouts, cache keys,
  source timestamps, build outputs and failure handling with real Git and stub
  Rust tools.
- `test/ci/NativeEngineCache.ts` checks cache policy, pins, portable builds and
  the Develop seed matrix.
- The old comparison of job-local backprop revisions is obsolete. Coverage must
  still use the same NEW engine as the native job, with distinct NEW and LEGACY
  pins and both paths exported. See
  `test/ci/NativeBackpropWorkflow.ts::Issue #4240: coverage.yaml builds the native workflow's NEW engine`
  and
  `test/ci/NativeBackpropWorkflow.ts::Issue #4240: a coverage.yaml pinned to the LEGACY engine is rejected`.
- Coverage still requires a pinned library built for the shard CPUs. See
  `test/ci/CoverageBackpropEnv.ts::Issue #4241: the backprop-lib job builds a pinned engine`
  and
  `test/ci/CoverageBackpropEnv.ts::Issue #4241: the shared library is built for any runner's CPU`.
- Discovery still requires a full commit pin and the correct engine. See
  `test/ci/DiscoveryGpuOffWorkflow.ts::discovery-gpu-off workflow: DISCOVERY_REV is a full 40-hex commit`
  and
  `test/ci/DiscoveryGpuOffWorkflow.ts::discovery-gpu-off workflow: the job builds Discovery through the native-engine action`.
