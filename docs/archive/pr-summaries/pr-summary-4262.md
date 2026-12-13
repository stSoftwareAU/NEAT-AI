## Summary

`evolveDir` kept evolving when `libneat_ai_backpropagation` could not be loaded.
Each scheduled training task failed and only logged an error, so the run
finished with no backprop at all. With `trainPerGen > 0`, `evolveDir` now opens
the library once before it starts workers or builds a population. When the
library cannot be found or opened, `evolveDir` throws `RustTrainDirError` with
reason `LIBRARY_MISSING`. The message names every path searched and the fix, and
says that `trainPerGen: 0` evolves without backprop. Closes #4262.

## Spec

### Intent and Rationale

- The check runs at the entry point (`src/creature/CreatureTraining.ts:352`,
  before `initEvolveWorkers` at line 389) rather than in the per-task `.catch`
  in `NeatScheduling.ts`. That stops the run before the first generation, as the
  issue expects, and leaves the per-task failure handling unchanged.
- `checkNativeBackpropLoadable` opens its own handle, checks the ABI version and
  always closes the handle. It never touches the module's loaded-library state,
  so the main isolate does not keep the library open. Training still loads it in
  the workers, as before.
- `nativeBackpropSearchPaths` is now the one owner of the search order.
  `findNativeBackpropLibraryFromOptions` iterates it, so the paths named in the
  error are the paths actually searched.

### Essential Design Decisions

- "Backprop is enabled for a run" means `config.trainPerGen > 0`. That is the
  only gate on scheduling training in `NeatEvolution.ts`. With `trainPerGen: 0`
  no library is needed, and the run starts as before.
- The issue asks for `evolveRL` to stop as well. I did not add the check there.
  `evolveRL` builds its `Neat` with an empty worker pool, so `scheduleTraining`
  logs "No workers available for training" (`src/NEAT/NeatScheduling.ts:612`)
  and returns. An RL run never trains. Its default `trainPerGen` is 1, so a
  check there would refuse every RL run on a host without the library, for
  training that never happens. A comment at
  `src/creature/CreatureTraining.ts:1148` records this.
- `RustTrainDirError` with reason `LIBRARY_MISSING` is reused rather than a new
  error type, so a caller catches one error for a missing library from
  `trainDir` and from `evolveDir`.
- A library that is found but fails to `dlopen`, or that reports the wrong ABI,
  is refused as well. The message names that path and the cause.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@aa0f35ab1d07 — since
  2026-12-13T02:35:41Z (issue opened) — NOT verified: `NativeBackpropLibrary.ts`
  is named without a directory and is not a file at the root of Develop, so it
  was not checked.
- Classification: **actionable**. The worker's check was unverified, so I ran
  `gh api` on the commits since the issue opened for
  `src/architecture/training/NativeBackpropLibrary.ts`,
  `src/NEAT/NeatScheduling.ts`, `src/creature/CreatureTraining.ts` and
  `INTENT.md`. None of them has a commit since then, and Develop is still
  `aa0f35ab`.
- The quality gate needs the library and the native `rust_scorer`, and this
  worktree has neither as a sibling. I built both into scratch directories:
  - NEAT-AI-Backpropagation at `b728aa3d` (the revision `coverage.yaml` pins);
  - NEAT-AI-scorer at `396d576`.
- The host's own NEAT-AI-Backpropagation checkout is 0.1.56, older than the
  0.1.59 `targetError` capability. Against a build of it,
  `test/architecture/training/TrainingTargetError.ts` fails on the base commit
  too. With the pinned revision it passes.

## Evidence

Backend-only change; no UI files are touched.

```mermaid
flowchart LR
    E[evolveDir] --> C[createNeatConfig]
    C --> T{trainPerGen > 0?}
    T -- no --> W[initEvolveWorkers / first generation]
    T -- yes --> P[checkNativeBackpropLoadable<br/>find, dlopen, ABI check, close]
    P -- loadable --> W
    P -- not found / failed to load --> X[throw RustTrainDirError<br/>LIBRARY_MISSING, paths searched]
```

- `test/creature/EvolveDirBackpropPreflight.ts` runs the real `evolveDir` on a
  small bounded run (`iterations: 1`, six creatures, one worker). It stubs
  nothing and asserts only what a caller can observe:
  - With `trainPerGen: 2` and an empty search it rejects with `LIBRARY_MISSING`
    naming the searched `.cargo/lib` path. The caller creature's exported JSON
    is unchanged and the creature store is empty, so no evolution output exists.
  - With `trainPerGen: 0` and the same empty search it completes: the result
    reports at least one generation and a finite error and score.
  - With the default (production) search and the real library, `trainPerGen: 2`
    completes the same way.
- `test/architecture/training/NativeBackpropPreflight.ts` covers three cases:
  - a missing library: all five searched paths appear in the message;
  - an unloadable file: the message names the path and the `dlopen` error text,
    which the test takes from a real `Deno.dlopen` call;
  - the real library: it loads. The `trainPerGen: 0` case moved out of this
    file: it only called a void helper, and the `evolveDir` run above now covers
    it with outcome assertions.
- Issue numbers cited in the diff: #4262 (this issue). #4241 was already cited
  in the touched files.

## Test Plan

- New: `test/architecture/training/NativeBackpropPreflight.ts` (three tests) and
  `test/creature/EvolveDirBackpropPreflight.ts` (three tests). No existing test
  was edited.
- **Review change:** the first version of the `evolveDir` tests replaced
  `Neat.prototype.populatePopulation` with a rejecting stub and asserted its
  call count. Those tests are now real bounded runs that assert returned results
  and observable state, as described under Evidence.
- **Red run on base behaviour:** I removed the `assertBackpropLibraryForRun`
  call from `evolveDir` and ran `test/creature/EvolveDirBackpropPreflight.ts`.
  The `trainPerGen > 0` test failed: the run carried on and each training task
  logged `RustTrainDirError`, so nothing rejected. With the call restored, the
  library-free cases pass.
- **Existing tests:**
  `test/architecture/training/NativeBackpropCargoLibLayout.ts` and
  `test/architecture/training/RustTrainDirBridge.ts` pin the search order that
  `findNativeBackpropLibraryFromOptions` now takes from
  `nativeBackpropSearchPaths`. Both pass.
- **Full gate:** the earlier full run
  (`./quality.sh --rust-scorer-bin=<scratch build> < /dev/null` with
  `NEAT_AI_BACKPROP_LIB_PATH` set to the pinned build, code commit `f173f33b`:
  10374 passed, 0 failed, 45 ignored) predates the test rewrite. After the
  rewrite I ran `deno fmt`, `deno lint` and `deno check` on both test files
  (clean) and ran both files. The container used for the rewrite has no
  `libneat_ai_backpropagation`, so the two tests that need the real library
  (`the real library loads` and
  `the default search finds the real library and
  trains`) were not run there;
  the other four pass. CI runs them.
- **Not checked:**
  - There is no test for a library that loads but reports the wrong ABI, since
    that needs a native double built for the purpose. The branch is three lines
    in `checkNativeBackpropLoadable`.
  - The tests that use the real library need it to be resolvable. The quality
    gate already requires that.
