# Changelog

All notable changes to `@stsoftware/neat-ai` are documented here.

The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

> [!NOTE]
> Patch releases are cut automatically: every pull request merged into `Develop`
> bumps the patch version (`.github/workflows/update-package-version.yml`); the
> publish workflow (`.github/workflows/publish.yml`) then publishes that version
> to JSR and creates the matching GitHub release from the same commit. The
> published `@stsoftware/neat-ai` version therefore advances faster than this
> file. This changelog records **notable** changes grouped under the minor or
> major version that introduced them; the routine auto-patch releases in between
> are not listed individually.

**Sibling docs:** [`README.md`](./README.md) — overview;
[`AGENTS.md`](./AGENTS.md) — coding conventions;
[`CONTRIBUTING.md`](./CONTRIBUTING.md) — contributor guide;
[`SECURITY.md`](./SECURITY.md) — vulnerability disclosure policy;
[`docs/README.md`](./docs/README.md) — topic index.

## [Unreleased]

### Added

- `scanForSquashImprovements` can have the `rust_scorer` program score many
  changed creatures in a call (`scorer: "program"`, `batchSize`), which reads
  the training data once for all of them. It can also try output neurons
  (`includeOutputs`) and end once there is an improvement after a given time
  (`enoughAfterMs`). The result says so in `hadEnough`, `unscored` and
  `scorerCalls`. Without these options a scan does what it did.
  `combineImprovements` takes `"program"` too.

- **Issue #4653:** a small Rust program needs nothing but the `neat-ai` crate.
  `neat_ai::evolve::evolve` runs to the end and gives the best creature with its
  result. `Judge::Records` takes training data that is in memory, options are
  read from text, `neat_ai::random::Numbers` gives seeded random numbers, and
  `neat_ai::neat_core` has the creatures. `neat-ai/examples/xor.rs` uses all of
  that and is run as a test. The package and `libneat_ai` use NEAT-AI-core
  0.51.0.

- **Issue #4493:** what evolution does today is written down before a Rust loop
  replaces it. `test/fixtures/evolution/` holds one whole generation and the
  merging of finished training and discovery work. `bench/evolution/` holds the
  frozen comparison: ten seeds on public data, the rule and the TypeScript
  results. The score-per-hour harness takes `--creature` and `--cost`, and `0`
  for no generation cap or no time budget.

- **GRQ #5914:** a discovery round no longer skips analysis because the corpus
  is large. When the measured record rate cannot cover the whole shuffled file
  list, recording narrows to the prefix it can finish (`planRecordFileSetSize`,
  90% of the remaining budget) instead of aborting, and
  `discoveryMinRecordCoverage` is measured against that set. A
  `skipped-record-coverage` result now carries a `recordCoverage` report. A
  narrowed set that times out with fewer than 10 files recorded is still
  skipped, so a 5-file sample never passes the 50% floor as complete.

- **Issue #4303:** the vendored NEAT-AI-core bundle moves to `8801efd`, which
  exports the score formula. New `WasmStandaloneFunctions` wrappers
  `wasmValuePenalty`, `wasmMagnitudePenalty`, `wasmMeanMagnitudePenalty`,
  `wasmSumMagnitudePenalties`, `wasmCalculateScore` and `wasmMagnitudeCost` call
  core directly: each throws a named error when the bundle is unavailable, and a
  core refusal (NaN, a negative error, a non-whole count) surfaces as a thrown
  `Error`.

- **Issue #4304:** `Score.ts` now takes its penalties and final score from those
  wrappers, and the TypeScript formula is deleted. `valuePenalty` accepts finite
  values above `Number.MAX_SAFE_INTEGER`; scores are unchanged.

- **Issue #4260:** freezing now holds under structural edits. Add-synapse,
  remove-synapse, remove-neuron, a squash change and crossover leave a frozen
  neuron (type, bias, squash, inward synapses) and every frozen synapse in
  place; a new synapse may still land on a non-frozen output neuron. New
  `refitFrozenCandidates` replaces one frozen bias or weight with each
  caller-supplied finite value as its own candidate creature; the caller scores
  them, and rejecting one value never drops another. A value beyond the shared
  weight/bias magnitude limit is rejected per value, never clamped silently.

- **Issue #4241:** the back-propagation tests deleted with the TypeScript
  trainer (#4252) are restored under `test/restored-backprop/`, now run against
  the Rust trainer through `trainDir`. This is step one of moving them: they
  prove the Rust trainer does what the TypeScript tests asked before the tests
  move into Rust. Each file names its original and every change made to it.
  Tests that called removed TypeScript functions directly move to Rust instead,
  and each file's header says where. One test is dropped: "hidden bias updates
  through near-zero outbound weight" expected a bias to move when its true
  gradient is about 1e-10; `NearZeroWeightClamping.ts` gives the reason.
- `outputWeights` on `NeatOptions` and `TrainOptions`: per-output weights that
  turn `MSE` / `RMSE` into a weighted cost (each output's squared error times
  its weight, averaged over the outputs), for multi-output creatures such as
  GRQ's five-horizon FX models. The weighted cost is computed only in Rust:
  `rust_scorer --output-weights` scores it on the per-creature, batch and worker
  paths, and `libneat_ai` trains with it, per generation too. There is no
  TypeScript or WASM fallback: invalid weights, a cost other than `MSE` /
  `RMSE`, `outputRanges` or a weight count that differs from the creature's
  outputs throw a `ConfigurationError`; a scorer that cannot apply the weights
  throws a `ScorerStrictError` (reason `OUTPUT_WEIGHTS`).
- **Issue #4241:** `trainDir` stops at `targetError` again. The TypeScript loop
  stopped once the best error met `targetError`; the Rust trainer ignored it and
  ran every epoch. `targetError` (default 0.05) now goes to the trainer when the
  library advertises the `targetError` capability (NEAT-AI-Backpropagation
  0.1.59), and the trainer stops after the epoch whose best error, measured with
  the run's cost, meets it. An older library is not sent the field; the run
  trains every epoch and logs one warning per library. The deleted test
  "trainDir stops when it reaches the target error" is restored against the Rust
  trainer.

### Changed

- **Issue #4679:** CI jobs that push or open pull requests no longer use the
  long-lived `ACTIONS_PUSH` PAT. They mint a short-lived GitHub App token for
  this repository. An administrator must set `ACTIONS_PUSH_APP_CLIENT_ID` and
  `ACTIONS_PUSH_APP_PRIVATE_KEY`; until then, put the version bump in your own
  push (`docs/REPO_GOVERNANCE.md`, "Bot push authentication").

- **Issue #4653:** Rust makes every new creature. `new Creature()`,
  `creatureForProblem` and `creatureForDataset` ask it, and the TypeScript that
  did so is deleted. Making a creature now needs the native library. A run with
  a seed starts with other creatures than before. What cannot be made is refused
  with a `TopologyError`, where some of it was a `RangeError`.
  `outputLayer.squash` now also counts for a creature without `layers`.

- **Issue #4509:** the tests of learning by playing are now Rust tests, listed
  in `docs/evidence/evolution-tests-4509.md`. Those of TypeScript adapters stay.

- **Issue #4507:** more TypeScript that only its tests still called is deleted:
  the upgrade of a creature from an old file (NEAT-AI-core loads such files),
  the frozen structure check, `BufferPool` and `assertPathContained`.

- **Issue #4507:** the TypeScript adapter of fine tuning is deleted. Nothing but
  its tests had called it since evolution runs in Rust. Those tests are now Rust
  tests, listed in `docs/evidence/evolution-tests-4507.md`.

- **Issue #4507:** the TypeScript that bred a child, `Offspring`, is deleted,
  with its benchmarks. Nothing but its tests had called it since evolution runs
  in Rust. The 90 recorded children are held by NEAT-AI-core, and
  `docs/evidence/evolution-tests-4507.md` says which Rust test took over from
  which. No more files `offspring-wasm-compile-trap-…` are written.

- **Issue #4507:** the TypeScript mutator is deleted. Nothing but its tests had
  called it since evolution runs in Rust. Its tests are now Rust tests:
  `docs/evidence/evolution-tests-4507.md` says which one took over from which.
  The study of lineage-informed offspring (#4155) and the benchmark of the
  depth-aware squash bias (#3974) went with it. Their results stay in
  `docs/evidence/`.

- **BREAKING — Issue #4508:** creatures can learn by playing without any
  JavaScript. Write a `neat_ai::episodes::Environment` in Rust, and a run plays
  the episodes on its own threads; `neat-ai/examples/walk` shows how. `evolveRL`
  and `EpisodeAdapter` stay for environments in JavaScript, and Rust now chooses
  their seeds and makes fitness and milestones of the rewards.
  `defaultRewardToError` is gone: the error is `max(0, -meanReward)`, as before.
  With an `rng` option the episodes follow from it too, so such a run can be
  repeated. `onEpisodeTrials` hears of the episodes through the run, so shortly
  after they were played.
- **BREAKING — Issue #4506:** Rust, in `libneat_ai`, runs the whole of
  `evolveDir` and `evolveDataSet`: every generation, its trainings and
  discoveries, the deadlines, and the saving of the population. The TypeScript
  loop is deleted. `evolveRL` uses the same Rust run, and still plays its
  episodes in TypeScript. `neat_ai evolve` evolves a creature without any
  JavaScript. A seeded run gives another result than before. Gone, with nothing
  in their place: `[Utilisation]` lines; `workerUtilisation`,
  `breedingSubPhases`, `preWarmMs`, `pipelineOverlapMs` and `memoryEvictionMs`
  of the generation events; and every `memory_pressure` event, though its type
  stays. The `memory` options for heap snapshots and back-off are still
  accepted, and no longer do anything; the others apply to discoveries. The
  generation events also name the best creature, as `bestUuid`. A training that
  fails no longer takes a place in the next population. When no thread starts,
  `evolveDir` throws a `DiscoveryError`, not a `WorkerInitFailedError`. No
  training can keep the threads that score and breed, so a run never ends with
  the `terminationReason` `"no-lanes"` of 9.1.199, and the type no longer has
  it.
- **The parity gate and `quality.sh` build the Rust tests much faster**, under a
  `release-test` profile without `lto = "fat"`. The library itself is built as
  before. The gate had begun to run out of its 45 minutes in CI.
- **Issue #4506:** a search opens its own GPU process, in Rust, and ends it. It
  also clears away the folders that crashed searches left behind.
  - `getGpuBackendInfo()` no longer has `adapterName`, which was never filled.
    With no library it throws, like everything else that needs one.
  - A search holds a lock on its folder, in place of a file with its process id.
    `cleanOrphanedDiscoveryDirs()` leaves a locked folder alone, whatever its
    age, and removes any other that is older than `maxAgeMs`. That has to be a
    number of milliseconds.
  - While there is no GPU, each search looks again. One that was found is not
    looked for again.
  - The outcome `skipped-discovery-unavailable` is gone. A run without the
    library already stopped before it could give it.

- **Issue #4506:** Rust, in `libneat_ai`, scores a population. It has
  NEAT-AI-scorer's code built in, so a generation no longer needs WASM, and it
  starts the `rust_scorer` program, reads its answers and holds the race.
  `src/score/` and `src/multithreading/EvaluationScheduling.ts` are gone.
  - A program that is missing, or too old for what is asked, is not used. The
    library scores in its place, and the log says so once.
  - The program gets the output weights too, and creatures with loops when
    `feedbackLoop` is off.
  - `rustScorer.batch: false` has the library score a generation, in place of
    one process for each creature.
  - The first generation races too, because the size of the data files says how
    many records there are.
  - `parallelEvaluation.topologyGrouping` is still accepted and changes nothing.
  - When no worker can score any more, the run stops with an error. It used to
    give the work to the workers that it had already given up.

- **Issue #4506:** Rust, in `libneat_ai`, reads CRISPR DNA and puts it into a
  creature. What `CRISPR`, `validateDNA`, `Upgrade.CRISPR` and `editAliases`
  take and give is the same, apart from this:
  - A new hidden neuron takes the `uuid` in the DNA, so later DNA can name it,
    also after the creature has been saved. The same DNA on the same creature
    now makes the same creature.
  - An output that append mode turns into a hidden neuron gets a new UUID.
  - Synapses that insert mode leaves alone keep their tags and stay frozen.
  - `Upgrade.CRISPR` renames old fields, and no longer adds numeric ids for
    UUIDs. DNA can name neurons by UUID as it is.
  - DNA that is refused is logged as one warning with the reason, without a copy
    of the whole creature.

- **Issue #4506:** Rust, in `libneat_ai`, chooses which creatures of a
  generation mutate and how, decides by chance whether a change stays, and
  counts what each operator did. The TypeScript that did is deleted. The rules
  are the same, but a seed gives another run than before, because Rust draws its
  own numbers. A creature that an operator changed is no longer compiled to WASM
  (WebAssembly) to see whether it can be, because core checks every change
  itself; so the `[Mutator] reverting mutation` line and the
  `mutator-wasm-compile-trap-*` files are gone. The event loop watchdog names
  the step `mutation-turn` instead of `mutation-operator:<name>`.

- **Issue #4502:** `evolveDir` runs its scoring, training, discovery and
  breeding on threads inside `libneat_ai`, and starts no Deno worker. A thread
  that Rust is still using can't keep the process alive, so
  `exitOnUnreclaimableWorkers` is deprecated and does nothing. The threads read
  no WASM (WebAssembly), so `fetchWasmForWorkers()` helps only `evolveRL()` and
  your own workers, and `NEAT_AI_WORKER_INIT_TIMEOUT_MS` no longer matters to
  `evolveDir`. `DISCOVERY_HEAP_SIZE_MB` still says how much memory to count for
  each worker, but sizes no heap. The `[WasmWorkerInit]` and `[worker N]` lines
  are gone from its log.

- **Issue #4502:** Rust, in `libneat_ai`, finishes a training: it tries the
  synthetic synapses and takes out those that stayed untrained, and makes the
  smaller copy. The TypeScript that did is deleted. With `syntheticSynapses` on,
  the trained creature is no longer swapped for its compacted variant when an
  untrained synapse goes; the smaller copy comes beside it, as in any other
  training. A smaller copy that isn't valid is refused with a warning instead of
  being repaired.

- **Issue #4620 (breaking):** training runs inside `libneat_ai`, so
  `libneat_ai_backpropagation` can be removed from machines that only have it
  for this package. `NEAT_AI_BACKPROP_LIB_PATH` is no longer read. The same
  request gives the same creature, error and trace. `timedOut` and `bestMeasure`
  are now set on every training result, and the `[training-backend]` line no
  longer has a `capability`. A `RustTrainDirError` no longer has the reasons
  `FROZEN` and `OUTPUT_WEIGHTS`, which only an older library gave;
  `LIBRARY_MISSING` now means that `libneat_ai` is too old to train. A training
  that fails throws a `DiscoveryError`, where it was a plain `Error`. A newer
  `libneat_ai` still serves earlier packages.

- **Issue #4620:** the package and `libneat_ai` use NEAT-AI-core 0.50.24. It
  refuses a creature that has a connection leading to an input
  ([NEAT-AI-core#1140](https://github.com/stSoftwareAU/NEAT-AI-core/issues/1140)).

- **Issue #4490:** NEAT-AI-core keeps a creature's memetic record: what a child
  or a mutated creature takes up from its parent, putting a creature back to
  what its record says, and which way its biases and weights have been heading.
  The TypeScript that did is deleted. The same creatures and records give the
  same answers. One thing changes: when a turn's mutations change nothing but
  its repair does, the creature keeps what still fits of its record.

- **Issue #4500:** Rust, in `libneat_ai`, decides who of a generation lives on,
  who breeds with whom, and in which order. The same scores and random draws
  give the same pairs. Two things change. The child that takes the place of a
  duplicate gets its father by the same rule as the others, so the same random
  numbers may give it another one. And a generation with an unscored creature
  has an average of `-Infinity`, where it used to stop the run. Update the
  library together with the package: `./scripts/runlib.sh`.

- **Issue #4498:** Rust, in `libneat_ai`, shares out a population between its
  species and between kinds of creature, and says until when a run and each of
  its training tasks may go on. The same runs get the same numbers. Update the
  library together with the package: `./scripts/runlib.sh`.

- **Issue #4496:** Rust, in `libneat_ai`, sorts creatures into species, takes
  the statistics of each, and finds those that have stopped improving. The same
  creatures get the same species keys, statistics and places. `Genus` and
  `Species` stay, without `Species.lastCreature`. Update the library together
  with the package: `./scripts/runlib.sh`.

- **Issue #4492:** Rust, in `libneat_ai`, does Intelligent Design:
  `scanForSquashImprovements`, `combineImprovements`, `applyNeuronChanges`,
  `makeModifiedCreature`, `cleanKnowledge` and `getNeuronsToTest`. The
  TypeScript that did is deleted, and so are the workers that scored for it. The
  same creature, data and random numbers give the same improvements and files.
  Update the library together with the package: `./scripts/runlib.sh`.

  These are no longer exported: `IntelligentDesignWorkerHandler`,
  `makeModifiedCreatureWithPrevious` and `shuffle`. A scan takes no
  `createWorker`, `writeText`, `writeTextSync` or `remove`.

  Eight things differ:

  - A frozen neuron keeps its squash, and so does an `IF` neuron when leaving
    `IF` would change a frozen synapse. `getNeuronsToTest` leaves both out.
  - `makeModifiedCreature` refuses a squash that the neuron already has, under
    any of its names. `getNeuronsToTest` leaves such a neuron out.
  - An improvement has to beat the creature as it is, by the same scorer, and
    not only `bestScore`, which can come from another one.
  - A folder without training data and a squash that does not exist stop the
    work before it starts.
  - A scan tries one neuron per thread, and its alternatives right after it on
    the same thread. So no alternative is left out because many were waiting.
  - `onProgress` is told at most every 250 ms.
  - A failure in `errors` has no `name`.
  - NEAT-AI-scorer gives all scores, which can differ from `Creature.scoreDir()`
    after the sixth digit.

- **Issue #4491:** Rust, in `libneat_ai`, makes the fine-tuned candidates: of a
  whole generation, and of a creature that was trained. The TypeScript that did
  is deleted. The same creatures and random numbers give the same candidates.
  The work is on another thread, so it no longer holds the main one, and no pool
  worker compacts for it. Update the library together with the package:
  `./scripts/runlib.sh`.

  Five things differ:

  - A generation takes one number from the main random source for all of its
    fine tuning. So a run with a `seed` goes another way than it did before.
  - A creature with a score of 0 can be tuned again from its record, like any
    other. One whose score is not finite can't.
  - A record that names a neuron the creature does not have is used without that
    part. Before, it stopped the generation.
  - A creature in the population that has no score, or a higher one than the
    fittest, stops the run with a `TopologyError` in place of a
    `ValidationError`. The message is the same.
  - The watchdog's operations are `fine-tune-start`, `fineTuneImprovement`,
    `retry` and `training-fine-tune`. There are none for steps within these.

- **BREAKING — Issue #4471:** NEAT-AI-Discovery is part of NEAT-AI's own Rust
  library, `libneat_ai`, and `libneat_ai_discovery` is no longer opened. A
  machine that runs discovery needs one library in place of two. Install it with
  `./scripts/runlib.sh`, which now also puts the program `neat_ai` in
  `~/.cargo/bin`: discovery starts it for its GPU work.
  `NEAT_AI_DISCOVERY_LIB_PATH` is no longer read; `NEAT_AI_LIB_PATH` names the
  library's place. `./quality.sh --skip-discovery` is gone, because every test
  run builds the library. See
  [troubleshooting](docs/troubleshooting/DISCOVERY.md#-installing-libneat_ai).
- **Issue #4470:** Rust, in `libneat_ai`, builds discovery's candidates: added
  synapses and neurons, changed squashes, removals, coordinated plans, combined
  candidates, and those that the caches supply. It also applies a cached entry
  for replay. The TypeScript that did is deleted. The same proposals give the
  same candidates, in the same order and with the same tags and descriptions.
  Update the library together with the package: `./scripts/runlib.sh`.

  Five things differ:

  - A proposal that cannot be used is left out with a line in the log. Before,
    some of them stopped the whole build, and one that named a squash that does
    not exist gave a creature that could not run.
  - A coordinated plan that changes the number of outputs, leads a synapse to an
    input, or adds a neuron named like an input is refused.
  - The memetic record is cleared when synapses or neurons are added or a squash
    changes, because it describes the network from before the change.
  - A neuron that core could not remove no longer changes its neighbours'
    weights.
  - A creature that is not valid after its change is repaired by core.
- **BREAKING — Issue #4489:** the training orchestration around the
  NEAT-AI-Backpropagation engine moved from TypeScript to the `neat-ai` crate,
  through `training.*` calls of `libneat_ai`. Training now needs `libneat_ai`,
  and `evolveDir` with `trainPerGen` above 0 stops at start-up when it cannot be
  loaded, or is too old to have those calls. An infinite `iterations` is now
  refused with `ConfigurationError` (`NOT_FINITE`). Rust checks the run's
  deadline before each unbounded finalisation stage, the last one being
  validation of the compacted copy. If the deadline has passed before that
  validation starts, no further stage starts and the trained creature is
  returned without a compacted copy; if it passes during validation, the copy is
  still returned. A run that returns from the engine after its deadline runs no
  finalisation stage except dropping synthetic probes. `timedOut` still means
  that the engine itself stopped the run. Synapse tags, which the engine leaves
  out, now survive training. Update the library together with the package:
  `./scripts/runlib.sh`.

- **BREAKING — Issue #4471:** NEAT-AI-Discovery is part of NEAT-AI's own Rust
  library, `libneat_ai`, and `libneat_ai_discovery` is no longer opened. A
  machine that runs discovery needs one library in place of two. Install it with
  `./scripts/runlib.sh`, which now also puts the program `neat_ai` in
  `~/.cargo/bin`: discovery starts it for its GPU work.
  `NEAT_AI_DISCOVERY_LIB_PATH` is no longer read; `NEAT_AI_LIB_PATH` names the
  library's place. `./quality.sh --skip-discovery` is gone, because every test
  run builds the library. See
  [troubleshooting](docs/troubleshooting/DISCOVERY.md#-installing-libneat_ai).
- **Issue #4471:** Rust, in `libneat_ai`, looks for better activation functions
  in what discovery recorded, and for neurons whose error is beyond reason. The
  TypeScript that did is deleted. The same recordings give the same suggestions.
  Update the library together with the package: `./scripts/runlib.sh`.

  Five things differ:

  - `SOFTMAX` is no longer suggested, because for one neuron it is `LOGISTIC`.
  - ReLU is suggested as `RELU`, the name that core writes. It loads as before.
    A ReLU that the failure cache holds from earlier can be tried once more.
  - One pass gives both the suggestions and the neurons to remove, so each
    neuron's records are read once. Its lines in the log come when the pass has
    finished, one for each neuron, and the separate time for harmful neurons is
    gone from the performance summary.
  - Functions are scored within core's limits. Only `Swish` had other ones: its
    expected gain changes in the fourth digit.
  - The impact of a neuron in a creature with synapses that go back is exact. It
    used to depend on where the search began.

- **Issue #4471:** Rust, in `libneat_ai`, chooses the neurons that discovery
  looks at, and writes down how. The TypeScript that did is deleted. The same
  random numbers choose the same neurons. Update the library together with the
  package: `./scripts/runlib.sh`.

  Four things differ:

  - `focus-selection.json` names each neuron by its UUID, as the documentation
    has always said. It held a number.
  - `totalWeightedSum` is no longer scaled to the largest output error. The
    scale was the same for every neuron, so it changed no choice, and it cost a
    read of all the records of every output.
  - When the neurons cannot be ranked, the run stops with the reason. It used to
    rank them itself, by other rules.
  - `selectionMethod` is never `"round-robin-drought"` or
    `"random-fallback-nan"`. Nothing outside the tests could ask for the first,
    and an error that is no number counts as none.

- **Issue #4471:** Rust, in `libneat_ai`, records what a creature does with the
  training data, for discovery to go by. The TypeScript that did is deleted. The
  same files give the same recording, and older recordings still load. Update
  the library together with the package: `./scripts/runlib.sh`.

  Five things differ:

  - `discoveryBufferSize` and `discoveryDrainEveryNBatches` have no effect. They
    are still accepted.
  - `discoveryRustFlushBytes` is measured by the memory that the samples take.
    It used to be an estimate of their JSON, of which there is none any more.
  - A recording that fails says so in the log, also when discovery is not to
    log, and its folder is deleted. The folder used to stay.
  - A data file that ends halfway through a record is an error that names the
    file. The part of a record used to be left out with a warning.
  - The "Promise wait" line and `promiseWaitTime` are gone from the performance
    summary.

- **Issue #4471:** Rust, in `libneat_ai`, analyses the neurons that discovery
  looks at: it asks NEAT-AI-Discovery and turns the answer into suggestions. The
  TypeScript that did is deleted. The same recording gives the same suggestions.
  Update the library together with the package: `./scripts/runlib.sh`.

  Six things differ:

  - When the analysis fails, it is not tried again one kind at a time. The
    search for better activation functions and for neurons to remove still runs.
  - Without a usable GPU, or without the library, the log says so in one line
    per pass, where it had a line each for synapses and for neurons.
  - The log names a neuron by its UUID, not by the number it has in memory.
  - The log gives a suggestion's expected gain, and gives all the reasons for
    which NEAT-AI-Discovery left a neuron out in words.
  - The performance summary has lost the times for neurons, synapses and harmful
    synapses, which were always zero.
  - When a discovery fails, the log names the phase it was in, no longer the
    analyses that ran side by side.

- **Issue #4472:** Rust, in `libneat_ai`, makes a whole discovery search with
  one call: it records, chooses the neurons, analyses them pass by pass until
  the time is up, and deletes its folder. It also watches the memory, the
  deadlines and the steps that do not end. The TypeScript that did is deleted.
  The same answers from NEAT-AI-Discovery give the same suggestions and the same
  outcome. Update the library together with the package: `./scripts/runlib.sh`.

  Eight things differ:

  - The lines of the log have no colours, and come up to a quarter of a second
    late. They name a neuron by its UUID.
  - The folder is gone before the search answers. `NEAT_DISCOVERY_AWAIT_CLEANUP`
    is no longer read. A folder whose last step does not end waits for that step
    in the background, as before.
  - The clean-up no longer logs that it was awaited, was scheduled or still
    runs. When a step holds it up, one line says so.
  - The GPU is looked for once for each search, not before each group of
    neurons.
  - The analysis time is no longer rounded down to whole seconds.
  - The heap that the search goes by can be a quarter of a second old.
  - A step that was given up is not mentioned again when it fails later.
  - The text of an error no longer begins with the name of the call.

- **BREAKING — Issue #4592:** the options `discoveryReplayMaxPairwise` and
  `discoveryReplayMaxTriples` are gone. They had no effect, because replay does
  not try changes in pairs or triples. `createNeatConfig()` refuses them with a
  `ConfigurationError` (`REMOVED_OPTION`). To upgrade, drop them from your
  options.

- **BREAKING — Issue #4473:** Rust, in `libneat_ai`, runs the whole of
  `Creature.discoveryReplayDir()`, which tries again what helped other creatures
  before. The TypeScript that did is deleted. The same cache and errors give the
  same answer, files and log lines. Update the library together with the
  package: `./scripts/runlib.sh`.

  What differs:

  - Creatures are scored in threads of the library, not in Deno workers. So a
    cost written in JavaScript cannot be used, and `WorkerInitFailedError` no
    longer comes from `discoveryReplayDir()`.
  - `DiscoveryReplayRunner` takes no dependencies any more.

- **BREAKING — Issue #4472:** Rust, in `libneat_ai`, runs the whole of
  `Creature.discoveryDir()`: the search, the creatures to try, their scoring by
  NEAT-AI-scorer, the choice of the best, the caches, the summary and the
  archive. The TypeScript that did is deleted. The same findings and errors give
  the same creatures, choices, files and log lines. Update the library together
  with the package: `./scripts/runlib.sh`.

  What differs:

  - Candidates are scored in threads of the library, not in Deno workers. So a
    cost written in JavaScript cannot be used, and `WorkerInitFailedError` no
    longer comes from `discoveryDir()`.
  - Which candidates are tried follows the `seed` option.
  - `rustScorer` and `NEAT_AI_RUST_SCORER_*` have no effect on `discoveryDir()`:
    it scores in its own process, on the CPU. The library is now built for the
    CPU of the machine that builds it (`.cargo/config.toml`), so don't copy a
    built one to another machine.
  - Training data that is missing or damaged is a `DiscoveryError`, not a
    `DatasetError`.
  - The heap limits watch the isolate that calls `discoveryDir()`, not a
    worker's.
  - `discoveryDir()` no longer leaves a `worker-result-checkpoint.json` in the
    folder of the run.
  - `DiscoveryRunner` takes no `workerFactory`, `candidateBuilder` or
    `rustDiscoveryEnabled`.
- **BREAKING — Issue #4471:** `Creature.record()` is gone. It shared the error
  of one sample out over a creature's neurons, for discovery to write down. Rust
  has done both since discovery's recording moved to `libneat_ai`, and nothing
  else called it.

- **Issue #4469:** Rust, in `libneat_ai`, chooses which discovery candidates to
  try, and the TypeScript that did is deleted. The same random numbers choose
  the same candidates and log the same lines, with one difference: a description
  that gives no usable impact, such as `impact: e`, counts as an unknown one.
  Discovery never writes such a description. Update the library together with
  the package: `./scripts/runlib.sh`.
- **BREAKING — Issue #4468:** the discovery success cache and its subnetwork
  index run in Rust, in `libneat_ai`, beside the failure cache. Entries written
  before still work, and new ones are the same bytes under the same names.
  Update the library together with the package: `./scripts/runlib.sh`.

  Four things differ:

  - A success cache file that is damaged, or was written by another version, now
    stops the run with a `CACHE_UNUSABLE` error that names it. Before, it was
    left out of the list, and overwritten by the next success with its key. See
    [troubleshooting](docs/troubleshooting/DISCOVERY.md#-a-cache-file-cannot-be-used).
  - An index that is full forgets its oldest entries. Before, it never did, so
    it grew past `subnetworkIndexSize` for as long as the run lasted.
  - Entries are listed in the order of their names, not in the order that the
    file system returns them.
  - An entry that cannot be indexed is an error, not a warning.

- **Issue #4488:** the setup around training runs in NEAT-AI-core: the training
  options, neuron depths, layer buckets, serial chains, synthetic synapses and
  the gradient depth probe. The answers are the same, with one difference: a
  training option of the wrong type, such as a text learning rate, is now
  refused with a `ConfigurationError`.
- **Issue #4487:** the built-in costs run in NEAT-AI-core. Each record's error,
  the dataset figure, the task descriptors, the default output squash, early
  stop, the champion rule and the list of costs that take output weights now
  come from core, and the TypeScript copies are gone. Two behaviours differ: a
  record with a different number of targets and outputs is refused by every
  built-in cost, and `CROSS_ENTROPY` names the first output outside [0, 1].
  Custom costs are unchanged.
- **BREAKING — Issue #4467:** the discovery failure cache runs in Rust, and
  every machine that runs discovery needs this repository's own library,
  `libneat_ai`. Install it with `./scripts/runlib.sh`, or set
  `NEAT_AI_LIB_PATH`. There is no fallback: without it a discovery run stops and
  says so. Caches written before still work, because the files, their names and
  the order of eviction are the same.

  A cache file that is damaged, or that cannot be read or written, now stops the
  run with a `CACHE_UNUSABLE` error that names it. Before, a damaged file
  counted as a known failure, and a read error as a miss. See
  [troubleshooting](docs/troubleshooting/DISCOVERY.md#-installing-libneat_ai).

- **NEAT-AI-core#1105:** the version bump and the fmt and lint fixes are
  committed and pushed to a pull request by NEAT-AI-core's shared `bot-push`
  action, in place of a copy of the same steps in each workflow. A refused push
  or a GitHub that cannot be reached still fails the job, and the token is still
  given to git for that one command only.
- **NEAT-AI-core#1116:** the secret scan is NEAT-AI-core's shared one, so the
  whole family runs one gitleaks version and Dependabot moves it. A pull request
  whose commits the scan cannot see now fails. A manual run scans what the
  branch adds to `Develop`. `scripts/gitleaks-scan.sh` is gone.
- **NEAT-AI-core#1106:** the Semgrep pull request scan is NEAT-AI-core's shared
  action, so the family keeps one Semgrep version. It scans the whole repository
  with the same three rule packs.

- **Issue #4453:** every mutation operator, and the repair after them, runs in
  NEAT-AI-core. `Mutator` gives a creature's whole turn to
  `mutate_creature_turn` in one call, with the random numbers from here, so a
  seeded run stays repeatable but does not repeat what an earlier version made.
  A turn on a creature of about 2,100 neurons takes 61 to 96 ms, where it took
  71 to 148 ms. Two things differ in an ordinary run: an `IF` that cannot hear a
  condition, a positive and a negative becomes an `IDENTITY`, where it was given
  a random squash or had a connection moved from one role to another; and a
  neuron is not given a squash that its connections cannot carry. Core's
  `mutate` module lists every difference. Cancelling a generation takes effect
  between two creatures' turns, no longer within one.

- **Issue #4417:** discovery's error recording runs in NEAT-AI-core
  (`ErrorRecorder`, core #1083). `Creature.record()` and discovery's sample loop
  call it through `src/wasm/WasmErrorRecorder.ts`, and the TypeScript recorder,
  its elasticity helpers and every activation class's `safeZoneAdjustment` are
  deleted. On a 13,284-neuron creature a record takes about 12 ms, down from
  about 106 ms, and a creature of the same size with many `IF` neurons now
  finishes. The saturation score is computed in f32, as training already does,
  so an attributed error can differ in its last digits. `Creature.record()` now
  throws a `TopologyError` when the creature has not activated the sample with
  `activateAndTrace`; it used to return meaningless values. The core pin moves
  to `b437486`, which also carries core #1082's faster scoring.

- **Our own `@stsoftware/*` modules no longer wait 24 hours
  (NEAT-AI-Backpropagation#261).** The weekly update, `bump-deps.sh` and
  `quality.sh` passed `--minimum-dependency-age`, which replaces `deno.json`'s
  `minimumDependencyAge` and its `@stsoftware/*` exemption. They now leave the
  24h window to `deno.json` and pass the flag only when
  `VIBE_BUMP_QUARANTINE_HOURS` asks for a different one.

- **Dependabot moves the Markdown lint pin to each core release
  (NEAT-AI-core#1081).** The new `.github/dependabot.yml` runs the
  `github-actions` updater weekly, allowed only NEAT-AI-core, with no cooldown
  for `stSoftwareAU` modules (NEAT-AI-Backpropagation#261). The pin's trailing
  comment now names the core release the SHA is (`v0.47.15`), so Dependabot
  rewrites the SHA and the comment together instead of someone editing them by
  hand.

- **Issue #4316:** NEAT-AI-core is pinned at `5f2bb50`, which carries core
  #1065: compaction and exact-zero finalisation no longer spend most of their
  time copying a fine-tuned creature's memetic record. On the fleet-sized
  `IF`-heavy bench creature with a memetic record, `compactVariants` drops from
  10.9 s to 5.5 s, `fix` from 3.7 s to 2.1 s and `finaliseExactZero` from 3.1 s
  to 1.6 s. The vendored compaction fixtures are refreshed from the same core
  revision; core's new opt-in `omitNoOpCreature` cases are recorded but not
  replayed through the adapter, because no NEAT-AI caller sends that field.

- **Issue #4339:** output-weight numeric validation delegates to NEAT-AI-core
  through WASM. Weights must remain finite and positive at Float32 precision;
  numeric refusals now use `OUT_OF_RANGE`, including NaN and infinities.

- **Issue #4338:** the frozen-structure check and the frozen refit now run in
  NEAT-AI-core (`check_frozen_structure`, `refit_frozen`). `FrozenStructure.ts`
  and `FrozenRefit.ts` are thin calls into core, so the rule (type, bias, squash
  and inward synapses of a frozen neuron; every frozen synapse) is defined once
  in Rust. Pins NEAT-AI-core to `233eaf9`.

- **Issue #4340:** the magnitude outlier repair maths (`shrinkOutlier`,
  `pickOutlier` in `src/mutate/MagnitudeOutlierRepair.ts`) now runs in
  NEAT-AI-core (`magnitude_outlier_repair`, NEAT-AI-core #1062), so the family
  shares one copy. NEAT-AI keeps only `OUTLIER_REPAIR_SHARE` and which values
  are candidates. A bad request (a value inside the limit, an empty candidate
  set, a draw outside [0, 1)) now throws instead of returning a guess.

- **NEAT-AI-core#1079:** `.github/workflows/markdown-lint.yml` now runs the
  family's one Markdown lint, NEAT-AI-core's `.github/actions/markdown-lint`,
  pinned to a core commit SHA. The action does the read-only checkout, the exact
  Node 26.15.1 pin with its runtime assert (Issue #4364) and the exact
  markdownlint-cli2 install (now 0.23.3); the globs and rules still come from
  `.markdownlint-cli2.jsonc`. The tests now require the job to call that pinned
  action, and the Issue #3951 exact-pin check covers every workflow's global npm
  installs.

- **NEAT-AI-core#1059:** the Deno pin has one home, NEAT-AI-core. This repo now
  carries byte-for-byte copies of core's `.deno-version` and
  `scripts/check-deno-pin.sh`. `test/ci/DenoPinCheck.ts` runs the checker in CI,
  so the local `test/ci/DenoVersionPin.ts` is removed; the checker enforces the
  same rules. `.github/workflows/deno-pin-sync.yml` calls core's reusable
  `deno-pin-sync.yml`, which refreshes both copies on every PR, passing only the
  three push secrets by name. Never edit either copy here; change core instead.
  `test/ci/WorkflowJobTimeoutMinutes.ts` now skips a job that calls a reusable
  workflow, since GitHub rejects `timeout-minutes` there.

- **Issue #4309:** `evolveDir` (and so `evolveDataSet`) refuses to start when
  `trainPerGen > 0` and the cost is one the Rust trainer does not take (anything
  but `MSE`, `MAE` and `RMSE`), throwing `RustTrainDirError` (`COST`) that names
  the cost and the supported ones, instead of evolving while every training task
  failed. `CROSS_ENTROPY`, `MAPE`, `MSLE` and `HINGE` runs must set
  `trainPerGen: 0`, since their default is above 0. `evolveRL` is unaffected (it
  never dispatches training).
- **Issue #4295:** the 33 scalar activation classes in
  `src/methods/activations/types/` no longer implement `squash`, `derivative`,
  `unSquash` or `calculateError`. That maths is neat-core's (WASM); TypeScript
  calls it by name through `src/wasm/ActivationMethods.ts` (`squash(name, x)`,
  `derivative(name, x)`, `unSquash(name, activation, hint?)`,
  `calculateError(name, cur, target, value)`, `limitRange(name, value)`). A
  class keeps only its name, `mutationProbability`, `range`,
  `safeZoneAdjustment` and the optional `complexityPenalty` / `wasmAliasName` /
  `simplifyBias`. `ActivationInterface` is now an alias of
  `AbstractActivationInterface`, and `hasScalarSquash` means "not an aggregate".
  The one exception is `StdInverse`, whose squash and unSquash stay TypeScript
  f64 inside `src/wasm/ActivationMethods.ts`, because WASM is f32 and values
  near +/-1e12 lose thousands of units to f32 rounding. The bridge `squash`
  holds a finite input inside the f32 range before the WASM call, so a huge
  finite input no longer turns Cosine or BENT_IDENTITY into NaN, and a finite
  input that overflows inside the f32 kernel is held at core's range bound
  instead of returning Infinity. Discovery's `record()` still clamps its target
  with the class `range.limit`, not `limitRange`: the two differ (STEP and
  BIPOLAR snap to their levels; Cube, TAN and SQUARE are bounded), and the
  clamped target sets the recorded error. `IF`, `MINIMUM` and `MAXIMUM` are
  unchanged. The bridge `derivative` throws `ActivationError`
  (`NON_FINITE_INPUT`) for a non-finite input, for every squash; of the removed
  methods only 15 threw (COMPLEMENT, HARD_TANH, LOGISTIC, LeakyReLU, LogSigmoid,
  Mish, ReLU, ReLU6, SINE, SOFTMAX, SOFTSIGN, STEP, Softplus, TAN and TANH), and
  the rest returned NaN, 0 or a finite slope. The bridge `squash` now returns
  `squash(name, 0)` for a non-finite input (NaN, +/-Infinity), for every squash
  but StdInverse, which returns 0 for +/-Infinity (its 1/x limit; its
  `squash(0)` is the 1/0 pole near -1e15) and still throws `ActivationError`
  (`NON_FINITE_RESULT`) for NaN, as before. Before this, the bridge passed the
  input to WASM: a NaN mostly came back NaN, +/-Infinity came back saturated,
  and Cosine, SINE and TAN gave their value at the f32 maximum. The removed
  classes had no common rule. Only ISRU, LOGISTIC, LeakyReLU, Mish, ReLU, ReLU6,
  SOFTMAX, SOFTSIGN, SQRT, SQUARE, STEP, Swish, TAN and TANH returned
  `squash(0)` for all three inputs. The rest differ: Cosine and SINE returned
  NaN for all three; ArcTan, BIPOLAR_SIGMOID and HARD_TANH returned NaN for NaN
  and saturated at +/-Infinity; ABSOLUTE, BENT_IDENTITY, COMPLEMENT, Cube, GELU
  and IDENTITY threw `ActivationError` for NaN and saturated at +/-Infinity;
  StdInverse threw for NaN (unchanged) and returned 0 at +/-Infinity; BIPOLAR
  and ELU saturated at +/-Infinity; Exponential, GAUSSIAN, LogSigmoid, SELU and
  Softplus returned a range bound. Three other values differ from the removed
  classes: `calculateError("SOFTMAX", 0.2, 1, 0)` is about 5.0 (it was 0.8; the
  production path always used the WASM value), `unSquash("TAN", x)` returns 0
  for a non-finite `x` instead of throwing, and the Mish, Swish and GELU
  deep-negative-tail `calculateError` returns 0 or the +/-100 clamp until
  neat-core fixes #4296.
- **Issue #4306:** the `Weight/bias magnitude overflow` warning in `Score.ts` is
  logged once per run, and it now says what it does. It caps only the cached
  max/total statistics; the weights and biases are unchanged and the magnitude
  penalty still charges each one. The old text said `Clamping to`, which implied
  the weights were being clamped, and a lineage that overflowed on every scored
  creature logged it on each score.

- **Issue #4240:** `trainDir` trains a creature with frozen neurons or synapses
  in Rust instead of refusing it with `FROZEN`. NEAT-AI-Backpropagation 0.1.63
  (#241) leaves each frozen bias and weight bit-identical and keeps the marks,
  while the rest of the creature trains, so callers no longer need
  `unfreezeAll()` before fine-tuning. Only a loaded library older than 0.1.63,
  which would move frozen values, still gets `FROZEN`, with a message naming the
  version to update to. CI now builds the trainer at 0.1.63.

- **Issue #4281:** the `main loop stalled` line now names the active operation
  (`activeOperation=`, as the breach line does) and the operation that ran
  longest since the previous heartbeat (`longestOperationMs=`,
  `longestOperation=`). Generation construction also no longer runs a second
  `fix()` on a seed clone its mutation batch already repaired, which halves the
  repair cost of each mutated clone on large creatures. A stall while the main
  thread waits for breeding now reads `activeOperation=…await-breeding…` (or
  `await-breeding-reply` per worker queue) instead of `untracked`.

### Fixed

- **Issue #4683:** the documents said that the `mcmc` option keeps or undoes a
  mutation by its effect on the score. It goes by the size of the weights and
  biases, and always did. The documents and the comments in the code now say so,
  with measurements: at the default temperatures it undoes next to nothing. What
  the option does has not changed.

- **Issue #4682:** `neat_ai::evolve::Setup::new` reads the options `mutation`,
  `CRISPRs` and `creatures`, as `neat_ai evolve` did. Before, a Rust program
  that gave one of them got a run without it, and no word about it. A run with
  one that is not right doesn't start.

- **A run no longer ends because fine tuning listed a hidden neuron before a
  constant.** When the other creature had a hidden neuron where the fittest had
  a constant, the candidate could list it ahead of the constants that were left.
  The run then ended with a `ValidationError` (`NEURON_ORDER`) if that candidate
  became the fittest creature.
- **Issue #4674:** `scripts/runlib.sh` no longer loses a long release build when
  a crate's source under `$CARGO_HOME` is deleted while it compiles. Cargo
  reports `could not parse/generate dep info`, and the script now builds once
  more in the same target directory, keeping the finished crates.
- **Issue #4508:** a creature with loops no longer takes what it remembers of
  one episode into the next. What it got depended on the episodes that it had
  played before.
- **One fine-tuned candidate that can't be repaired no longer ends the run**
  (Issue #4646). It used to end the whole `evolveDir` with a `TopologyError`
  (`INVALID_STATE`). Now only that candidate is dropped and the others are kept.
  One warning per dropped candidate names the source creature and the cause. An
  info summary counts the drops with `unrepairableDropped=<n>`.
- **A lane that is shut out takes no more of a generation's children.** A
  training that never answers has its lane quarantined, and the lane refuses
  what comes later. Breeding went on asking it, and as each refusal came at
  once, the lane used up most of the pairs. The other lanes now breed them, or
  the main thread when no lane is left.
- **`evolveDir` keeps what it evolved when it loses its last lane.** It used to
  throw, and neither the population nor the best creature was saved. It now ends
  the run with `terminationReason` `"no-lanes"`. When the lanes that only score
  and breed are gone, those that train do that work as well.
- **A creature made to loop keeps its loops when it mutates**, also in a run
  that does not set `feedbackLoop`. The library was not told that the creature
  is no forward-only one, and removed them.

- **Issue #4506:** scoring a creature with loops and a cost of your own, or with
  output ranges, gives the same error each time. The files were read in another
  order each time, and the first record started with what the creature
  remembered from before.

- **A discovery that adds no synapse no longer counts as failed.** The Rust
  library answered "no creature" with a line that said `null`, and TypeScript
  read that line as a creature. `evolveDir` logged "Discovery failed" and lost
  the synapse removals and new squashes that the discovery had found. It has
  done so since the creatures of an answer come on lines of their own (Issue
  #4614).
- **Issue #4592:** a run of discovery with `discoverySkipRecordPhase` chooses
  the neurons to look at again. It goes by the recording that an earlier run
  left there with `discoveryDisableCleanup`, but had no errors to go by, so it
  looked at no neuron at all. Now the errors are kept beside the recording, in
  `recorded_errors.json`.

- **Issue #4591:** `discoveryFailureCacheBypassOnDrought`, which is on by
  default, does what it says. When every change that discovery finds for a
  creature is in the failure cache, the best of them are tried once more, one
  for each thread. Before, the option had no effect, and such a run tried
  nothing.

- **Issue #4588:** the neurons that discovery looks at are chosen by their
  recorded error again. The rule that keeps one neuron from having nearly every
  draw had made all the chances about the same since #3074. Now no neuron has
  more than a quarter of the total weight, and below that more error means a
  better chance. A pass also no longer draws from the neurons that were looked
  at already: a search with time left goes on until it has made its 11 passes or
  every neuron has had its turn. The recorded choices in
  `test/fixtures/discovery/focus-selection/cases.json` were worked out again for
  this. Expect other neurons in `focus-selection.json`, and a higher
  `weightConcentrationRatio`: 0.25 where it was close to one divided by the
  number of neurons.

- **Issue #4590:** discovery records a neuron that no error gets to for a sample
  with what it gave for that sample. Before, it had what it gave for the last
  sample of the chunk, so it could look as if it always gave the same.

- **Issue #4589:** discovery gives every sample of a recording a number of its
  own when the training data is in more than one file. Before, each chunk of the
  recording counted from 0, so the analysis took different samples for the same
  one and mixed up what the neurons did with them. A recording of one file is as
  it was.
- **Issue #4617:** combining the discovery candidates that did better is as fast
  as it was before the move to Rust. Combinations that begin with the same
  changes share them, instead of each making them again from the creature. Ten
  successes on a creature of 2,000 hidden neurons take 8 seconds, not 29. A
  change that cannot be made, or needs a repair, is now said once in the log and
  not once for each combination that begins with it.
- **Issue #4607:** ordinary breeding now follows
  `interSpeciesCrossoverThreshold` (default `0.1`), with workers and without. It
  was left out, so parents that share almost no neurons were grafted. With the
  default `syntheticAlignmentThreshold` few parents are that far apart, because
  the father is matched to the mother first. `0` switches it off, as before.
- **Issue #4614:** discovery works again on a large creature with many
  candidates. Since 9.1.148 all the candidates came back from the Rust library
  in one text, and 128 of a creature with 11,370 hidden neurons are longer than
  V8 allows ("buffer exceeds maximum length"). Each creature now crosses in a
  text of its own, also when the successful ones are combined. This needs the
  library of the same version.

- **Issue #4549:** `createNeatConfig()` works before the WebAssembly is loaded,
  and without it. Since 9.1.122 it stopped with "requires the NEAT-AI-core WASM
  bundle".

- **Issue #4523:** training a forward-only creature with synthetic synapses no
  longer fails when its neurons are not listed in order of depth. Pairs that
  would run backward are left out.
- **Issue #4518:** one failed discovery candidate no longer blocks every other
  change of the same kind to a large creature. A cache key longer than 200
  characters was cut, which left the same start for all of them. It now ends
  with a hash of the whole key. Shorter keys are the same. Entries under the cut
  names are not found again, and eviction removes them.

- **Issue #4524:** a finished training is no longer thrown away when its
  creature left the population while the worker was still training. The task
  keeps its own copy from the moment it is sent.

- **Issues #4464 and #4466:** `SUB_BACK_CONN` removes only connections from a
  later neuron to an earlier one, and `ADD_BACK_CONN` adds only those. Both used
  to work on forward connections, so no mutation was aimed at a backward one.
  Evolution of recurrent creatures (`Mutation.ALL`) changes. The default
  `Mutation.FFW` includes neither, so default runs are unchanged. When a source
  feeds an earlier `IF` neuron in more than one role, one role is removed at a
  time, as `SUB_CONN` does.

- **Issue #4412:** `importCheckpoint` and `normaliseCreatureExport` no longer
  overflow the stack on a deeply nested `memetic.ancestry`. The walk now stops
  at the same three levels the load path keeps, so an imported checkpoint
  retains what it did before.

- **Issue #4316:** fine-tune's compaction no longer holds the main thread (one
  synchronous core call of about 26 s on fleet creatures). The core call now
  runs in a pool worker while the main thread waits, reported as
  `fine-tune-yield`, with the same candidates as before. The wait ends on
  abandonment or at the run's end time. With no eligible worker it compacts
  inline as before; a failed worker compaction is logged and that fine-tune goes
  on without compaction candidates.

- **Issue #4394:** a native `trainDir` run stopped at its deadline no longer
  runs the synchronous, uninterruptible finalisation stages (synthetic-synapse
  compaction, the exact-zero pass, `compactUnused`, `compactVariants`), which on
  large creatures can outlast the watchdog grace. With no completed epoch and
  unchanged weights the input creature is returned as it arrived; otherwise the
  trained weights are returned without a compacted copy. A run that finishes
  before its deadline is finalised in full, as before.

- **Issue #4316:** a settling training result no longer freezes the main thread
  while it is fine-tuned. The two fine-tunes now yield before each sub-step and
  share one compaction, as do the pairings of each generation's fine-tune. Like
  the generation's fine-tune, they start no further sub-step once the run's end
  time has passed; the training result is still recorded. Watchdog operations
  gain `training-fine-tune-…` and `fine-tune-yield`, so time spent by other work
  during a yield is no longer billed to a fine-tune sub-step. When a training
  result's fine-tune ends, the run's last reported operation is published again.

- **Issue #4373:** two pull requests merged at the same package version no
  longer publish green while the second ships nothing. JSR keeps only the first
  upload of a version, so `publish.yml` now checks JSR first: a version already
  there is skipped only when the package contents (`deno.json` and its
  `publish.include` paths) are unchanged since the `v<version>` tag; changed
  contents, or a missing tag, fail the run and ask for a version bump. The
  GitHub release and its `v<version>` tag are now created by a `release` job in
  `publish.yml`, after a publish and at the exact commit sent to JSR, and the
  tag is verified. `github-release.yml` is removed.
- **Issue #4375:** the `update-version` check now fails when pushing the
  auto-incremented version to the PR branch fails (a push race, a revoked
  `ACTIONS_PUSH` token, a network error). It used to print a message and pass,
  so a PR could merge at the base branch's version.
- **Issue #4280:** discovery no longer holds its answer when awaited cleanup
  (`NEAT_DISCOVERY_AWAIT_CLEANUP=1`) waits on a focus-neuron record read that
  never settles. `DataRecorder.runCleanup` bounds that wait at the later of the
  analysis deadline and the cleanup start, plus `CLEANUP_DEADLINE_GRACE_MS`
  (2,000 ms): `recordDirectory` then returns its result with a
  `cleanup still running` warning, and the cleanup continues in the background,
  always logging a failure and logging its completion only when discovery
  logging is on. If cleanup is still draining reads at the bound, the
  result-checkpoint barrier is released, so the worker does not wait 60 s for a
  drain abandoned past the deadline; a removal already under way still holds it.
  The error path in `recordFiles` now goes through the same bounded
  `runCleanup`. If the abandoned reads settle later, the background removal can
  delete a `worker-result-checkpoint.json` written after the barrier was
  released; the result was already returned on the wire, so this costs only the
  lost-message safety net. Focus selection in `runAnalysisLoop` is now raced
  against the analysis deadline plus the per-chunk grace (`ctx.perChunkGraceMs`,
  default `DEFAULT_PER_CHUNK_GRACE_MS` of 1,000 ms), so a native focus ranking
  that never settles no longer keeps the analysis loop from returning. The loop
  logs a `focus selection still running` WARN, abandons the selection, and the
  result's `analysisOutcome` is `analysis-timeout` when it happens on the first
  pass. The native-path squash analysis of each chunk is raced the same way: on
  timeout it logs a `squash analysis still running` WARN, keeps the native
  candidates already mapped for that chunk, and the result reports
  `analysisOutcome` `stalled`. That squash analysis now receives the analysis
  deadline, so it can also stop itself at the deadline inside the grace; it then
  answers without the cut neurons' squash candidates, and on the first pass the
  result reports `analysisOutcome` `analysis-timeout` rather than `completed`.
  Before this change it ran past the deadline to its end. The native combined
  analysis of each chunk is raced against the analysis deadline plus grace too:
  a promise that never settles logs a `native combined analysis still running`
  WARN, stops the loop before any mapping, and reports `stalled`; the abandoned
  call stays tracked for the bounded cleanup. Without awaited cleanup (the
  default), the `recordFiles` error path now rethrows the original error while
  cleanup runs in the background, as the success path already returns, instead
  of waiting for it first. Regression tests are in
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts`.

- **Issue #4296:** `calculateError` for Mish, Swish and GELU deep in the
  negative tail no longer returns 0 or the ±100 clamp. The `neatCore` pin moves
  to NEAT-AI-core `8650112`, which returns the exact pre-activation step to the
  target past each activation's minimum (NEAT-AI-core #1057). The same pin
  carries NEAT-AI-core #1058, which indexes inward synapses once per IF repair
  pass (Issues #4281, #4283). The Mish, Swish and GELU cases removed in #4295
  are back in `test/methods/activations/VanishingGradientError.ts`, checked
  against mpmath values.

- **Issue #4280:** discovery's error-share estimator
  (`CreatureErrorImpactEstimator`) now runs one reverse pass linear in synapses
  instead of walking every path, which grew as fan-in^depth and could hold a
  discovery worker's thread past its deadline on a deep creature when a squash
  candidate was found; recurrent synapses credit their source once and are not
  propagated further.
- **Issue #4310:** when every crossover child in a batch is a copy of a parent
  (a population converged on one small network), `breedBatch` now fills those
  slots with copies of the mother for the mutation step to change, instead of
  breeding nothing. An XOR run stuck on the one-synapse network (error 0.25) can
  now add a hidden neuron.
- **Issue #4316:** fine-tune yields and re-checks admission before each sub-step
  (compaction, each tune, `fix()`, exact-zero finalisation, memetic prune and
  the UUID hash), not only between whole candidates, so the main thread is held
  for at most one sub-step between yields and the run's end time is honoured
  within one sub-step. The stall line now names the sub-step
  (`operation=fine-tune-compact`, `fine-tune-tune`, `fine-tune-fix`,
  `fine-tune-exact-zero`, `fine-tune-prune`, `fine-tune-uuid`, or
  `fine-tune-restore` for the memetic restore) instead of only
  `fineTuneImprovement`. A single sub-step remains synchronous.
- **Issue #4281:** A discovery replay worker that fails to start (for example a
  handshake timeout while the parent's event loop was blocked) is now retried on
  a fresh worker thread, and the slot is dropped if that fails too, instead of
  falling back to direct execution, which ran replay scoring on the evolution
  main thread and froze it for minutes (a 200 s stall during breeding on
  9.1.27). When no replay worker starts in a pool of two or more, replay fails
  with `WorkerInitFailedError`; a single-worker pool still runs direct, as
  before. `bench/ReplayWorkerPoolLargeCreature.ts` measures the longest
  main-thread block while scoring a 13,192-neuron creature over 2,000 records:
  339–438 ms direct, 35–53 ms on the retried worker thread.
- **Issue #4322:** Discovery (`discoverDir`), the Intelligent Design squash scan
  (`scanForSquashImprovements`) and the `evolveRL` episode pool no longer fall
  back to direct execution when a worker fails to start. The slot is retried
  once on a fresh worker thread and dropped if that fails too, through the same
  shared rule as the replay pool, and `WorkerInitFailedError` is thrown when no
  worker starts. A single-worker discovery pool still runs direct, and an
  episode pool built with `direct: true` still runs in-process.
- **Issue #4306:** ModWeight and ModBias now walk a weight or bias beyond
  `maxAbsoluteWeight`/`maxAbsoluteBias` back one decade per repair step (half of
  their calls while such a value exists), so a lone ~9e15 outlier that the mean
  magnitude penalty barely charges can be repaired; selection keeps each step
  only when the score holds.

- **Issue #4306:** the outlier repair in ModWeight and ModBias now picks which
  out-of-range weight or bias to repair with probability proportional to
  `log10(|value| / limit)`, the decades it still sits above
  `maxAbsoluteWeight`/`maxAbsoluteBias`, instead of uniformly. Each one-decade
  step saves the same magnitude penalty, so effort goes where steps remain. The
  published ARGENTINA champion has 2,513 weights above 100 (1,726 of them less
  than one decade above) and only two ~9e15 weights; a repair step reached
  either 9e15 weight 0.08% of the time under the uniform pick and reaches one
  1.3% of the time now. The number of random draws is unchanged.

- **Issue #4241:** CI now builds `libneat_ai_backpropagation` from
  NEAT-AI-Backpropagation `3a778df`, whose learning-rate schedules match the
  deleted TypeScript trainer again: `adaptive` decays by `sqrt(decay)` per
  iteration and boosts (1.1 or 1.3) or shrinks the rate from the error ratio,
  and `warm_restart` follows a cosine curve from the initial rate down to
  `initial × decay^10` over a 10-iteration period before restarting. The
  `learningRateStrategy` doc comment now says so.
- **Issue #4261:** seeded runs now draw neuron UUIDs from the seed, so
  `evolveDir` with a fixed seed, `threads: 1` and `trainPerGen: 0` gives the
  same champion. The docs now name what the seed does not control: background
  training (`trainPerGen` > 0) and wall-clock budgets (`timeoutMinutes`). A
  seeded UUID is never one the target creature already carries, so restarting a
  seed against a creature kept from an earlier run cannot hand a new neuron an
  existing neuron's identity.

### Removed

- **Issue #4653 (breaking):** the inner steps of the creature factory are no
  longer exported: `scanTrainingData`, `pickHiddenCapacity`,
  `pickOutputSquashForProblem`, `rescaleWeightsForInit`, `targetInitStddev`,
  `DEAD_FEATURE_VARIANCE_THRESHOLD`, `HIGH_DIMENSIONAL_INPUT_THRESHOLD` and the
  type `DatasetScan`. Use `creatureForProblem` or `creatureForDataset`.

- **Issue #3863 (breaking):** the option `outputRanges` of an evolution run. Its
  penalty had only ever been in the TypeScript scorer, which a run no longer
  needs without it. A run that sets the option stops with a `ConfigurationError`
  that says so. The `outputRanges` argument of `Creature.evaluateDir` and the
  types `OutputRange` and `RequiredOutputRange` are still there.

- **Issue #4500 (breaking):** `BreedExhaustionError` and
  `BreedExhaustionReason`, which only breeding threw and caught, and
  `selectRankedTrainingCandidates` with its type `RankedTrainingCandidate`. The
  TypeScript that chose parents is deleted.

- **Issue #4497 (breaking):** `Species.computeStatistics()`,
  `Species.getArchitectureInfo()` and `Genus.validate()`. Only tests called
  them, and those are tests of the `neat-ai` crate now.
  `Genus.updateSpeciesStatistics()` takes the statistics.

- **Issue #4488 (breaking):** the TypeScript that chose neurons for sparse
  training, followed their paths to the outputs, shared an error between
  synapses and clamped it is deleted (`src/propagate/sparse/`,
  `ElasticDistribution.ts`, `ErrorHelper.ts`). Training has run in Rust since
  #4240, so only tests still called it. `Creature.activateAndTrace` loses its
  third argument, `sparseConfig`, and always traces every neuron, as discovery
  already asked it to: delete the argument from your call.

- **Issue #4494 (breaking):** the options of evolution are read and checked in
  Rust, in the `neat-ai` crate, and the TypeScript parsers, defaults and checks
  are deleted. `createNeatConfig` needs `libneat_ai` and says how to get it when
  it is missing. Every option with its default and limits is in
  `docs/EVOLVE_OPTIONS.md`.
  - Gone from the API: `DEFAULT_MCMC_CONFIG`,
    `DEFAULT_DIVERSITY_AWARE_MCMC_CONFIG`, `DEFAULT_SELECTION_PRESSURE_CONFIG`,
    `DEFAULT_PARALLEL_EVALUATION_CONFIG`, `DEFAULT_DISK_SPACE_CONFIG` and
    `DEFAULT_OUTPUT_RANGE_PENALTY_WEIGHT`. Leave a field out to get its default,
    or read it from the result: `createNeatConfig({}).mcmc`.
  - These answers change on purpose. An on/off option given something else
    becomes `true` or `false`, and `feedbackLoop` then sets
    `disableRandomSamples` too. A folder of `null` is no folder.
    `memory.maxAnalysisMemoryMb: undefined` takes the environment's value, as
    leaving it out does. An unknown `selection` is refused at once, as is a
    `costName`, folder, `focusList`, `outputRanges` or `rustScorer.env` of the
    wrong type. A bad `mcmcAdvantageMode` is a `ConfigurationError`, no longer a
    plain `Error`.

- **Issue #4477 (breaking):** `geneticCompatibility` now runs in `neat-core`
  (`genetic_compatibility`), and the TypeScript that compared two parents'
  hidden neurons is deleted. The distance cache in front of it is gone too,
  because comparing takes about 0.5% of the time it takes to breed a large
  creature. Gone from the API: `setDistanceCacheMaxSize`, the "Distance Cache"
  row of `getCacheStats()`, and `distanceCacheEntries` and `distanceCacheMax` in
  the memory snapshot. Delete the call to `setDistanceCacheMaxSize`; nothing
  replaces it. One answer changes on purpose: a `legacy-neuron-…` name, which
  core gives a neuron from a file older than UUIDs, no longer counts as a neuron
  the two parents share.

- **Issue #4478:** a father takes his mother's neuron names in `neat-core`
  (`father_renames`), and the TypeScript that matched the two parents' neurons
  is deleted. Nothing exported from `mod.ts` changes. One answer changes on
  purpose: a `legacy-neuron-…` name is neither treated as shared nor given to
  the father.

- **Issue #4479:** `neat-core` makes the child of two parents (`breed`), and the
  TypeScript crossover, grafting, transplant and input-weight blend are deleted.
  Gone from the API: `geneticCompatibilityMs`, `sortNeuronsMs` and
  `batchConnectionMs` in the breeding times of a `generation_complete` event,
  whose work is now in `alignmentCrossoverMs`. The breeding stages
  `crossover-compatibility`, `-alignment`, `-sort` and `-connections` are one,
  `crossover-core`. Two parents from files older than UUIDs no longer count as
  sharing a neuron because both have the same `legacy-neuron-…` name.

- **Issue #4480:** `neat-core` chooses the parents: power, fitness proportionate
  and tournament selection, fitness sharing, group-relative advantage, the soft
  compatibility gate and the most diverse father. The TypeScript arithmetic is
  deleted. The same scores and random draws give the same parents.

- **Issue #4421:** the TypeScript squash maths and per-neuron compiled functions
  that nothing called. The first traced activation no longer builds a
  `new Function()` for every neuron. Gone from the API: `Neuron.prepare()`,
  `activateNeuron()`, `activateAndTraceNeuron()` and `Creature.preparedNeurons`.
  `unSquash("StdInverse", …)` now runs in neat-core (f32), like every other
  squash.

- **Issue #4240:** training options the Rust trainer ignored without a word are
  removed, and setting one now throws a `ConfigurationError` (`REMOVED_OPTION`)
  before anything trains: `generations`, `trainingMutationRate`,
  `limitBiasScale`, `limitWeightScale`, `disableBiasAdjustment`,
  `disableWeightAdjustment`, `batchSize`, `initialLearningRate` (every
  learning-rate strategy starts from `learningRate`), `l1WeightDecay`,
  `l2WeightDecay`, `l1BiasDecay`, `l2BiasDecay` and the `TrainOptions` field
  `log`. The `NeatOptions` `trainingBatchSize` and `sparseRatio` are removed the
  same way; GRQ stops passing `sparseRatio` first (GRQ #6207, to merge before
  this one). `trainDir` refuses a `sparseRatio` below 1 with a
  `RustTrainDirError` (`SPARSE`): the Rust trainer updates every neuron. The
  evolution sweep bench loses its `--sparse-ratios` axis, and
  `scripts/profileEvolveDir.ts` its `--sparse-ratio` flag.
- **Issue #4295:** `UnSquashInterface` and `hasUnSquash` are deleted, along with
  the TypeScript `squash`, `derivative`, `unSquash` and `calculateError` methods
  on the scalar activation classes. Call `@wasm/ActivationMethods.ts` instead.

- **Issue #4240 (final clean-up):** the last pieces of the TypeScript training
  loop are gone. `src/architecture/training/TrainingSamples.ts` (sample-index
  selection that nothing calls) and its test are deleted, along with
  `bench/binaryFormat/TrainingEpochReader.ts`, a benchmark of the deleted epoch
  loop. `prepareTraining` no longer builds the record buffers, buffer pool,
  sparse configuration, outgoing-synapse map or best-creature snapshots that
  only that loop read; the Rust trainer never used them.
- **Issue #4241 (step two):** `test/restored-backprop/` is gone. Its tests now
  run in Rust, in NEAT-AI-Backpropagation's `tests/restored_backprop/`
  (NEAT-AI-Backpropagation #243), which names each NEAT-AI test it moves and
  every test not moved with its reason. The six `createBackPropagationConfig`
  tests stay here, because that function is still TypeScript, and move back to
  `test/propagate/LearningRateScheduling.ts`.
- **`customCost` (breaking):** the `customCost` option, a caller-supplied
  TypeScript cost module loaded into every worker by file path, is gone, and
  with it every path that carried it: `NeatArguments.customCost`, the worker
  loader (`WorkerProcessor.loadCustomCostFromFile` and the `customCostData` init
  field), the `customCost` argument of the `WorkerHandler` and `Fitness`
  constructors and of the discovery worker factories, the `hasCustomCost`
  argument of `resolveDefaultTrainPerGen`, the `customCostConfigured` argument
  of `validateOutputWeights` and the `customCostConfigured` field of
  `NativeScoringRequest`. Passing `customCost` to `createNeatConfig` now throws
  a `ConfigurationError` with reason `REMOVED_OPTION`. Use a built-in
  `costName`, with `outputWeights` for a weighted `MSE` / `RMSE`; both are
  scored and trained in Rust. This reverses the decision in #3863 to keep
  `customCost` as public API: GRQ, its only production consumer, now trains and
  scores its FX creatures with `costName: "MSE"` plus `outputWeights` and no
  longer uses it. `Costs.registerCustomCost` and `Costs.find` are unchanged.
- **`CostFX` (breaking):** `NATIVE_TRAIN_COSTS` no longer lists GRQ's `CostFX`,
  so `trainDir` refuses it with a `RustTrainDirError` (reason `COST`) and never
  sends it to `libneat_ai_backpropagation`, even though the library still
  advertises it. It was only reachable through `customCost`. The Rust trainer
  measures with `MSE`, `MAE` or `RMSE`.
- **Surrogate experiment (breaking):** evolution control (Issue #3931),
  offspring pre-selection (Issue #3932), the surrogate uncertainty guard (Issue
  #3933) and the cheap-problem benchmark (Issue #3935) are gone. The surrogate
  feasibility study (Issue #3930) could not pass its kill gate, the A/B studies
  showed no demonstrated improvement, and every option was off by default.
  Removed: the `evolutionControl` and `preSelection` options (setting either now
  throws a `ConfigurationError` with reason `REMOVED_OPTION`); `src/surrogate/`
  and the `@surrogate/` import alias; the exports `EvolutionControl`,
  `PreSelection`, `SampledCorpusScreen`, `SurrogateScreen`,
  `createOffspringScreen`, `SurrogateGuard`, `CoverageRegion`,
  `SignedBiasDriftMonitor`, `allocateExactEvaluations`, the acquisition
  functions, their config resolvers, defaults and types, and the
  `PreSelectionError` and `SurrogateUncertaintyError` classes; the
  `evolution-control-ab`, `pre-selection-ab`, `surrogate-uncertainty-ab` and
  `bench:cheap-problem` tasks with their scripts; and the experiment's docs and
  evidence. `EvolutionControlError` is renamed `ScoreFidelityError` (reasons
  `APPROXIMATE_SCORE` and `INVALID_FIDELITY`); the score-fidelity tag that
  racing writes is unchanged. The study helpers other harnesses shared moved to
  `scripts/lib/studyHarness.ts`. With pre-selection gone the evaluation
  descriptor had no caller left, so `computeEvaluationDescriptor`,
  `DESCRIPTOR_V1_FIELD_NAMES`, `EVALUATION_DESCRIPTOR_LENGTH`,
  `EVALUATION_DESCRIPTOR_VERSION`, `NO_REFERENCE_DISTANCE`, `src/archive/` and
  the `@archive/` import alias are removed too.

- The DNA-sharing transfer strategies are gone: the `DnaSharingStrategy`
  interface, `NoOpStrategy`, the `runBakeOff` harness and its helpers
  (`countSharedHiddenUuids`, `formatBakeOffMarkdown`, `scoreOnProbe`),
  `CompactModuleGraftStrategy` / `compactModuleGraft` and its dense-module
  helpers, `PruningTemplateStrategy` / `pruningTemplate` and its fingerprint
  helpers, and `recommendedDnaSharingStrategy`. Nothing outside their own tests
  and the `bench/DnaSharingBakeOff.ts` and `bench/CompactModuleGraftBakeOff.ts`
  benches called them; those benches and the bake-off results doc are removed
  too. Not breaking for package consumers: none of these was exported from the
  package entry point (`mod.ts`). Checkpoint export/import and
  `createSeededPopulation` stay.
- **Breaking:** the evaluation archive, its creature lineage index and the
  training-gain log are gone. They were opt-in recorders for the surrogate and
  memetic-budget studies, and both studies came back without a go (the surrogate
  gate could not be decided; the gain predictor was a Stage 2 no-go). Removed
  the `evaluationArchive` and `trainingGainLog` options, which now throw a
  `ConfigurationError` with reason `REMOVED_OPTION` when set, and the exports
  `EvaluationArchiveConfig`, `RequiredEvaluationArchiveConfig`,
  `EvaluationArchiveRecord`, `readEvaluationArchive`, `EvaluationArchiveError`,
  `EvaluationArchiveErrorReason`, `TrainingGainLogConfig`,
  `RequiredTrainingGainLogConfig`, `DEFAULT_TRAINING_GAIN_LOG_CONFIG`,
  `resolveTrainingGainLogConfig`, `TRAINING_GAIN_LOG_FILE_NAME`,
  `TrainingGainLog`, `TrainingDispatch`, `TrainingOutcome`,
  `TrainingGainRecord`, `TrainingEventOutcome`, `readTrainingGainLog`,
  `trainingGain`, `trainingErrorGain`, `TrainingGainLogError`,
  `TrainingGainLogErrorReason`, `reportDescriptorCollisions`,
  `formatDescriptorCollisionReport`, `DEFAULT_COLLISION_TOLERANCE`,
  `DescriptorCollisionGroup` and `DescriptorCollisionReport`. The surrogate
  feasibility harness (`scripts/surrogate_feasibility.ts`,
  `scripts/surrogate_archive_capture.ts`, `scripts/lib/surrogateStudy.ts` and
  `deno task surrogate-feasibility`), which only read archive files, went with
  them, as did `docs/EVALUATION_ARCHIVE.md` and `docs/TRAINING_GAIN_LOG.md`.

- **Issue #4241 (breaking):** the training options `warmRestartPeriod` and
  `biasWeightCoordinationFactor`, and the `COORDINATION_FACTOR` export, are
  gone. Only the TypeScript trainer read them; the Rust trainer restarts every
  10 iterations and has no bias-weight coordination step. Setting either option
  now throws a `ConfigurationError` with reason `REMOVED_OPTION` instead of
  being ignored. The Rust `adaptive` strategy has no error-magnitude scaling;
  the `learningRateStrategy` docs now say so.

- **Issue #4240 (breaking):** the TypeScript back-propagation code is gone;
  training runs only in the Rust trainer through `trainDir`. Removed
  `Creature.propagate`, `propagateUpdate`, `applyLearnings` and `traceDir`, the
  `src/propagate/` accumulate and apply modules (`Bias`, `Weight`, `Dropout`,
  `TopologicalBackprop*`, `WasmTopologicalBackprop`, the Muon hooks and
  buffers), `NeuronPropagation`, `NoChangePropagate`, `DenseNumberMap`, the
  TypeScript training loop, and the `--native-core-backprop` flag of
  `quality.sh`, together with their tests and benches. Discovery recording
  (elastic error distribution) is unchanged.
- **Breaking:** the `HYPOT`, `HYPOTv2` and `MEAN` activations are gone, with
  `src/deprecated/`, `upgradeOne`, `upgradeTwo` and the `upgradeTwo` export from
  `mod.ts`. A creature that still uses one of them no longer loads:
  `Activations.find()` throws an `ActivationError` saying the activation was
  removed. Every current GRQ creature (4.x) was checked and uses none of them.
  `upgrade()` now promotes 0.x and 1.x creatures straight to 2.0.0 before the
  usual 4.x check. `SquashType` numbers 35 to 37 stay unused, and the WASM
  binary validator now accepts squash bytes up to 34. The test fixtures that
  used these activations were rewritten (`MEAN` as `IDENTITY` with scaled
  weights, `HYPOT`/`HYPOTv2` as `MAXIMUM`).
- **Breaking:** `Creature.evolveEnv()` and its object-shaped episode API are
  gone: `evolveEnv` (method and function), `EpisodicFitness`,
  `LegacyEpisodeAdapter` and `EpisodicOptions` (`trialsPerScore`,
  `initialPerturbation`, `rewardToError`). Subclass `EpisodeAdapter` and call
  `Creature.evolveRL()`; `episodesPerCreature` replaces `trialsPerScore`.
  `EpisodeTrialsEvent` and `defaultRewardToError` are still exported, now from
  `src/creature/EpisodeTrials.ts`.

- **Predictive coding (breaking):** removed the experimental predictive-coding
  training mode and everything that served it: the `predictiveCoding` option on
  `NeatOptions` and `TrainOptions`, `PredictiveCodingConfig`,
  `src/predictiveCoding/` (inference, learning, adaptive scaling and the
  prediction-error-guided mutation bias), the prediction fields on
  `CreatureState`, the `predictive-coding` approach tags, and their tests,
  benches and docs. Passing `predictiveCoding` to `createNeatConfig` now throws
  a `ConfigurationError` with reason `REMOVED_OPTION` instead of being ignored.
  Creatures saved with an old predictive-coding approach tag still load.

- **Random immigrants and adaptive population sizing (breaking):** removed the
  `randomImmigrants` option (random-immigrant injection on a plateau) and the
  `adaptivePopulation` option (adaptive population sizing, measured about 11%
  slower in the pace-lever bench), with `RandomImmigrantsConfig`,
  `AdaptivePopulationConfig`, `RequiredAdaptivePopulationConfig`,
  `DEFAULT_ADAPTIVE_POPULATION_CONFIG`, the `population_resized` training event
  (`PopulationResizedEvent`), `finalPopulationSize` on `EvolveRunStatistics` and
  `EvolveResult`, and their tests, benches and docs. Passing either option to
  `createNeatConfig` now throws a `ConfigurationError` with reason
  `REMOVED_OPTION`. `FAST_CONVERGENCE_PRESET` stays but no longer turns adaptive
  sizing on, so its population is the fixed `populationSize: 50`.
- **ONNX export (breaking):** removed `exportToOnnx`, `checkOnnxCompatibility`,
  `isSquashSupported`, `OnnxCompatibilityResult` and `OnnxExportOptions` from
  `mod.ts`, with `src/onnx/`, the `@onnx/` import alias, its tests and its docs.
  Nothing called the export; checkpoints remain the way to move a creature
  between runs.
- Removed dead code with no caller: `BatchDiscoveryValidator` and its types,
  `SquashUtils` (`isAggregationSquash`, `isParallelMergeableSquash`), and ten
  one-off scripts that rewrote test IDs under `scripts/`. None was exported from
  `mod.ts`.
- Removed the finished study harnesses whose write-ups record a negative or
  no-go result: admission persistence (#4163), budget conditioned (#4161),
  census restart (#4157), connectivity prior (#4160), differential weight
  (#4156), exchange patch (#3910), island exchange (#4159), memetic gain
  (#3934), protected refinement (#4158), rank fidelity sweep (#3927) and
  topology weight luck (#4162), with their `deno task` entries and tests. The
  write-ups under `docs/evidence/` stay as the record.

### Changed

- **Issue #4262:** `evolveDir` refuses to start when `trainPerGen > 0` and
  `libneat_ai_backpropagation` cannot be loaded, throwing `RustTrainDirError`
  (`LIBRARY_MISSING`) that names the paths searched, instead of evolving with
  every training task failing. Set `trainPerGen: 0` to evolve without backprop.
  `evolveRL` is unaffected (it never dispatches training).

- **Issue #4240:** `trainDir` refuses a creature with a frozen synapse or neuron
  with `RustTrainDirError` reason `FROZEN`. The Rust trainer does not model
  freezing, so it would have moved the frozen values silently. Call
  `unfreezeAll()` before training.

- The `discovery_complete` training event now reports
  `outcome: "analysis_incomplete"` instead of `"no_change"` when discovery's
  analysis was skipped or cut short (the discover result's `analysisOutcome` is
  not `completed`) and no improvement was found. Consumers switching
  exhaustively on `outcome` must handle the new member (Issue #4245).

### Fixed

- **Issue #4241:** `trainDir` returns the trace the Rust trainer writes when a
  `traceStore` is set, so the saved training traces carry each neuron's
  accumulated bias again. TypeScript's sparse selection no longer strips it,
  because the Rust trainer traces only the genes it trained.

- **Issue #4239:** the end-of-run checkpoint written by `evolveDir`, `evolveEnv`
  and `evolveRL` could save the champion's genome in place of the caller's
  committed genome. The champion was restored into the caller before the
  checkpoint was written, and the caller is itself a population member. The
  checkpoint is now written first, then the champion is restored.

- Preserve distinct `IF` synapse roles in production benchmark fixtures and
  carry seeded random streams into worker breeding, so the score-per-hour
  regression gate starts with a valid graph and reproduces its trajectory.

- **Issue #4219:** yield between offspring mutations so the evolution deadline
  can abandon a generation without committing a partially mutated population.
  One individual mutation remains synchronous.

- **Issue #4231:** yield between fine-tune candidates and stop admitting them
  once the generation is abandoned or the run's end time passes, so fine-tune no
  longer freezes the event loop for minutes or carries a generation past the
  hard deadline. One candidate remains synchronous.

### Added

- **Issue #4221:** export NEAT-AI-core's compensated hidden-neuron prune bridge,
  `corePruneNeuron`, with its request/result types and `WasmError`, from the
  package root so external candidate-selection callers can request core's
  mean-compensated removal without copying graph surgery. Pruning semantics are
  unchanged.

- **Issue #4212:** the quality gate isolates its nested Rust build outputs and
  reclaims owned targets after completion or interruption, with locked, bounded
  recovery of abandoned output. Operator targets and installed artefacts are
  preserved. The [family audit](docs/RUST_BUILD_CLEANUP.md) records remaining
  repository follow-ups and the Examples/Explore findings.
- **Issue #4096:** main-thread work inside fitness is excluded as the cause of
  the 7.0.62 generation-11 stall. Its log printed NEAT-AI's in-process hard-cap
  lines after the watchdog breach line. A busy main thread cannot print them
  before the kill, and a free one prints them five minutes earlier. So every
  thread was suspended and resumed together (host sleep, App Nap or a host-wide
  stall); the log cannot say which.
  `test/creature/EvolveRunWatchdogSuspension_test.ts` reproduces both cases in a
  child process; its suspension case asserts how late the poll first sees the
  hard cap, so it fails without the suspension. See
  [docs/TIMEOUTS.md](./docs/TIMEOUTS.md). No behaviour change.
- **Issue #4096:** the fine-tune population (`FindTunePopulation.make`) is now a
  watchdog phase, `fine-tune`, and a `[Timing]` field, `fineTune=`. It runs
  synchronously on the main thread and costs about 0.35–1.4 s per tuned variant
  on a production-size creature (bench
  `bench/FineTuneImprovementProductionScale.ts`). A 7.1.41 field log shows 4–13
  s per generation of main-thread time no phase accounted for. See
  [docs/TIMEOUTS.md](./docs/TIMEOUTS.md). No behaviour change.
- **Issue #4096:** root cause of a main-loop wedge in `mutation` (the 2026-11-21
  field breach): NEAT-AI-core's `prune_synapse`, which `SUB_CONN` calls, spends
  O(identity neurons × synapses) per cleanup pass in `splice_identity_neurons` —
  about 16 s per call on a settled creature of 9,818 neurons / 66,052 synapses,
  and 86 s when the call also splices. Recorded with measurements in
  [docs/TIMEOUTS.md](./docs/TIMEOUTS.md), with a reproducing bench
  `bench/PruneSynapseProductionScale.ts`. The fix is in NEAT-AI-core and arrives
  with a core bump; no behaviour changes here. The generation-11 stall the issue
  reports ended inside fitness and is not explained by it.
- **Issue #4158:** opt-in `deno task protected-refinement-study` measures
  whether short protected refinement helps major topology mutations survive
  selection. It found no benefit: protection lowered retention of major
  descendants (0.258 against 0.354) and refinement spent on ordinary descendants
  did no better or worse (`no-benefit` on every contrast). Only 3 of 20 seeds
  are exactly matched to the treatment's refinement and evaluation records, too
  few to conclude from; 14 approximately matched seeds and all 20 seeds agree;
  six seeds are listed as uncompletable. Nothing under `src/` changed. See
  [`docs/evidence/protected-refinement-4158.md`](docs/evidence/protected-refinement-4158.md).
- **Issues #4161 and #4156:** both research studies now pin their source papers
  from the full text (read 2026-11-22), and both issues are closed with negative
  findings. For #4161 (arXiv 2611.06895) the paper's generalisation comes from
  an indirect encoding (a CPPN computing weights from neuron coordinates and
  age), which NEAT-AI's direct encoding cannot interpolate. For #4156 (arXiv
  2610.26202) the delayed population-size reduction needs the evaluation budget
  before the run, which the paper says rules out wall-clock-stopped runs such as
  GRQ's; the study's 50% delay was also earlier than the paper's δ = 0.76.
  Manifests and evidence pages are refreshed in place; no result changes and
  nothing under `src/` changes.
- **Issue #4161:** the budget-conditioned study gains a `budgetInput` arm in
  which the budget is an input to expression (per-synapse priority and weight
  linear in the budget), the paper's key ingredient in its simplest form. With
  its own predeclared rule it is also negative: harmful against independent
  per-budget searches on unseen budgets, and harmful at full size. No `src/`
  change; see
  [`docs/evidence/budget-conditioned-4161.md`](docs/evidence/budget-conditioned-4161.md).
- **Issue #4156:** opt-in `deno task differential-weight-study`, a research
  harness that measures differential-weight (DE) offspring and delayed
  population contraction as 2 DE settings × 3 contraction policies (none, the
  existing adaptive rule, and the paper's delayed L-SHADE linear reduction),
  crossed with whether refined descendants re-enter the population. It runs once
  at equal charged records and once at an equal 600 ms per-run wall-clock on
  fresh seeds. At equal records the result on a synthetic objective is negative:
  no arm meets the benefit criterion and none is harm. At equal wall-clock it is
  mixed: one contrast (`contraction@reenter`, +0.0003255) is harm by the
  predeclared criteria, and the delayed LPSR with re-entry leans better but
  fails the diversity floor. A deadline that expires during refinement scores no
  further candidate, and a run with no scored candidate is recorded as censored
  rather than as a completed sample. The paper's method was at first pinned only
  from excerpts; see the full-text entry above. Nothing under `src/` imports the
  harness. See
  [`docs/evidence/differential-weight-4156.md`](docs/evidence/differential-weight-4156.md).
- **Issue #4096:** the event-loop watchdog breach line now ends with
  `lastHeartbeatHeapUsedMB=<MiB> heapLimitMB=<MiB>` (V8 heap used at the last
  main-thread heartbeat and the heap limit), and `inFlightPhase` can read
  `parent-selection` or `result-processing`, which split the old `breeding`
  window; see `docs/TIMEOUTS.md`.

### Fixed

- **Issue #4207:** a training task's deadline is now clamped to the run's
  wall-clock end (`endTimeTS`) as well as the hard deadline, because rounding
  the remaining minutes could put it up to 30 s past the end of the run. In
  addition, `Neat.finishUp()` no longer cancels a task that is still inside its
  own deadline + 30 s grace after the wall-clock grace cycle; it waits for it
  (the per-task watchdog and the hard deadline keep the wait finite), so a
  trainer that is about to return is not abandoned. A task with no per-task
  deadline (recorded as `0`) is not waited on, so the Issue #2871 bounded wait
  still ends it.
- **GRQ #5815:** one worker whose init handshake timed out (no response after 60
  s) killed the whole `evolveDir` run on the native path, and every other worker
  slot was discarded with it. The failed slot is now terminated, logged once and
  retired, and the run continues with the remaining workers. Only when no slot
  initialises does it throw the typed `WorkerInitFailedError`, which is exported
  from the root barrel `mod.ts`. The non-native fallback to direct execution is
  unchanged. Implemented in `src/creature/EvolveWorkerPool.ts`; see
  `test/creature/EvolveWorkerPool_test.ts` and
  `test/creature/EvolveDirNativeWorkerInit.ts` (`native-silent-slot`).
- **Issue #4200:** on a CPU-only Linux host with `NEAT_AI_DISCOVERY_GPU=off`,
  NEAT-AI still called the Discovery library's `check_gpu_available` and
  `analyze_parallel`, which create a Vulkan wgpu instance and can abort the
  process (SIGABRT from Mesa/libLLVM). The variable is now honoured: when it
  disables the GPU, NEAT-AI never calls those two symbols, and the native
  synapse and neuron proposals from `analyze_parallel` are gone while evolution
  continues; the TypeScript squash and harmful-neuron analyses never touch the
  GPU and can still propose squash changes and neuron removals. Unrecognised
  values fail closed. Once a worker's teardown has begun — at the start of the
  bounded evolve teardown, before the checkpoint is persisted, and again at
  `terminate()` — that worker starts no new GPU probe, native analysis pass or
  Discovery library load, through a shared-memory latch its parent flips; a
  discovery request it skips for that reason logs
  `Discovery skipped: worker teardown has begun …` rather than blaming a missing
  library. Every GPU probe and analysis pass now runs in a separate,
  version-matched `neat_ai_discovery` process owned by a native process
  lifecycle (NEAT-AI-Discovery #2588), so the evolution process never enters the
  GPU driver; direct callers use a short-lived lifecycle of their own. Teardown
  closes native admission synchronously (rejecting new registrations and
  terminating owned children), persists the checkpoint, then drains and reaps
  asynchronously on one shared budget (5 s by default) before the worker is
  terminated. A drain that times out is not reported as a confirmed exit. This
  needs a Discovery library and executable built from revision
  `378974a11768dd0432fb08c5089fdd1c4e1f37f9` or later
  (`open_gpu_process_lifecycle`, `close_gpu_lifecycle`,
  `teardown_gpu_lifecycle`, `check_gpu_available_in_lifecycle`,
  `discovery_gpu_child_memory_usage_bytes`); against an older build, or with no
  executable beside the library, GPU probes and analysis fail closed with a
  warning and there is no in-process fallback. Child resident memory counts
  toward the native memory budget, sampled while each analysis pass runs; a pass
  cancelled for memory pressure returns no candidates. Only `on`, `auto`, `off`
  and empty are accepted for the variable, as in Discovery; any other value is
  treated as off. The bounded teardown also waits, inside its existing step
  budget, for native calls already in flight to return before it terminates the
  worker. The `Discovery GPU-off regression` workflow now runs the GPU-off and
  teardown tests against a real Discovery library. See
  [docs/GPU_ACCELERATION.md](./docs/GPU_ACCELERATION.md#-turning-the-gpu-off-on-a-cpu-only-host).
- **Issue #4202:** `allocateBreedingQuotas` divided by the signed sum of species
  means but clamped each numerator at zero, so one negative-mean species shrank
  the denominator and inflated every quota (means +0.44, +0.44, -0.87 over six
  slots gave about 133, 133, 1), and `breedBatch` bred 327 offspring for a
  population of 13. Quotas now divide by the clamped sum and are asserted never
  to exceed the target, `parentPairSource` caps its species-quota path at
  `count` whatever it is handed, and the `[PopulationBudget] Dropped` line now
  reports the `breedingTarget` beside `bred=`.
- `breedBatch` now selects parent pairs lazily, so at most one materialised
  father per worker is alive at a time instead of a whole batch.
- **Issue #4170:** the pre-selection A/B harness (`deno task pre-selection-ab`)
  now runs crossover and mutation from its seeded generator; `createNeatConfig`
  used to replace it with an unseeded one, so two runs with the same seed
  searched differently. The Issue #3932 evidence
  (`docs/evidence/pre-selection-3932.md`) is re-run and now reproducible from
  its seeds: the `"sampled"` screen still cuts mean genetic distance, the
  `"surrogate"` screen no longer does, and no arm shows a demonstrated
  improvement at equal record budget.
- **Issue #4188:** a predictive-coding training result (plain or compacted) that
  becomes the new fittest no longer aborts `evolveDir`. `logApproach` now logs
  both `predictive-coding` approaches, its switch is exhaustive at compile time,
  and an unknown approach tag (or a compact creature missing its `old-neurons` /
  `old-synapses` tags) is logged rather than thrown.
- **Issue #4185:** a neuron changed away from `IF` no longer keeps the
  `condition` / `positive` / `negative` roles on its inward synapses. Only an
  `IF` target reads roles, so the untyped squash was left carrying roles it
  could not read, and a source feeding it twice was refused by validation.
  `Neuron.setSquash()` clears the roles on a live creature, the new
  `clearStaleSynapseRoles()` (exported from the package root) does the same on a
  `CreatureExport` using the effective squash, and every Intelligent Design
  squash substitution calls it.
- **Issue #4099:** a training or discovery result that settles after the last
  generation is no longer discarded on every run that ends on its time budget.
  The over-run guard trips as the budget ends the last generation, so it used to
  take precedence and discard queued results at teardown. `evolveDir`,
  `evolveEnv` and `evolveRL` now run exactly one more `evolve()` to merge and
  commit them (`Neat.claimOverrunMergePass()`, once per run, only for a training
  result with a finite error or a discovery result). The pass is still bounded
  by the hard deadline, and results settling after it, or on a hard-deadline or
  interrupted stop, are still logged discarded with their task ID.

- **Issue #4146:** predictive-coding training tasks now honour the per-task
  deadline. The field log showed the tasks on `backend=wasm` (the
  predictive-coding trainer), which never read the deadline, so they ran minutes
  past it and were cancelled and their workers quarantined. The trainer now
  checks the deadline after every sample, discards the partial iteration, and
  returns `timedOut: true` (best measure `full` after at least one complete
  iteration, else `unmeasured`), and writes a `[training-phase] phase=finalised`
  line to the parent log.
- **Issue #4126:** scheduled native training no longer pins a worker thread
  after quarantine. Workers await `trainDirAsync`, using nonblocking FFI or an
  asynchronous CLI child. C-heap buffers and an OS loader reference keep late
  native reads/writes safe after worker termination; abandoned resources can
  remain until process exit and temporary directories can remain on disk. Native
  computation itself is not cancelled. Synchronous `trainDir` and the opt-in
  exit guard retain their behaviour. Native-enabled `evolveDir` uses real
  workers even with `threads: 1` and refuses an in-process initialisation
  fallback. The teardown warning now describes unanswered native work as
  potentially running, rather than asserting that the process cannot exit.
- **Issue #4146:** a hung native training task now says which backend ran and
  whether a deadline was sent. Each training task writes one
  `[training-backend] task=<ID> backend=<ffi|cli|wasm> deadlineSent=<yes|no>
  capability=<version|none>`
  line before invoking native training. A pooled worker relays the line, with
  the `[NEAT-AI] trainDir using ...` lines and the legacy-deadline warning, to
  the parent's logger. A native (`ffi` or `cli`) task also writes two
  `[training-phase]` lines, one as soon as the native call returns
  (`phase=native-returned`) and one when finalisation ends (`phase=finalised`),
  so a hang can be placed inside the native call or after it. See
  [`docs/TIMEOUTS.md`](./docs/TIMEOUTS.md).
- **Issue #4099:** the `Training <id> completed after <duration>` line is now
  written when the generation commits, not when `processCompletedResults()`
  merges the result. `Neat.commitMergedTraining()`, called from the commit
  branch of `evolve()`, logs it for each merged task, using the durations held
  in `mergedUncommittedTrainIDs` (now a `Map` of train ID to duration). A task
  whose generation the hard deadline abandons, or which throws before commit, is
  logged only as `Training <id> discarded: ...`, so those tasks no longer
  receive both terminal lines. A trace-store write failure is reported
  separately and preserves the successful training result and its single
  terminal outcome.
- **Issue #4141:** a discovery chunk whose combined analysis failed is no longer
  re-run without the per-chunk deadline: the analysis loop reuses the first
  call's outcome, and the fallback analyses (missing-neuron, helpful-synapse and
  harmful-synapse) receive the chunk deadline.
- **Issue #4126:** a stuck discovery analysis no longer keeps the process alive
  after `evolveDir()` returns. The Rust GPU `analyze_parallel` call is now
  declared `nonblocking: true`, so the worker's thread is no longer blocked and
  the process can exit. The native analysis cannot be cancelled from JavaScript;
  it ends at its Rust-side deadline or when `cancel_analysis_memory_pressure()`
  is signalled under memory pressure. The native trainer is awaited too (see the
  entry above), and `exitOnUnreclaimableWorkers` remains the guard for any other
  thread that cannot be stopped. See
  [`docs/troubleshooting/PROCESS_DOES_NOT_EXIT.md`](./docs/troubleshooting/PROCESS_DOES_NOT_EXIT.md).
- **Issue #4120:** `build.sh` no longer exits `1` when the release asset
  download fails after the release probe has confirmed the release exists. A
  transport failure, or an HTTP 403, 429 or 5xx from the signed asset host, now
  prints `BUILD_STATUS=upstream-unresolved` and exits `3`, so `bump-deps.sh`
  reports a skipped internal bump and continues with the external bumps. The
  pin, `deno.json` and the vendored bundle are untouched. An HTTP 404 or 410 on
  the asset is still a hard failure (exit `1`), and with `--clean` a failed
  download still exits `1`, because `wasm_activation/pkg` has already been
  deleted.
- **Issue #4124:** a coverage shard whose V8 fatal-OOM (exit 1,
  `Fatal JavaScript out of memory`) survives the capped-worker retry is no
  longer recorded as `failed` with a green step. It now writes `error:oom` to
  `shard-status-<shard>.txt` and fails the shard check, the same as other runner
  crashes. Ordinary exit-1 test failures remain green.
- **Issue #4125:** the shard partition check (`shard_test_files.ts --verify`)
  and the lost-coverage check now run in each required `Coverage shard <n>` job,
  not only in the non-required `Merge coverage & results` job. A partition
  failure records `error:partition` and stops that shard before any test runs; a
  run that recorded a status but left no `coverage-<shard>/` dir records
  `error:no-coverage`. Both fail that shard instead of passing silently. The
  merge-job copies of the gates stay in place as defence in depth.
- **Issue #4115:** a discovery or replay creature merged by
  `processCompletedResults()` in a generation the hard deadline then abandons is
  no longer dropped silently. The abandoned branch of `evolve()` now logs
  `Discovery <id> discarded: generation abandoned past the hard deadline` (or
  `Replay <key> ...`) for each one, by the discovery ID or replay key the merge
  recorded, as a warning. A discovery with no improved creature, or a generation
  that commits, logs nothing.
- **Issue #4118:** the training worker and the stuck-task watchdog now share one
  immutable per-task deadline. `scheduleTraining` computes
  `min(now + trainingTaskTimeoutMinutes, run hard deadline)` once, at
  scheduling, hands it to the worker as `hardDeadlineTS` and records it for the
  watchdog. The worker previously re-anchored a fresh
  `now + trainingTaskTimeoutMinutes` when it dequeued the task, so time spent
  queued or in setup renewed the budget. Discovery, worker selection and direct
  `creature.train()` calls are unchanged.
- **Issue #4097:** `loadWasmActivationInitPayloadAsync()` and
  `fetchWasmForWorkers()` no longer fetch the WASM activation payload from
  jsr.io on every start. For `https:` installs they now load the JS glue and the
  binary cache-first, through the SHA-pinned on-disk bundle cache. A warm cache
  makes no network request, so a jsr.io outage no longer stops the run. A cold
  cache fetches with the bounded retry used for the bundle, and a failure is
  still a `WasmError` (`MODULE_NOT_LOADED`) that names both URLs. The explicit
  `baseUrl` option on `loadWasmActivationInitPayloadAsync()` isolates a load
  from the in-process memo. The superseded single-shot uncached fetch
  (`fetchWasmActivationPayloadOverHttp`, internal, not exported from the package
  entry point) was removed, and its stall guard now covers the cache-first path.
- **Issue #4095:** when every selectable worker was busy, `WorkerPool` selection
  ranked an always-empty queue, so `scheduleTraining` and `scheduleDiscovery`
  piled extra tasks onto the first heavy worker. It now picks the worker with
  the least in-flight load (queue size plus pending tasks, ties to the first). A
  labelled task (training or discovery, labelled with the creature uuid) that
  fails because its worker was quarantined now carries its own label and says it
  was queued on that worker, instead of repeating the culprit task's reason.
  Other request kinds (evaluate, score, ...) are unlabelled and keep the
  quarantine reason unchanged. The task that missed its deadline keeps its own
  reason.
- **Issue #4107:** a training result that was merged (`Training <id> completed`)
  in a generation the hard deadline then abandons before it commits is now
  logged `Training <id> discarded: generation abandoned past the hard deadline`,
  once per task, instead of vanishing. The line comes from the abandoned
  `evolve()` or, when that `evolve()` never resumes (in `evolveDir` it can wait
  forever on breed requests the teardown's worker termination dropped), from the
  teardown's discard step; whichever runs first names the task. A task whose
  generation threw part-way through merging is still named once, not also as
  `discarded at teardown`. Only the training results merged in the abandoned
  generation are named: a discovery or replay creature that inherited an earlier
  task's `trainID` tag does not produce this line.
- **Issue #4099:** a training or discovery result that settled after the last
  generation's results were processed is no longer dropped silently. On the
  normal finish, `finishUp` waits one more pass so the result is merged. Where
  no further `evolve()` pass can run (over-run, hard deadline, an interrupted
  SIGTERM stop, or a result that settles while the teardown persists), the
  teardown logs it as discarded, with its task ID, instead of disappearing. A
  training or discovery task still in flight when a SIGTERM stop breaks the loop
  is logged as abandoned at teardown, by task ID, once the workers are down. A
  merged training task's `Training <id> completed` line and its
  `Training <id> scheduled` line are now both logged whether or not `verbose` is
  set, so a default-run log pairs every scheduled task with a terminal line. A
  run whose generation throws (`evolveDir`, `evolveEnv`, `evolveRL`) now names
  its in-flight tasks as abandoned and its unmerged results as discarded in the
  failure cleanup too, then rethrows the original error.
- **Issue #4078:** `evolveDir()`, `evolveEnv()` and `evolveRL()` now reject an
  unusable caller creature (fewer than `input + output` neurons, or failing
  `validate()`) with a `ValidationError` as their first step, before any signal
  listener, worker or population exists, so the caller's original genome is
  never altered.
- **Issue #4067:** when `timeoutMinutes` is set, `evolveDir()`, `evolveEnv()`
  and `evolveRL()` now arm the off-main-thread event-loop watchdog (Issue #4066)
  so a run whose main thread is blocked in a synchronous loop cannot outlive its
  cap. Generation 1 is armed against the first-generation bound plus a 5 minute
  margin, and re-armed against the hard cap plus the margin after generation 1
  completes. A breach writes one stderr line, then the process is SIGKILLed and
  exits with status 137. The line is:
  - during generation 1: `[Neat] First generation wedged after <s>s` …
    `first-generation-wedged`;
  - later: `[Neat] Run wedged after <s>s at generation <n>` …

  A blocked main thread cannot return a `terminationReason`, so callers see 137
  and the stderr line instead. When the loop yields, the in-process bound still
  returns `terminationReason` as before. SIGKILL skips in-process cleanup,
  including the checkpoint flush.
- **Issue #4072:** When the generation loop threw, `evolveDir`, `evolveEnv` and
  `evolveRL` left their SIGTERM listener registered, so a supervisor's SIGTERM
  was swallowed (see #4066). `evolveEnv` and `evolveRL` also kept their abort
  listener. Each entry point now removes its listeners on every exit path. A run
  that fails mid-way also terminates its worker threads (`evolveDir`, and
  `evolveRL` when it runs a pool), disposes its population except the caller's
  creature, and releases the process-global evolve caches. A cleanup error is
  logged and never replaces the original error.
- **Issue #4071:** `cleanupOrphanedNeurons` converted a hidden neuron that had
  outward but no inward synapses into a constant and dropped its `uuid`. On
  reload the constant was relabelled `legacy-neuron-<id>`, which could match a
  neuron that already carried that label. The creature then held two neurons
  with one uuid; it still validated in memory, but the next export/import
  resolved both neurons' synapses onto one of them and failed with
  `constants neuron legacy-neuron-N has no outward connections` (the signature
  of the flaky `XNOR - evolve` failure and of #3383). The converted constant now
  keeps the neuron's uuid, as the neuron UUID stability invariant requires.
- **Issue #4062:** A checkpoint written during teardown could carry `memetic`
  data that no longer matched its synapses, so loading it failed with
  `Memetic from id … has no matching synapses`. The likely cause, not yet
  confirmed in production, is a checkpoint written during teardown while a
  deadline-abandoned generation still changed structure on live creatures.
  `writeCreatures` now prunes, on the exported JSON only, any `memetic` weight
  row whose synapse is not exported and any `memetic.biases` key that is not an
  exported neuron, and logs a warning naming Issue #4062 when it does. Valid
  memetic data and the live creature are untouched.
- **Issue #4062:** `Creature.fromJSON` / `loadFrom` now prune a `memetic` that
  names structure the file does not carry, on ingest. A file written by an
  earlier release could carry such rows, and they were adopted verbatim,
  re-exported, and copied into children by `memeticUpdate`. Valid rows and bias
  keys are kept, the caller's memetic is not modified, and when anything is
  removed on ingest a warning is logged that reads
  `[loadFrom] Pruned N memetic reference(s) that named structure creature … does not have (Issue #4062)`,
  so it can be found by searching the logs for `Issue #4062`. Routine
  `SubConnection` rewrites prune silently.
- **Issue #4061:** when `evolveDir()`, `evolveEnv()` or `evolveRL()` reaches its
  post-loop teardown or rejects during evolution, hard-deadline abandon
  included, the caller's creature now gets the champion only if it is usable
  (`neurons.length >= input + output` and `validate()` passes); otherwise the
  caller's original genome is restored from a pre-evolution snapshot
  (`restoreEvolveChampion` in `src/creature/EvolveTeardown.ts`). If the snapshot
  is unusable too, the restore throws. An abandoned generation no longer
  disposes the previous population after its commit. This fixes
  `RangeError: Invalid array length` in `CreatureUtil.makeUUID`.
- **Issue #4053:** `evolveDir`'s first generation had no deadline, so a
  generation 1 that never settled outlived a 5-minute `timeoutMinutes` by 2 h.
  Generation 1 now has its own bound,
  `timeoutMinutes + grace + min(60, 4 × timeoutMinutes)` minutes; breaching it
  logs `[Neat] First generation wedged after Ns … in-flight: <ids>` at error
  level, cancels in-flight training (keeping their captures) and returns with
  `generation: 0` and the new `terminationReason` `"first-generation-wedged"`. A
  generation 1 that merely runs late (Issue #3940) still completes inside that
  bound.
- **Issue #4050:** A hard-deadline-abandoned generation could race the teardown
  checkpoint write, disposing a population member the write was still exporting
  and crashing it with a `RangeError`. Fixed at the root cause and hardened end
  to end — this changes the documented `creatureStore` behaviour of
  `evolveDir()` / `evolveEnv()` / `evolveRL()`:
  - **Atomic, crash-safe checkpoint swap.** Each write now stages every member
    in `<creatureStore>.tmp`, next to the store, and only swaps it into place —
    via `<creatureStore>.old` — once every member is written without error. A
    failed write now **keeps the previous checkpoint** instead of the old
    behaviour of emptying `creatureStore` up front and leaving gaps. A leftover
    `.tmp` or `.old` sibling survives a crash between steps of the swap; the
    next write recovers it automatically.
  - **Disposed members are skipped, not fatal.** A creature disposed mid-write
    (by a racing abandoned generation) is skipped and named in a warning log
    rather than aborting the write — so checkpoint file numbering (`1.json`,
    `2.json`, …) **can now have gaps**.
  - **An all-disposed population refuses to write.** If every member of the
    population was disposed, the write throws instead of replacing the last-good
    checkpoint with an empty one.
  - **An abandoned generation no longer commits.** A generation abandoned past
    the hard deadline discards its population changes entirely instead of
    swapping them into `neat.population`, and creatures trimmed by the
    population cap (`trimPopulationToSize`) are now disposed along with the
    other sources already disposed per generation.
  - **Checkpoint paths with a trailing slash now work.** A `creatureStore`
    ending in `/` (e.g. from shell tab-completion) used to make the
    `.tmp`/`.old` siblings land inside the store rather than beside it, failing
    every write with `EINVAL`. The store path is now resolved before the sibling
    names are built. (On Linux/macOS, `@std/path`'s `resolve()` only strips a
    trailing `/`; a trailing `\` is kept as a literal filename character and is
    not covered by this fix.)
  - Also: the log message in `BoundedEvolveTeardown.ts` for a failed persist now
    says "persisting evolved checkpoint and champion failed" instead of the
    incomplete "persisting the evolved best creature failed", which did not
    account for the champion restoration and training log flush that are part of
    the persist step.

  Downstream consumers reading `creatureStore` directly should expect the new
  `.tmp` / `.old` siblings next to the store and tolerate numbering gaps.

- **Issue #4048 (GRQ #4923):** A stalled connection on a WASM bundle cache miss
  — a TLS handshake that completed but then sent nothing, or a body that stalled
  mid-stream — hung start-up forever with no log line. This happens on every
  NEAT-AI version bump, since the new version is always a cache miss. Each fetch
  attempt (request and body read) is now bounded by the new
  `WASM_BUNDLE_FETCH_TIMEOUT_MS` (60 s), retried by the existing bounded
  backoff, and the final failure names the timeout instead of hanging. Override
  the per-attempt bound with the new `fetchTimeoutMs` option.

- **GRQ #4794:** A training task the stuck-task watchdog **cancelled** now keeps
  its schedule-time capture. GRQ #4489 settles an abandoned task by cancelling
  its worker request, so the capture added for Issue #4022 was removed on the
  way past — deleting the one creature that reproduces the hang, for exactly the
  tasks the capture exists for, and leaving GRQ reporting
  `captured=0 atSchedule=0` as before. A task that _answered_ still has its
  capture removed; only a `WorkerTaskCancelledError` keeps it.

- **Issue #4022 (GRQ #4490 / #4794):** While `NEAT_AI_TRAINING_TASK_CAPTURE_DIR`
  is set, `scheduleTraining` writes the creature exactly as handed to each
  training task to `<dir>/training-task-<id>.json` (`<id>` = the last eight
  characters of the UUID, as the stuck-task watchdog prints it) and removes the
  file when the task settles. GRQ has armed that variable since its #4490 and
  nothing read it, so every hung task reported `captured=0`; whatever survives a
  run is now exactly the hung set. A capture that cannot be written or removed
  is logged and never affects the task.

- **GRQ #4489:** Abandoning a training task now cancels it. The stuck-task
  watchdog used to drop the task from its own maps while the worker request
  stayed in flight and unsettled for the rest of the run — so a wedged worker
  produced `scheduled=N completed=0` with no error, no timing and no partial
  result on the task, and was then handed the next creature. Every abandon path
  now settles the request with a `WorkerTaskCancelledError` (new, exported from
  `mod.ts`) naming the task, the worker, the elapsed time and the reason; a
  worker that missed its own per-task deadline, or that raised an `error` event
  after init, is quarantined — failed loudly, taken out of `WorkerPool`
  selection and terminated. `Fitness.calculate` skips quarantined workers too,
  so one wedged worker cannot stall a generation. `WorkerHandler.trainTracked()`
  is the tracked dispatch that makes the task addressable; `train()` is
  unchanged.

- **Issue #3940:** `evolveDir` can no longer return `generation === 0` because
  of the hard deadline. The T+grace cap used to abandon the in-flight first
  generation (`keeping the 0 generation(s) already evolved`), leaving the
  population unscored with no winner to publish — while
  `shouldStopStartingGenerations` had always refused to stop a run with nothing
  banked. The cap now applies the same one-generation floor through a single
  chokepoint (`shouldAbandonInFlight` → `Neat.abandonInFlightPastHardDeadline`),
  and `evolveDir` awaits generation 1 uncapped. Once one generation is in hand
  the #2892 / #2896 behaviour is unchanged.

- **GRQ #4471:** The env-derived task budget (`GRQ_TASK_DEADLINE_EPOCH` /
  `GRQ_TASK_MAX_SECONDS`, added by GRQ #4141) now **clamps** the caller's
  `timeoutMinutes` instead of replacing it:
  `min(timeOutMinutes, envBudgetMinutes ?? timeOutMinutes)`. It was used as a
  substitute, so a `--timeout=4` request under a 3 h node task cap was planned
  as a **179 m** discovery budget — the library widened a budget its caller
  asked to narrow. The tighten direction is unchanged (a deadline 2 minutes out
  still shrinks a 4 m request to 2 m), and with the env vars unset behaviour is
  exactly what it was. The verbose `… of <n>m budget` line now reports the
  clamped value and appends `(clamped by task budget)` when the env budget
  narrowed it.

### Added

- **Issue #4163:** an opt-in `deno task admission-persistence-study` harness
  that measures whether admission to the population predicts durable lineage
  contribution, and whether a capped 2:1 parent bias by calibration rank beats
  uniform selection at equal charged records. The commit and dirty-tree
  provenance is now shared in `scripts/lib/gitProvenance.ts`. The 20-seed result
  is negative: no benefit by the predeclared criteria, individual survival is 0
  at 100 and 1000 generations, and about 11% of admitted offspring still have a
  living descendant after 100 and 1000 generations. Persistence is also broken
  down per Genus species at birth (`--species-csv`) and per founder clade. The
  paper's method is now pinned on the evidence page from a text conversion of
  arXiv's v1 PDF; the harness is not a reproduction of it. Nothing in `src/`
  calls it. See
  [docs/evidence/admission-persistence-4163.md](docs/evidence/admission-persistence-4163.md).
- **Issue #4159:** an opt-in island-exchange study
  (`deno task island-exchange-study`) comparing three arms on equal budgets
  (350,100 scored records per seed, 20 pre-declared seeds): no exchange, a
  neighbour-only ring that sends topology-diverse Pareto members, and the
  global-champion broadcast the fleet uses today as the control. Both verdicts
  are **no benefit** against the broadcast. The ring keeps the islands diverse
  (inter-island distance 0.42 against 0.004) and its mean held-out error is
  lower, but the interval spans zero. An earlier run, which left unmutated
  clones among the fills, called both **worse** and is superseded. The artefact
  now records `dirty` and `sourceSha256` beside `commit`, the command refuses a
  dirty `scripts/`/`src/` unless `--allow-dirty`, and each run counts the
  evaluations spent re-scoring content its island already held. No default and
  nothing under `src/` changed. See
  [`docs/evidence/island-exchange-4159.md`](./docs/evidence/island-exchange-4159.md).
- **Issue #3910:** an opt-in `deno task exchange-patch-study` measures an island
  exchange as a UUID-keyed patch, as the bytes a git fetch delivers to a
  receiver holding the base and as the whole creature, on 20 real promotions of
  the cluster champion. Git's delta is estimated to be about as small as the
  patch (one fetch observed, 19 estimated), so patch transport is not adopted
  and seed reconstruction is not reachable. Nothing under `src/` changes and no
  default changes. See
  [the evidence page](docs/evidence/exchange-patch-3910.md).
- **Issue #4157:** an opt-in study, `deno task census-restart-study`, compares
  restarting on an offspring census (Good–Turing unseen estimate over species
  and quantised-genome identities) against restarting on a score plateau, with a
  no-restart control and an identical partial reseed. The result is
  **negative**: no arm meets the benefit criterion, none is harm, and the census
  fires earlier without beating stagnation. Nothing under `src/` changes. See
  [`docs/evidence/census-restart-4157.md`](./docs/evidence/census-restart-4157.md).

- **Issue #4162:** opt-in `deno task topology-weight-luck-study` compares each
  new forward edge under eight fixed weight draws with eight matched Float32
  weight-only nudges. Result: the primary median-paired versus best-draw test is
  no-benefit (holdout precision +0.175, 95% CI [-0.0088, 0.381]). Nothing in
  `src/` calls it. The paper's method is now pinned on the evidence page from
  the authors' LaTeX source; the harness adapts it (eight weight draws, not the
  paper's K ≥ 25) rather than reproducing it. See
  [the evidence page](docs/evidence/topology-weight-luck-4162.md).
- **Issue #4161:** opt-in `deno task budget-conditioned-study` compares one
  genome selected at several connection budgets and expressed by an evolved
  priority gene against independent per-budget searches and a magnitude-pruned
  full-size network. Result: negative. On the unseen budgets the conditioned
  genome is harmful against independent searches, so no genome format or default
  changes; see [the evidence page](docs/evidence/budget-conditioned-4161.md).

- **Issue #4160:** opt-in `deno task connectivity-prior-study` compares sparse,
  input-reachable initial topologies against the current fully connected one.
  Result: no cell beat the control and the calibration-chosen cell was harmful,
  so no prior was added. Self-loops were tested on the recurrent execution path
  as a paired with/without comparison and showed no benefit; see
  [the evidence page](docs/evidence/connectivity-prior-4160.md).
- **Issue #4155:** an opt-in `deno task lineage-targeting-study` harness that
  compares ordinary mutation with lineage-informed and stratum-targeted
  offspring at an equal record budget. The 30-seed result is no benefit: every
  confidence interval spans zero and behavioural diversity falls. Nothing in
  `src/` calls it. See
  [docs/evidence/lineage-targeting-4155.md](docs/evidence/lineage-targeting-4155.md).
- **Issue #4126:** a run whose `evolveDir()` has returned can hang after a
  quarantined worker that `Worker.terminate()` cannot stop (a thread blocked in
  native code). The teardown now warns
  `teardown: N worker(s) could not be stopped` for those workers. A new option,
  `exitOnUnreclaimableWorkers` (`boolean`, default `false`), makes the library
  call `Deno.exit()` 10 s after teardown, preserving `Deno.exitCode`, when
  `evolveDir` returns or throws with such a worker still running (quarantined or
  terminated with a task still unanswered, whether cancelled or not, or detached
  because `terminate()` threw or outlived the teardown budget). It is opt-in
  because a library does not exit its host unasked. It takes effect in
  `evolveDir` only and is accepted with no effect in `evolveEnv` or `evolveRL`
  today. See
  [`docs/troubleshooting/PROCESS_DOES_NOT_EXIT.md`](./docs/troubleshooting/PROCESS_DOES_NOT_EXIT.md).
- **Issue #4096:** The event-loop watchdog (Issue #4066) now has a main-thread
  heartbeat. The main thread writes the epoch-ms of its latest timer tick into a
  `SharedArrayBuffer` every `heartbeatIntervalMS` (default
  `DEFAULT_HEARTBEAT_INTERVAL_MS`, 1000 ms; an option on `armEventLoopWatchdog`)
  and once at arm. The timer is unreferenced and `disarm()` clears it. At breach
  the Worker reads the heartbeat and appends
  `lastHeartbeatAgeMs=<n> inFlightPhase=<phase> heartbeatIntervalMS=<n>` to the
  end of the breach line. The existing text is unchanged and still a prefix.
  `inFlightPhase` is the phase the main thread most recently entered, one of
  `EVENT_LOOP_WATCHDOG_PHASES`. An age far above `heartbeatIntervalMS` means the
  main event loop was blocked for about that long; an age of roughly one
  interval or less means it was alive and the run was merely over budget. See
  [`docs/TIMEOUTS.md`](./docs/TIMEOUTS.md) for how to read a breach line.
- **Issue #4096:** The main thread now also logs a non-fatal stall line when a
  heartbeat tick is late by `stallReportMS` or more (default
  `DEFAULT_STALL_REPORT_MS`, 10 s; an option on `armEventLoopWatchdog`). The
  line reads
  `[Neat] main loop stalled for <ms>ms (heartbeat every <n>ms) at generation <n|unknown>; phase at last heartbeat: <phase>, phase now: <phase>`.
  It does not kill the process. It shows a main-loop block that stayed under the
  deadline, and the phase at the last heartbeat and the phase now. The check
  uses the wall clock, so a clock step can produce a false line. See
  [`docs/TIMEOUTS.md`](./docs/TIMEOUTS.md).
- **Issue #3934:** The training-gain log, and what it measured. Jin (2011) §5
  asks who should receive local search — per-generation backpropagation is a
  large fixed cost per individual, and `selectTrainingCandidates` had always
  answered "who is currently best?" without anything ever checking whether that
  predicts "who will gain most from a gradient step?". A new opt-in log
  (`trainingGainLog`, `enabled: false` by default — nothing is constructed and
  no disk is touched) records one line per real training event: the pre-training
  descriptor, the rank the rule selected at, the scores and errors either side
  of the step, the wall-clock, and the outcome. **No selection behaviour
  changes.** Measured over 10,546 real gradient steps
  ([`docs/evidence/memetic-gain-3934.md`](./docs/evidence/memetic-gain-3934.md)):
  score rank does order realised gain in the predicted direction and far too
  weakly to act on (ρ = 0.104 over the 6,777 unbiased events, below the
  pre-registered 0.2 floor), and judged on final exact score at the same seed
  the current rule and a random baseline are indistinguishable — which arm is
  ahead flips between runs of the identical configuration. **Stage 2 (a gain
  predictor) is therefore a documented no-go**, recorded on #3919. The finding
  worth acting on is one rung up: because a creature is trained at most once per
  run (#3553) and a refused slot is lost rather than reallocated, a rule that
  keeps choosing the head of the population keeps choosing creatures it has
  already trained — on the harness today's rule converted **50.3 %** of its
  offered slots into gradient steps against **90.4 %** for uniform selection,
  and 88.1 % of the steps it did take produced a creature worse than the one
  they trained. Both are harness-scale numbers the shipped log can now ask on a
  real run. See [`docs/TRAINING_GAIN_LOG.md`](./docs/TRAINING_GAIN_LOG.md).

- **Issue #3935:** A cheap-problem benchmark harness for the surrogate
  techniques of the #3919 sweep (`deno task bench:cheap-problem`). Jin (2011) §6
  grades surrogate techniques on analytic test functions because the "expensive"
  objective can be called for **every** point in the design space; nothing in
  the fleet had that test bed. The harness enumerates a small lattice
  exhaustively and reports four things the production corpus cannot answer:
  surrogate accuracy against complete ground truth (including where the _true_
  optimum sits in the model's ordering), multi-fidelity rank agreement over a
  record stride, a five-regime false-optimum study, and the acquisition path end
  to end. The false-optimum study is the one Issue #3933 needed: varying
  extrapolation and exploitation one at a time, **exploiting a fully covered
  model fires the drift monitor in 7 of 12 cases and the uniform control fires
  in 0 of 12** — the monitor has now been seen to fire where it should, and not
  where it should not. Alongside it, `test/surrogate/CheapProblemInvariants.ts`
  asserts the three GRQ-protecting safety properties in CI, where a 21 GiB
  corpus cannot go: an approximate score never reaching `previousFittest`, a
  screened-out creature never being exported, and a disabled policy producing
  bit-identical scores. No `src/` behaviour changes and nothing is added to the
  published package. Results are explicitly **not** transferable to production
  creature scores, and every generated report says so at the top and the bottom.
  See [`docs/CHEAP_PROBLEM_BENCHMARK.md`](./docs/CHEAP_PROBLEM_BENCHMARK.md).

- **Issue #3933:** The surrogate uncertainty guard. A surrogate does not merely
  make mistakes, it makes _consistent_ ones, and an evolutionary algorithm finds
  and exploits them — Jin (2011) §4–§5's **false optimum**, which looks like a
  healthy fitness trace because the trace is drawn from the model. The
  `"surrogate"` screen now carries the four things that make that visible: every
  prediction arrives with a **mandatory** uncertainty or is a **refusal** (there
  is no nullable path); exact evaluations are allocated by an acquisition rule —
  expected improvement or a confidence bound — with an **enforced and asserted
  floor** on the share spent where the model is least sure, instead of by
  predicted rank; a candidate whose descriptor falls outside the region the
  evaluation archive covers is refused a prediction and routed to an exact
  evaluation; and a scale-free **signed-bias** monitor disables the surrogate
  path for the rest of the run when the residuals stop being symmetric. On by
  default wherever the screen runs (`preSelection.uncertainty`), and
  [`docs/SURROGATE_UNCERTAINTY.md`](./docs/SURROGATE_UNCERTAINTY.md) states that
  the surrogate path must not run in production without it. Measured over 120
  generations and 3 seeds
  ([`docs/evidence/surrogate-uncertainty-3933.md`](./docs/evidence/surrogate-uncertainty-3933.md)):
  reserving a quarter of the allocation for uncertainty did not collapse the
  endpoint on that objective, and the monitor disabled the surrogate path on one
  of the three runs.

- **Issue #3974:** Depth-aware squash bias. `ModSquash` can now down-weight
  activations that block the gradient over a region of their input space when
  the neuron it is re-squashing sits inside a long single-file run, where a zero
  derivative has no depth-parallel route around it. Two new options, both
  defaulting to the current behaviour: `deepChainSquashBias` (`0`, which draws
  no randomness and runs no extra topology scan, so the operator is
  bit-identical to the previous build on a fixed seed) and `deepChainMinLength`
  (`4`, sharing #3973's run definition). It biases rather than bans — a blocking
  proposal is re-drawn once and a second one stands — and never rewrites an
  existing neuron. What counts as blocking is measured from each activation's
  own `derivative()` (`src/methods/activations/GradientBlocking.ts`) rather than
  listed. Step 1 of the issue is recorded too: #2457's
  `SquashEffectivenessTracker` buckets by `layer × fan-in` and cannot express
  chain membership at all, so it could not be tuned into doing this job. Ships
  **disabled**: aimed at the run, the bias cuts blocking proposals from 5.8% to
  1.3%, but the run's own zero-gradient fraction does not fall, because a single
  surviving blocking member zeroes everything upstream of it — see
  `docs/config/MUTATION_ADAPTATION.md`.

- **Issue #3973:** Targeted skip connections. A new `ADD_SKIP_CONN` operator
  (`src/mutate/AddSkipConnection.ts`) proposes a bypass synapse around a deep
  serial run of neurons — the ResNet construction `x + F(x)`, with the existing
  run playing `F` — instead of leaving that bypass to chance. Two new options,
  both defaulting to the current behaviour: `skipConnectionRate` (`0`, which
  keeps the operator out of the mix and consumes no randomness) and
  `skipMinRunLength` (`4`). Run detection reuses #3972's `findSerialChains`, and
  the new synapse is initialised at #3970's `structuralWeightScale`. Measured on
  `test/data/grq-23-forests-constants.json`: the 28-neuron tail's entry neuron
  goes from an exactly-zero gradient on 100% of samples to 40.6%, where a
  uniformly drawn `AddConnection` at the same weight scale leaves it at 100%. No
  score claim is made — the dataset-error ordering flips between seeds, which is
  why the operator ships disabled. See
  [Mutation adaptation → targeted skip connections](./docs/config/MUTATION_ADAPTATION.md#-targeted-skip-connections).
- **Issue #3971:** Per-operator mutation outcome telemetry. Every operator in
  `src/mutate/` now reports, per generation, how often it was proposed, changed
  nothing, was applied, was rolled back, reached `Fitness.calculate()`, and
  survived selection — together with the score-delta distribution
  (min/median/max, never a mean), the depth bucket of each structural site
  (joined with the accept/reject outcome), and the evaluation time it consumed.
  Always on; it rides the existing `generation_complete` event as
  `mutationOperators` and the verbose `[MutationOps]` log line rather than a new
  output channel. The aggregate Metropolis-Hastings totals reconcile exactly
  with `MCMCDiagnostics`. See
  [`docs/MUTATION_OPERATOR_TELEMETRY.md`](./docs/MUTATION_OPERATOR_TELEMETRY.md).
- **Issue #3970:** Identity-initialised structural mutation. Two new options,
  both defaulting to the current behaviour: `structuralWeightScale` scales the
  **outward** synapse of `AddNeuron` and `AddConnection` on the main mutation
  path, so new structure can be born as a near-no-op (`x + εF(x)`) instead of a
  ±0.5 kick into a tuned neuron; `structuralNewbornGraceRounds` keeps a freshly
  inserted neuron out of the `compactUnused` candidate set for N compaction
  passes, so a near-identity newborn is not deleted before the gradient step
  that gives it a job. `structuralWeightScale: 1` and
  `structuralNewbornGraceRounds: 0` are bit-identical to the previous build on a
  fixed seed.

- **Issue #3827 (follow-up):** The squash-substitution gate is now part of the
  public API — `squashSubstitutionBlockedReason`, `canAdoptSquash` and
  `STRUCTURALLY_CONSTRAINED_SQUASHES` are exported from `mod.ts`, not only from
  the internal Intelligent Design barrel. An application that applies its own
  squash substitution (keyed by neuron uuid, because the integer id is not
  stable across generations) could not reach the copy applied inside
  `makeModifiedCreature*`, so it kept rebuilding `IF` neurons without a
  `condition` or with fewer than three inward connections — creatures this
  library's own validator refuses. One rule, exported once.

- **Issue #3909:** New `mcmc.mcmcAdvantageMode: "rankShaped"` — rank-based
  fitness shaping ([Salimans et al. 2017](https://arxiv.org/abs/1703.03864)) for
  the MCMC acceptance test and parent selection. The M-H test compares the
  proposal's **rank among recent worsening proposals** instead of its raw
  magnitude, so the temperature is measured in quantile units and means the same
  thing whatever the corpus, the cost function or the population's convergence
  does; parent selection uses centred ranks in place of the GRPO z-score. The
  authoritative scorer verdict is deliberately not rank-shaped. Off by default
  (`"absolute"`). New `mcmc.rankShapingWindow` (default 128) sizes the run-wide
  ranking cohort. `bench/MCMCAdvantageConvergence.ts` measures all three modes
  and sweeps the objective's scale.

- **Issue #3808:** Compaction now merges redundant constant neurons. IF-squash
  tree generation left one `type:"constant"` neuron per branch, each with its
  own bias (277 of them, 263 distinct biases, in the worst production creature),
  because the constant fold cannot absorb a producer feeding an aggregate
  consumer. The new safe pass (`src/compact/ConstantMerge.ts`) re-points them at
  up to three canonical bias-1 constants with the fleet-wide well-known UUIDs
  `constant-0` … `constant-2`, moving each bias onto the outgoing weight
  (`b × w` → `1 × w·b`). The rewrite is exact — identical error — while the
  score improves as the redundant neurons are removed. Frozen constants,
  consumers and synapses are untouched.

- **Issue #3797:** New `squashBudget.fixedOutputSquash` option — pins every
  output neuron to one activation (e.g. `"TANH"` for a -1..1 bounded target).
  Output neurons are seeded with the pin, `MOD_SQUASH` and every other squash
  rewrite skip them, and an imported seed carrying a different output squash is
  normalised with a single `🔒 [loadFrom]` warning instead of silently
  diverging. Hidden neurons are unaffected, unknown names fail loud at
  configuration time, and leaving it unset keeps today's behaviour exactly.

- **Issue #3796:** New `squashBudget.squashWeights` option — a **soft** bias on
  squash selection (`{"IF": 10, "MINIMUM": 10, "MAXIMUM": 10, "*": 1}`).
  `Activations.pickRandomSquash` samples proportionally to the weights, `"*"`
  supplies the default weight for unlisted squashes and `0` excludes, so a team
  can strongly prefer a few activations without hard-excluding the rest. Weights
  apply within `allowedSquashes` when both are set; an absent or empty map keeps
  the existing behaviour exactly. Invalid budgets fail loud at config time.

- **Issue #3779:** New `skipTrainingAfterPopulationNoProgress` option — a
  run-level gate that stops dispatching training once the **whole population**
  has produced N consecutive no-progress outcomes (default `0`, opt-in). The
  per-creature `skipTrainingAfterConsecutiveRegressions` guard rarely trips,
  because a creature is trained at most once per run (#3553). One dispatch is
  still let through every 20 skips so a recovered population reopens the gate.
  Every skip now emits a `training_skipped` event, and every `evolve*` result
  carries `trainingOutcomes` (`improvements`, `regressions`, `noChange`,
  `skipped`, `regressionRate`) so a run-end summary can report skips without
  `verbose`.

### Removed

- **Issue #4241 (breaking):** `trainDir` and `trainDirAsync` now run only on the
  native `libneat_ai_backpropagation` (FFI). The TypeScript / WASM training
  loop, the spawned `neat_ai_backpropagation` CLI and the `trainDir`
  predictive-coding path are no longer reachable from them.
  - A request the native trainer cannot take now throws a `RustTrainDirError`
    (exported from `mod.ts`) whose `reason` names it, before the creature is
    touched: `PREDICTIVE_CODING`, `COST` (a cost other than `MSE`, `MAE`, `RMSE`
    or GRQ's `CostFX`, custom costs included, or one of those on a library too
    old to measure it), `DROPOUT`, `MUON`, `RECURRENT` (a creature that is not
    forward-only) and `FEEDBACK_LOOP`. Each used to fall back to the TypeScript
    loop. This replaces the `ConfigurationError` reason
    `UNSUPPORTED_BY_NATIVE_TRAINER` added earlier in this release, which is
    gone.
  - A request whose `hardDeadlineTS` has already passed goes to the trainer like
    any other, and a deadline-capable trainer returns at once with the weights
    unchanged, so a routine end-of-run timeout is not a worker error.
  - A host without the library (or a process without `--allow-ffi`) throws
    `RustTrainDirError` with reason `LIBRARY_MISSING`, naming
    `NEAT_AI_BACKPROP_LIB_PATH` and the build command.
  - `NEAT_AI_BACKPROP_ENABLED`, `NEAT_AI_BACKPROP_REQUIRE_FFI` and
    `NEAT_AI_BACKPROP_BINARY_PATH` are gone and now ignored. Setting
    `NEAT_AI_BACKPROP_ENABLED=0` no longer selects the TypeScript loop.
  - `evolveDir` no longer falls back to in-process (direct) workers when a
    worker fails to initialise; the slot is retired.
  - `quality.sh --next` is removed (it exits 1 naming this issue): every test
    run needs the library. The coverage workflow builds it from a pinned
    NEAT-AI-Backpropagation commit.
  - `MAE`, `RMSE` and GRQ's `CostFX` are measured by the native trainer: the
    cost goes to the library in the request's `cost` field (MSE, the default,
    sends none), and a library that does not advertise the cost in its `cost`
    capability is refused rather than left to measure MSE. The native `RMSE` is
    the square root of the mean squared error, not the mean of per-record RMSEs
    the TypeScript loop took. The gradient is the same for every cost; the cost
    picks what counts as better.
  - **Not removed yet:** the TypeScript `runTrainingLoop` / `TrainingEpoch` code
    and `trainWithPredictiveCoding`, which no `trainDir` path reaches now.
    Deleting them is Issue #4240.

- **Issue #3871 (stage 3 of #3861):** The TypeScript/WASM **fallback** for
  dataset scoring. A `rust_scorer` that is present and fails — exec failure,
  unparseable output, non-finite error, or an unreconcilable batch — now always
  throws a `ScorerStrictError` carrying the scorer's stderr verbatim. It used to
  degrade to the WASM engine and log a warning, which is how Issue #3810 kept an
  entirely dead native path reconciling to a green run.
  - `NEAT_AI_RUST_SCORER_STRICT=0` and `rustScorer: { strict: false }` selected
    that degrading path. Both are now **refused** with a `ConfigurationError`
    naming this issue rather than silently ignored; `=1` / `strict: true` stay
    accepted as no-ops. `RequiredRustScorerConfig.strict` is gone.
  - `EvolveResult.scorerUtilisation` loses `batchFallbackGenerations`,
    `nativeFallbackGenerations` and `nativeScoringFallback` (Issue #3866): with
    no degrading path left, none of them could ever be non-zero. The backend
    split (`batchScorerInvocations`, `creaturesBatchScored`,
    `creaturesPerCreatureScored`) is unchanged.
  - `quality.sh` loses the `--wasm-scorer` and `--test-both-scorers` comparison
    lanes; `rust_scorer` is a hard requirement of the test run (decision 5 of
    #3863). Passing either flag names the removal and exits 1.
  - **Not removed:** the eligibility refusals and the TypeScript dataset-scoring
    engine behind them. `CUSTOM_COST` is permanent (decision 2 of #3863) and
    `OUTPUT_RANGES` stays until the downstream FX migration lands (decision 3),
    so `evaluateDir`'s accumulator and the `Fitness` batch partition were
    **demoted, not deleted**. A missing or too-old binary also remains a
    graceful skip served by that engine.

### Changed

- **Issue #4119:** the native `trainDir` trainer (`neat_ai_backpropagation`) now
  receives the task's effective per-task deadline (the earlier of
  `hardDeadlineTS` and now + `trainingTimeOutMinutes`, computed once at training
  setup) as `deadlineEpochMs` (FFI) or `--deadline-epoch-ms` (CLI). NEAT-AI
  first probes the `deadline` capability v1 (`neat_backprop_capabilities()` /
  the `capabilities` subcommand) and sends the deadline only to an engine that
  advertises it. **Requires NEAT-AI-Backpropagation issue #214, crate 0.1.50 or
  later.** An engine without the capability (0.1.49 or earlier) runs exactly as
  before with no deadline field or flag, and NEAT-AI logs a warning, once per
  backend, that the native deadline is not enforced. The stuck-task watchdog
  (deadline plus 30 s grace) is then the only stop. A deadline-capable trainer
  stops within an epoch and returns OK with `timedOut: true` and the best
  creature found so far. A full-measure stop is scored normally and is not
  guaranteed to beat the incumbent. The `TrainingResult` from `trainDir` gains
  optional `timedOut` and `bestMeasure` (`full`, `partial` or `unmeasured`), set
  by the native path only. `error` is the trainer's best MSE only for a `full`
  measure. For `partial` or `unmeasured` NEAT-AI carries forward the creature's
  pre-training error (the `error` tag, or the `untrained-error` tag the worker
  dispatch sends instead), or uses `NaN` (a failed training result) when neither
  tag holds a finite number. A partial or unmeasured timeout with a usable
  carried error queues weights unscored for the next generation's fitness pass,
  skips `calculateScore`, fine-tune variants and regression-tracker updates, and
  closes the gain-log event as `trained` without scores. Once the deadline plus
  `TRAINING_TASK_WATCHDOG_GRACE_MS` has passed, finalisation warns and skips the
  remaining compaction stages (checked before each), returning no compacted
  copy. A deadline-capable backend that omits or mis-shapes the new fields is
  rejected with an error naming the field, with no silent TypeScript or WASM
  fallback. A capable CLI's result is read from `<output-dir>/result.json`. The
  `./quality.sh --next` preflight reports the capability. See
  [TIMEOUTS.md](./docs/TIMEOUTS.md#-the-native-trainer-and-the-per-task-deadline-issue-4119).
- **Issue #3976 — synapse removal moved to Rust/WASM.** The `SubConnection`
  mutation operator now calls NEAT-AI-core's `prune_synapse` through the new
  `src/wasm/WasmPruneSynapse.ts` bridge, and the superseded TypeScript rewrite
  in that operator is deleted — core owns the cut, the bias fold, the `IF`
  rewrites, the orphan cascade, canonicalisation and validation, with no runtime
  fallback. Candidate selection stays in TypeScript: which forward, in-focus
  synapse to remove is the operator's own policy, not a rewrite rule. Scope is
  the **forward** synapse: `SubSelfCon` and `SubBackCon`, which remove a
  self-loop or a feedback edge, keep their in-place TypeScript rewrite until
  they are migrated in turn.

  Two behavioural consequences are deliberate improvements. First, an `IF`
  neuron left short a role is now **rewritten** rather than the removal being
  refused: the old `#wouldBreakIfNeuron` guard declined any removal that would
  empty an `IF`'s condition, positive or negative role, which made that whole
  class of typed structure unreachable to the mutation operators. Core instead
  flattens an `IF` whose condition has gone to the branch that condition always
  took (an `IDENTITY` sum), or restores an emptied branch with a **zero-weight**
  support edge — both exact, computing the same number on every record. Second,
  a `memetic` record is now pruned entry-by-entry rather than dropped wholesale,
  so a survivor's fine-tuning history is kept. The identity of a synapse on the
  wire is the full `(fromUUID, toUUID, type)` triple (#3873), so removing one
  role of a pair that feeds two `IF` branches leaves the other role untouched.

- **Issue #3975 — hidden-neuron removal moved to Rust/WASM.** Discovery's
  `removeHarmfulNeuron` / `removeLowImpactNeuron` now call NEAT-AI-core's
  `prune_neuron` through the new `src/wasm/WasmPruneNeuron.ts` bridge, and the
  superseded TypeScript rewrite in those two paths is deleted — core owns the
  removal, the mean bias fold, the memetic prune, the cleanup cascade,
  canonicalisation and validation, with no runtime fallback. One exception is
  deliberate: when Discovery supplies its own variance-aware compensation
  payload (#1691), that measured remedy is applied in TypeScript _before_ the
  rewrite and core is then given no mean, so the fold is not applied twice. Two
  behavioural consequences are deliberate: a hidden neuron left with no inward
  edge is canonicalised to a **unity** constant with its fixed activation folded
  into the outgoing weight (previously a constant carrying the folded bias — the
  same number reaches the target either way), and a `memetic` record is now
  pruned entry-by-entry rather than dropped wholesale, so a survivor's
  fine-tuning history is kept. A **constant** neuron is support structure core
  protects from direct removal: such a candidate is refused and the creature is
  left unchanged, where it now disappears only as dead structure once nothing
  references it. Core also downgrades a surviving `IF` neuron to `IDENTITY` when
  a role went with the removal, rather than leaving a branch reading structure
  that no longer exists. `removeHarmfulNeuron` now refuses a non-finite
  `averageActivation` instead of folding it, because a `NaN` mean poisons every
  downstream bias; `removeLowImpactNeuron` is deliberately not symmetrical and
  proceeds with no mean, as a low-impact neuron has negligible downstream effect
  by definition. The pinned `neatCore.rev` advances to the revision carrying the
  `prune_neuron` WASM export.

  Scope is the single-neuron rewrite. The ordered multi-op
  `applyCoordinatedStructuralCandidate` plan and the `applyRemoveNeuron` replay
  remain TypeScript — a plan is only valid as a whole, so routing each op
  through a rewrite that canonicalises and validates would reject legal
  intermediate states. **Forward-synapse** removal followed in #3976.
  `applyRemoveNeuron` now also replays the rewrite core applies to _surviving_
  neurons, which a membership diff cannot see; without it a replayed removal
  left a hidden neuron with no inward edge for `fix()` to repair.

- **Issue #3870:** Recurrent (`forwardOnly: false`) creatures now join the
  directory-mode batch instead of being partitioned onto the per-creature worker
  path. NEAT-AI-scorer#579 threads each creature's own flag through the batch
  loop, so a mixed population costs one `rust_scorer` process rather than one
  plus N. The capability is **probed** once per binary — an older scorer that
  refuses recurrent batches keeps the previous partition, unchanged and without
  a failure. `feedbackLoop: true` recurrent creatures still refuse with
  `FEEDBACK_LOOP` and still score on the TypeScript path whatever the scorer
  version, because the native recurrent path resets network state per record.
  The per-generation `Batch scorer partition:` INFO line now reports
  `N forwardOnly batched, M recurrent batched, K per-creature`.

- **Issue #3864:** `NEAT_AI_RUST_SCORER_STRICT` now defaults to **on**. A
  genuine `rust_scorer` exec or parse failure throws a `ScorerStrictError`
  carrying the scorer's stderr verbatim instead of logging a warning, degrading
  to WASM scoring and reconciling to a green run — the failure mode that hid
  Issue #3810. Set `NEAT_AI_RUST_SCORER_STRICT=0` (or `strict: false`) to keep
  the degrading behaviour, for an operator who would rather a degraded run than
  a failed one. A missing or too-old binary is still a graceful skip in either
  mode, so contributors without `rust_scorer` installed are unaffected.

- **Issue #3873:** Synapses are keyed by `(from, to, type)`, so one source can
  feed both branches of an `IF` without an IDENTITY relay standing in as a
  second distinct source. An ordered pair may appear at most once per role, and
  **only an `IF` target** may carry more than one role from the same source —
  every other squash still has `(from, to)` uniqueness, because two roles there
  are exactly one synapse with the summed weight. Canonical sort order is the
  same triple (role rank from NEAT-AI-core's `SynapseType`). The wire format
  does not change; every previously valid creature stays valid. TypeScript
  `connect()` and `rust_scorer` now agree about `A→B positive` plus
  `A→B negative`. Pins NEAT-AI-core #577 (`validate_topology_typed`). Companion:
  NEAT-AI-core #577, NEAT-AI-scorer parity fixture, NEAT-AI-Forests graft
  cleanup.

### Fixed

- **GRQ #4472:** The post-loop teardown is now bounded, so "the loop ended on
  time" translates into "the run returned on time". Everything after the loop
  breaks — worker termination, the Issue #1509 replay drain, the champion
  restore and the `creatureStore` write — used to be unbounded: one unguarded
  `WorkerHandler.terminate()` throw skipped the drain, the restore **and** the
  write, and `DiscoveryReplayQueue.waitForCompletion()` only consults its cap
  _between_ replays, so a replay already in flight when the drain began could
  hold the run open forever. `evolveDir`, `evolveEnv` and `evolveRL` now share
  one teardown (`src/creature/BoundedEvolveTeardown.ts`) that persists the
  champion **first**, then terminates workers and drains the replay queue under
  an explicit per-step budget (default 5 s), detaching anything that will not
  stop and naming it in a single summary log line. New
  `DiscoveryReplayQueue.abandonInFlightReplay()` drops the queued replay and
  aborts the in-flight one without waiting. Uncapped runs keep the unbounded
  #1509 drain. Note the limit this does **not** remove: a worker wedged in a
  synchronous native / WASM call still prevents the Deno process from exiting
  naturally even after `terminate()` returns, so a caller that must guarantee
  its own exit has to call `Deno.exit()` — see
  [`docs/TIMEOUTS.md`](./docs/TIMEOUTS.md).

- **GRQ #4470:** `evolveDir` now ends at its own hard deadline
  (`timeoutMinutes + min(15, T)` grace) when a discovery or training child never
  settles. Two holes let a run outlive its cap until an external watchdog killed
  it mid-`evolve` — throwing away completed work. The cap was consulted only
  inside the over-run branch and the `completed` branch, so a generation that
  tripped neither went straight back into `evolve()` without ever checking it;
  and the `await neat.evolve()` itself was unbounded, so a generation wedged
  behind a silent child pinned the loop where no branch could be reached again.
  The cap is now checked at the top of every pass of the generation loop (the
  first generation stays exempt, so a run that starts past its cap still commits
  one population), and the generation itself is bounded by the new
  `awaitWithinHardDeadline` helper (`src/NEAT/HardDeadlineRace.ts`). Past the
  cap the wedged generation is abandoned, the evolved population is kept and
  written, `terminationReason` is `"hard-deadline"`, and control returns to the
  caller. The abandon log line now names what was abandoned — counts by kind and
  UUID suffixes — at the moment it happens, and `awaitInFlightTasks()` measures
  its remaining budget on the evolve loop's own clock.

- **Issue #3892:** The `analyzeParallel` GPU-guard test asserted the Rust
  variant name `GpuPermanent`, but Discovery serialises `DiscoveryErrorKind`
  with `rename_all = "snake_case"`, so the wire value has always been
  `gpu_permanent` — the assertion could never pass on a GPU-less worker with the
  library built. The guard now asserts the real wire contract, and `errorKind`
  is typed as `RustDiscoveryErrorKind` (mirroring Discovery's enum in
  `RUST_DISCOVERY_ERROR_KINDS`, with an `isRustDiscoveryErrorKind` guard)
  instead of a bare `string`, so a comparison against a Rust identifier is now a
  type error rather than a test that fails only on a GPU-less host.

- **Issue #3886:** `./quality.sh` is green again on any machine with a built
  NEAT-AI-Discovery library. The `analyzeParallel` GPU-guard stub described
  itself as structurally valid but omitted the creature's `input` / `output`
  widths behind an `as` cast, and Discovery's `CreatureJson` requires both — so
  the payload was rejected with `missing field 'input'` /
  `errorKind: "data_validation"` before GPU availability could be classified.
  The widths are back and the stub is type-annotated rather than cast. The
  production payload was never affected (`creatureToRustFormat()` always emits
  both widths) and there is no `{ input: … }` envelope on the wire; a new
  FFI-mocked test pins that flat shape so the contract is checked in CI, where
  no Discovery library exists.

- **Issue #3883:** `./quality.sh` is green again on any machine with a current
  `rust_scorer`. `test/score/RustScorerDatasetParity.ts` still carried the RMSE
  `KNOWN_DIVERGENCES` entry from Issue #3853, and those entries are asserted to
  _still_ disagree — so once both engines were fixed the guard fired exactly as
  designed. Removing the entry puts RMSE back under the ordinary
  `PARITY_REL_TOLERANCE` assertions on both topology styles, where the engines
  now agree to 1e-9 relative. The failure never reached CI because
  `resolveRustScorerBinary()` finds no binary there and the whole live lane is
  skipped.

- **Issue #3880:** `IF.fix` no longer hands a source a role it already carries,
  and no longer leaves a `(from, to)` run out of ascending role order. The pass
  types an untyped inward synapse by writing `synapse.type` in place, which both
  repeated a `(from, to, type)` triple the source already held and moved that
  row within its canonically-sorted run — the
  `duplicate synapse
  input-1216 -> …-if0` and
  `synapses not sorted … type: condition last type:
  negative` pairs the GRQ
  fleet saw on 6.6.42, from one rewrite. Assignment now prefers a role the
  source still has free; where none is, the row is summed into the row it would
  duplicate (an untyped row into an `IF` already fed the positive branch, so the
  sum is exact). The producer restores the canonical order and sums any
  duplicate before it returns (`src/architecture/CoalesceInwardSynapses.ts`), so
  the next stage never sees either — one such creature reaching the native
  scorer failed the whole batch.

- **Issue #3873 follow-up:** Leaving `IF` (via `MOD_SQUASH` / `neuron.fix()`, or
  `IF.fix` when it cannot keep the three roles) now coalesces a shared source's
  roles into one untyped synapse. Stripping `type` without merging turned a
  legal `(from, to, positive)` plus `(from, to, negative)` pair into an exact
  duplicate, which is what `evolve_SIN_function` reported as
  `duplicate synapse … -> output-0`.

- **Issue #3854:** Dataset scoring no longer off-loads to the native
  `rust_scorer` in cases it cannot reproduce. A single predicate
  (`src/score/NativeDatasetScoringEligibility.ts`) now owns the decision for
  both the per-creature (`evaluateDir`) and the once-per-generation batch
  (`Fitness.calculate`) call sites, and refuses three previously silent
  divergences: **`outputRanges`** — the quadratic out-of-range penalty (Issue
  #1620) has no native equivalent and was dropped entirely whenever the scorer
  was enabled; **`feedbackLoop` on a recurrent creature** — the native recurrent
  path resets network state per record, i.e. `feedbackLoop: false` semantics;
  and **a configured `customCost` module** on the batch path — `costName` keeps
  its `"MSE"` default in that case (Issue #3776), so the batch scorer was handed
  `--cost MSE` while the workers evaluated the user's cost, breaking the
  documented "custom costs are never off-loaded" promise. New
  `test/score/RustScorerDatasetParity.ts` runs the real binary against the
  TypeScript path over the same dataset for all seven built-in costs × two
  topology styles — the first test anywhere that compares the two engines'
  actual numbers. Its `KNOWN_DIVERGENCES` map records any cost the two engines
  are known to disagree on and asserts each entry still reproduces, so an entry
  cannot go stale (Issue #3883); the map is empty today, meaning every built-in
  cost — RMSE included — is covered by the ordinary parity assertions.

- **Issue #3853:** `RMSE` scoring is now the root of the mean squared error on
  both engines. `evaluateDir` accumulated `RMSE.calculate` per record and
  divided by the record count, reporting `mean(sqrt(e))`, while the native
  `rust_scorer` roots the shared MSE sum once at finalisation and reports
  `sqrt(mean(e))` — so the number a caller got depended on whether
  `NEAT_AI_RUST_SCORER_ENABLED` was set. The TypeScript path now accumulates
  MSE's squared-error sum and roots once at finalisation
  (`src/costs/CostAggregation.ts`), which also lets RMSE ride MSE's fused WASM
  batch kernel. Output-range penalties are accumulated separately and added in
  error units after the root, unchanged for every mean-style cost.
  **Consumer-visible:** reported RMSE magnitudes rise on the TypeScript path
  (the two aggregations differ by a few percent on real data), so GRQ scores
  computed with `costName: "RMSE"` will move. New
  `test/score/RustScorerLiveCostParity.ts` runs the real `rust_scorer` binary
  against `evaluateDir` over one dataset for all seven built-in costs on
  forward-only and recurrent creatures, so a future divergence fails a test
  instead of hiding.

- **Issue #3851:** The Creature Factory no longer emits an `IF` hidden neuron
  without its `condition` / `positive` / `negative` role edges. When
  `hiddenSquash` selects `IF` (e.g. a caller's activation allow-list forces it),
  `creatureForProblem` / `creatureForDataset` now wire the roles themselves — a
  deterministic round-robin over each neuron's inward synapses ordered by source
  — so the seed passes `validate()` with no repair pass. A seed too narrow to
  carry `IF` (fewer than three sources per neuron) throws a `TopologyError`
  (`reason: "INVALID_SQUASH"`) naming the squash and the spec field that chose
  it, instead of emitting a node that only survives because a downstream `fix()`
  invents its wiring.

- **GRQ #4241:** A failed discovery temp-dir removal is no longer reported as a
  clean cleanup. `DiscoverStructureBase.cleanUp()` swallowed the removal error
  into one warn line and resolved, so
  `Failed to cleanup discovery temp dir:
  Directory not empty (os error 66)`
  was followed immediately by `Discovery <id> cleanup complete.` and the leaked
  directories accumulated under `.discovery/` until the host ran out of disk.
  The removal now lives in `src/discovery/DiscoveryTempDirRemoval.ts`: it
  retries the recursive remove (the failure is a race with a writer still
  creating files), positively confirms the directory is gone, and otherwise
  throws an error naming the leftover entries so the writer can be found.
  `DataRecorder.runCleanup()` logs
  `❌ CRITICAL: … cleanup failed - potential resource leak` on both the awaited
  and the fire-and-forget path and never logs a completion line for a cleanup
  that failed.

- **Issue #3844:** `restoreSource` no longer hands back a creature whose
  `memetic` record names structure the creature does not have. The restore is a
  structural change — it re-adds synapses the record names but the live creature
  had lost — and the whole record rides along onto the restored creature. Its
  two restore loops bail out the moment a _top-level_ key fails to resolve, but
  nothing checked `ancestry[]`, and `memeticUpdate` propagates that subtree to
  offspring by reference without ever touching it, so an ancestor snapshot
  routinely outlives the neurons it was keyed to. A stale key of that kind is
  not harmless: a runtime integer is copied through import as "already a numeric
  key" and written to the wire verbatim, where the Rust reader fails loud on a
  neuron uuid the creature does not carry. `restoreSource` now runs the existing
  `pruneOrphanMemeticReferences` helper over the restored creature, dropping
  only the keys that resolve to nothing — ancestry included — and keeping the
  surviving neurons' fine-tuning deltas, which is the history the function
  exists to carry forward.

- **Issue #3840:** The "exact, behaviour-preserving" structural passes no longer
  lower a creature's score, and the guarantee is enforced rather than asserted
  in a doc comment. On a grafted `IF` forest — decision-tree patches whose
  thresholds and leaf values ride as weights on three bias-1 constants shared
  across every patch — `compactCreature` cost 0.0244 of score, `simplify` cost
  0.0422 and a `removeLowImpactNeuron` advertised at `impact: 0.00%` cost
  0.1676. Five defects: the compaction chain fold dropped the `IF` role
  (`condition`/`positive`/`negative`) from the merged synapse, so `fix()`
  re-invented it at random; the same fold was inexact even without `IF` — it
  folded `LOGISTIC` relays (not an identity: a two-LOGISTIC chain moved from
  0.512 to 0.211) and wrote the removed neuron's bias back onto the neuron it
  was about to delete, dropping the `w_out · b` term; `Simplify.removeKnownSign`
  spliced out an `ABSOLUTE`/`ReLU` neuron feeding an `IF` condition and the
  bypass edge carried no role; discovery removal deleted a shared bias-1
  constant that a contribution-based impact metric reads as 0.00% while it backs
  the routing of every grafted node; and `CreatureUtil.getTopologyHash` omitted
  the synapse role, so two creatures differing only in which branch an edge
  feeds shared a WASM compilation-cache entry and the second was activated with
  the first's routing. Each fold is now role-aware, the topology hash includes
  the role (appended only when present, so creatures with no typed synapse hash
  unchanged), and `buildSafeCompact`, `simplify` and the discovery removals
  verify behaviour over a deterministic probe matrix (`BehaviourGuard`) — gated
  on the creature carrying role-typed `IF` edges, so nothing else pays an
  activation — rejecting the candidate and logging the pass, creature and
  deviation when behaviour moved. **Behaviour change for creatures without
  `IF`:** `LOGISTIC → LOGISTIC` single-in/single-out chains are no longer folded
  (they were folded incorrectly), and an `IDENTITY` chain fold now moves the
  removed neuron's bias onto the consumer instead of dropping it.

- **Issue #3823:** The over-run finish-up path no longer spins, flooding the log
  with `Waiting for additional generation`. `additionalGenerationCount` ("do at
  least one more loop") was only decremented by `evolve()`, but the over-run
  guard added in #3795 stops starting generations and re-enters `finishUp()`
  directly — so the counter never cleared, `awaitInFlightTasks()` returned
  immediately (nothing was in flight) and the loop ran flat out until the hard
  deadline, up to the full 15-minute grace window. `finishUp()` now drains the
  counter in its wait branch (as the neighbouring `cleanUpDelayCount` branch
  already did), and the over-run stop clears it outright.

- **GRQ #4238:** The `[WasmWorkerInit]` timeout diagnostic no longer bills the
  parent's own stall to the child. `handshakeMs` was a raw elapsed-time read
  taken inside the timeout callback, so a blocked parent event loop fired the
  timer late and the overshoot was reported as handshake time — a GRQ-13 run
  logged `handshakeMs=895250` against a 60s deadline. The window is now split
  into `handshakeMs` (capped at the deadline), `parentStallMs` (how late the
  callback fired), `loopBlockedMs` (longest block sampled _inside_ the window by
  a new parent watchdog) and `spawnToInitMs`. Because a blocked parent cannot
  receive the child's start heartbeat either, `heartbeat=none` is now only read
  as "the child never reached its entry point" when the parent stayed
  responsive; otherwise the line says the parent was blind. The init timeout and
  watchdog timers are also cleared when the init-error promise wins the race,
  which previously left the timeout pending.

- **Issue #3827:** An Intelligent Design squash substitution can no longer
  produce a creature this library's own validator refuses. A substitution
  changes only `squash`, so it cannot give a neuron the three inward connections
  — nor the `condition` / `positive` / `negative` synapse roles — that
  `CreatureValidate` demands of an `IF` neuron; handing `IF` to an ineligible
  neuron killed the ID worker on
  `ValidationError: 'IF' should have at least 3 inward connections
  was: 2`
  before it scored anything. The new
  `src/intelligentDesign/SquashSubstitutionEligibility.ts` gate makes
  `scanForSquashImprovements` skip those (neuron, squash) pairs with a logged
  reason and keep scanning, and `makeModifiedCreatureWithPrevious` /
  `makeModifiedCreature` refuse such a substitution outright. `IF` stays in the
  substitution table for the neurons that can carry it.

- **Issue #3779:** A training result inside the evaluate noise floor (the `🫥`
  outcome) no longer counts as an improvement, so it stops resetting the
  no-progress streaks.

- **Issue #3776:** Scheduled per-generation training now runs two epochs instead
  of one, so the training loop can revert an epoch that made the creature worse.
  A configured `customCost` now keeps the evolution-only `trainPerGen` default
  of `1` rather than inheriting the MSE-shaped ~20%-of-population default from
  the untouched `costName`.

### Changed

- **Issue #3803:** `creatureValidate` now calls NEAT-AI-core's
  `creature_validate` instead of running its own copy of the rules, so NEAT-AI
  and its sibling consumers read one set of validation rules rather than four
  ports of them. The exported signature, the `stats` return value and every
  thrown error class, `reason` and message are unchanged — the #3801 conformance
  corpus is replayed against the new path. What stays in TypeScript is the
  host-only half from #3802 (`neuron.validate()`, `neuron.index`,
  `neuron.creature`), marshalling, failure rehydration and the `DEBUG`
  diagnostics dump. There is **no fallback**: an unloadable bundle throws a
  `WasmError` carrying the loader's own failure, so a creature is never treated
  as valid because validation could not run.

- The vendored `wasm_activation/pkg` bundle advances from NEAT-AI-core `4db5b9b`
  (0.9.11) to `2ba8437` (0.10.1), picking up five upstream commits:
  - **GRQ #4261** (core #571) — creature weights now parse to the exact `f64`
    the JSON literal names, instead of the nearest value a lossy intermediate
    produced. This is the only change of the five with numeric reach into
    NEAT-AI.
  - **NEAT-AI #3812** (core #570) — the empty memetic weight array and the
    ancestry snapshot are pinned by test.
  - **GRQ #4257** (core #569) — `memetic.weights` parses and validates in both
    valid wire forms.
  - **Issue #555 / #562** (core #568) — `if_graft` emits creatures the shared
    validator accepts.
  - **NEAT-AI #3803** (core #567) — `creature_validate` accepts the runtime
    creature shape, so a host's defect reaches the rules.

  No NEAT-AI source change is required: the bundle is consumed through the
  existing WASM boundary and no exported signature moved.

- **GRQ #4141:** Training over-run is now enforced, not warn-only. When elapsed
  wall-clock exceeds `timeoutMinutes` by the configured factor (default `1`),
  the evolve loop stops starting new generations and finishes cleanly with the
  evolved population committed — well before GRQ's 3-hour wall-clock cap. The
  hard-deadline watchdog names an in-flight fitness stall _while it is
  happening_ and interrupts it; `abandoning 0 in-flight task(s)` after the fact
  is no longer the only signal. Discovery remaining budget honours
  `GRQ_TASK_DEADLINE_EPOCH` / `GRQ_TASK_MAX_SECONDS` when set; unset env is
  unchanged.
- **GRQ #4138:** `memory.nativeBudgetBytes` is forwarded into the Discovery
  `analyze_parallel` FFI budget (`maxAnalysisMemoryMb` / Rust `budget_mb`) and
  clamped to host-reported memory so a 5.47 GB budget on a 3.4 GB host cannot be
  trusted verbatim.

## [7.0.0] - 2026-08-26

### Removed

- **Issue #3874:** Retired three off-by-default experimental options that no
  consumer ever set — `crossValidation` (#1865), `dataFuzzing` (#1900) and
  `dataQuantisation` (#1901). Each was gated behind its own `enabled` flag and a
  fresh usage audit found zero adopters, so the default path was already
  byte-identical to the feature not existing. #1943 closed the same three as
  `NOT_PLANNED`. Removed the option surfaces (`NeatOptions`, its `CoerceNumeric`
  mirror, both `keyof` unions, the `NeatArguments` fields, the `TrainOptions`
  fields), the parsers (`parseCrossValidation`, `parseDataFuzzing`,
  `parseDataQuantisation` with their re-exports and
  `src/config/parsers/DataParsers.ts`), the config modules
  (`CrossValidationConfig.ts`, `DataFuzzingConfig.ts`,
  `DataQuantisationConfig.ts`), the implementations
  (`CrossValidationTrainer.ts`, `KFoldSplitter.ts`, `DataFuzzing.ts`,
  `DataQuantisation.ts`, `applyDataAugmentation` and `trainDirSingleFold`), the
  training gates in `Training.ts`, `TrainingSetup.ts`, `TrainingEpoch.ts`,
  `PredictiveCodingTrainer.ts`, `NeatScheduling.ts` and the three Rust-trainer
  skip reasons in `RustTrainDirBridge.ts`, plus the public docs. **Breaking for
  embedders:** `DataFuzzingConfig`, `RequiredDataFuzzingConfig` and
  `DEFAULT_DATA_FUZZING_CONFIG` are no longer exported from `mod.ts`, and
  setting any of the three keys is now a type error. No call-site change is
  expected — the default path is unchanged.

## [6.6.0] - 2026-08-16

### Added

- **Issue #3765:** Eligible `trainDir` prefers in-process Deno FFI
  (`libneat_ai_backpropagation`, sibling NEAT-AI-Backpropagation #84) over
  spawning the CLI. Resolve via `NEAT_AI_BACKPROP_LIB_PATH` or well-known
  `target/release` paths. CLI spawn remains a fallback when the cdylib is
  absent; `./quality.sh --next` sets `NEAT_AI_BACKPROP_REQUIRE_FFI=1` and fails
  if the library cannot load. Random `trainingSampleRate` and `traceStore` are
  forwarded (Backpropagation #77 / #78).

### Changed

- Document which `TrainOptions` the Rust `trainDir` path honours (FFI and CLI).
  `hardDeadlineTS` / `targetError` remain TypeScript-only until wired through
  the ABI.
- Merge Develop's 6.5.0 package-version floor and no-downgrade gate while
  retaining the FFI-first `trainDir` path.

## [6.5.0] - 2026-08-16

### Changed

- **Package version floor restored to 6.5.0** after a merge conflict briefly
  regressed `deno.json` below the earlier 6.4.0 line. A quality-gate test and
  the update-package-version workflow now refuse any PR whose version sits
  behind `origin/Develop`.

## [6.4.0] - 2026-08-15

### Changed

- Eligible `trainDir` now defaults to sibling `neat_ai_backpropagation`
  (production-scale creature + corpus slice: rust matched WASM quality and was
  ~10× faster). Set `NEAT_AI_BACKPROP_ENABLED=0` to force the TypeScript / WASM
  loop. `./quality.sh` without `--next` still sets `=0` so that path stays
  covered; `--next` sets `=1` and requires the binary.

### Removed

- On-Policy Distillation (`opd`), Knowledge Distillation
  (`KnowledgeDistillationStrategy`), and the Specialist Pipeline
  (`SpecialistPipeline` / `SpecialistConfig`). Default-off experiments that no
  public embedder wired into the score/hour path; removed to keep that path
  simple. Memetic `trainDir`, Discovery, and Muon remain. **Breaking for
  embedders:** those symbols and `NeatOptions.opd` are no longer exported.

### Added

- `./quality.sh` records in-flight `Deno.test` names under `.quality-in-flight`
  (override with `NEAT_AI_IN_FLIGHT_DIR`). `deno test --parallel` only prints a
  file when it finishes, so a jetsam SIGKILL used to leave evolution spam and no
  test name. Leftover files after the runner stops name the cases that were
  still running.
- **Issue #3741:** Eligible `trainDir` uses the Rust app
  (`neat_ai_backpropagation`) by default. Per-sample WASM `propagateTopological`
  remains for in-process callers. Options that are not backpropagation (custom
  cost, dropout, fuzzing, quantisation, Muon, predictive coding,
  cross-validation, recurrent / `feedbackLoop`) stay on the TypeScript loop —
  Rust is not called with those options. `trainingSampleRate` is forwarded as
  `--max-records`. A missing binary is an error when Rust is enabled. Override
  with `NEAT_AI_BACKPROP_BINARY_PATH`; apply step scale with
  `NEAT_AI_BACKPROP_STEP_SCALE` (default `0.01`). Set
  `NEAT_AI_BACKPROP_ENABLED=0` to force the TypeScript / WASM loop.
  `./quality.sh --next` builds the sibling binary and sets `=1`. The in-process
  `libneat_core` C ABI is a separate path
  (`./quality.sh --native-core-backprop`) and is not what `--next` enables.
- Coverage CI (`coverage.yaml`) is the PR test gate: the merge job fails the
  pull request when any shard reports test failures or crashes. `quality.yml`
  still does not run tests (fmt/lint/`deno check` only).
- **Issue #3422:** Every `evolve*` result now carries a run-level `statistics`
  block for throughput tuning, so the production run's `result.json` is
  self-contained enough to compare configurations across the fleet. It records
  the configured `populationSize` (plus the final actual size when adaptive
  population sizing is enabled), host `hardware` descriptors (CPU cores, total
  memory, host id), a JSON-safe echo of the caller's `requestedOptions` (see the
  #3427 note under Changed for how non-serialisable options are handled), and an
  `improvement` milestone summary — the generation / elapsed time / creatures
  scored at which the run reached 25/50/75/90% of its total score improvement
  (no per-generation series). New public type exports: `EvolveRunStatistics`,
  `HardwareDescriptor`, `OptionsEcho`, `ImprovementSummary`,
  `ImprovementMilestone`.
- **Issue #3412:** New `DatasetError` typed error (exported from the public
  barrel) makes a vanished training dataset fail loud and clear. When the
  dataset directory or a `.bin` file is deleted out from under a running
  discovery (files vanish mid-read), the dataset I/O boundaries now throw a
  `DatasetError` naming the missing file/directory (reasons `DIRECTORY_MISSING`,
  `FILE_MISSING`, `NO_DATA_FILES`) instead of letting the fault propagate into
  scoring and surface as a misleading
  `AssertionError: Error is not finite:
  Infinity`. The translation lives in
  `src/architecture/DatasetIO.ts` and is applied to every binary-dataset read
  path (`evaluateDir`, `dataFiles`, the training epoch loop, cross-validation,
  and k-fold splitting).
- **Issue #3175:** Benchmarks in `bench/` are now runnable via a single
  documented command. `deno.json` gains a `bench` task (`deno task bench`, full
  suite) and a `bench:smoke` task (fast subset), plus a `bench` config whose
  `include`/`exclude` widen `deno bench` discovery to the PascalCase
  `Deno.bench` files while skipping the standalone profiling harnesses. A new
  `.github/workflows/bench.yaml` runs the smoke pass in CI so benchmarks are
  actually executed. Verification confirmed the "Performance"-named files under
  `test/` (`FatherPerformance.ts`, `OffspringBreedPerformance.ts`,
  `DiscoveryPerformanceSummary.ts`, `PerformanceGuide.ts`, and the `test/bench/`
  harness tests) are genuine, fast correctness tests — their timing counterparts
  already live in `bench/` — so they remain in the unit suite with no coverage
  regression.
- **Issue #3053:** New `trainingTaskTimeoutMinutes` option caps the wall-clock
  budget of any **single** training task independent of the overall
  `timeoutMinutes` run budget (default `5`; `0` disables). Previously a task
  inherited the entire remaining run budget, so a stuck creature could burn
  10–13 minutes before timing out. The per-task budget is now
  `min(remainingRunMinutes, trainingTaskTimeoutMinutes)` and the worker-side
  loop evaluates the deadline on **every sample** (not only behind the 60s
  progress-log gate), so a task that exceeds its cap is abandoned promptly. An
  incremental Neat-level watchdog (`Neat.abandonStuckTrainingTasks()`) also
  abandons each task whose worker promise never settles individually once it
  overruns its own per-task deadline (plus a small grace), instead of clearing
  them all in one batch at the hard deadline. See
  [`docs/config/TRAINING.md`](./docs/config/TRAINING.md).

- **Issue #2932:** Optional novelty (behavioural-diversity) selection to escape
  deceptive landscapes. A new self-contained module
  (`src/NEAT/NoveltySearch.ts`) adds a per-creature behaviour descriptor
  (problem-supplied via a `behaviour` tag), a bounded novelty archive, a
  k-nearest-neighbour novelty score, and a configurable blend
  `score' = (1 - weight)·fitness + weight·novelty` used in parent-selection
  ranking. **OFF by default** (`novelty: { enabled: false }`), so existing
  behaviour and tests are unchanged. A deterministic deceptive-task benchmark
  (`bench/NoveltyDeceptiveEscape.ts`) and acceptance test show novelty escaping
  a local optimum in far fewer generations than fitness-only search. See
  [`docs/NOVELTY_SEARCH.md`](./docs/NOVELTY_SEARCH.md).

### Changed

- `./quality.sh` now runs the test suite with the Rust `rust_scorer` enabled by
  default. Pass `--wasm-scorer` for a comparison run on the legacy WASM scorer.
  The gate fails loud if `rust_scorer` cannot be resolved (no silent WASM
  fallback). Test runs force `NEAT_SCORER_GPU=off` so parallel `rust_scorer`
  processes do not create Metal/wgpu contexts (the default `--gpu auto` path
  OOMs the suite). `./quality.sh --wasm-scorer` forces native backprop off and
  sizes `DENO_JOBS` from host RAM and keeps an 8192 MB V8 heap (1 × 8192 MB on a
  24 GB laptop). Capping the heap at 4096 MB makes V8 abort evolve tests
  (`Ineffective mark-compacts near heap limit`, SIGTRAP 133) while RSS is still
  only ~5.7 GB. `./quality.sh --next` fails if `neat_ai_backpropagation` cannot
  be resolved; `./quality.sh --native-core-backprop` fails if `libneat_core`
  cannot be loaded.
- **Issue #3674:** `deno.json` now declares the `Apache-2.0` SPDX identifier and
  lists `LICENSE` in `publish.include`, so the published package carries its
  licence text and metadata explicitly instead of relying on whatever
  `deno publish` auto-includes.
- **Issue #3427:** The `requestedOptions` echo (Issue #3422) no longer records
  non-serialisable options with a `"[function]"` / `"[unserialisable]"` marker —
  such entries are now dropped entirely, since the markers carry no tuning value
  and are pure noise in every production snapshot. The one exception is
  `creatures`: instead of dropping the seed-creature array it is echoed as its
  **count** (a number, e.g. `"creatures": 12`; an empty seed array echoes as
  `0`), because seed size can matter when comparing runs. The
  `OPTION_FUNCTION_MARKER` / `OPTION_UNSERIALISABLE_MARKER` exports are removed.

### Fixed

- `NEAT_AI_BACKPROP_ENABLED` keeps default-on semantics for unrecognised values
  (`on`, `enabled`, …). Only an explicit off (`0` / `false` / `no`) forces the
  TypeScript / WASM `trainDir` loop; a stray affirmative no longer silently
  disables Rust training.
- `./quality.sh` native backprop opt-in is CLI-only (`--next`,
  `--native-core-backprop`). Leftover `NEAT_AI_BACKPROP_ENABLED=1` /
  `NEAT_AI_NATIVE_CORE_BACKPROP=1` exports no longer trigger a cargo build that
  the test suite then discarded by forcing both flags to `0`.
- `evaluateDir` honours a vanished file in a cached list when `rust_scorer` is
  enabled. The native binary scores the directory itself and was silently
  dropping missing paths that the WASM path reported as `DatasetError`
  `FILE_MISSING`. The file list is now checked on both backends before scoring.
- Nested `quality.sh` behaviour tests no longer inherit native backprop from
  leftover env; pass `--next` or `--native-core-backprop` to opt in.
- Worker evaluate failures no longer dump the creature and full request payload
  into `.diagnostics/` on every miss. That catch ran on operational errors
  (empty dataset, WASM trap, corrupt creature) across every worker retry and
  filled the directory with hundreds of thousands of `evaluate-*` files. The
  error is still logged and rethrown; producer-gate dumps (`offspring-` /
  `mutator-` compile traps) are unchanged.
- Training no longer treats ~1e-9 evaluate noise as a memetic regression.
  Fitness error (from `evaluateDir`) and the training loop's `bestError` can
  disagree at f32 ulp on small datasets; the old `train.error > fitnessError`
  test plus Issue #2382 skip-after-two-regressions then turned off training, so
  `evolve_AND_gate` could sit at error ~0.07 for tens of thousands of
  generations until `quality.sh --trace-leaks` jetsammed the host.
- `quality.sh` no longer defaults to four 8 GB `deno test` workers. It keeps the
  8 GB heap each evolve test needs and sizes `DENO_JOBS` from host RAM (12 GiB
  reserved for the OS/editor), so a 24 GB laptop is 1 × 8192 MB instead of a 32
  GB request that jetsams mid-suite. `--trace-leaks` is off by default on hosts
  with less than 32 GiB — it retains every allocation until each test ends,
  which jetsammed `evolve-MT` on a 24 GB Mac even with a single worker. Force it
  with `QUALITY_TRACE_LEAKS=1`. Per-iteration "training made the error worse"
  warnings are now logged on the first failure and every 100th afterwards, so a
  stuck 10 000-iteration train no longer floods the quality-gate log.
- **Issue #3541:** The WASM fallback is no longer used as a "fallback" for
  corrupt training data. A native scorer failure whose stderr identifies a
  malformed/truncated dataset (`Trailing N bytes (incomplete record)` and
  friends) is now classified by `src/score/ScorerFailureClassification.ts` and
  raised as a `DatasetError` with the new `CORRUPT_DATA` reason, preserving the
  scorer's own message and exit code — previously that diagnostic was demoted to
  a warning and the run died on the WASM re-read of the same bytes with a bare
  `AssertionError: Invalid number of bytes read`. Backend failures (missing
  binary, GPU init, process crash) still fall back to WASM unchanged, and
  `Fitness.calculate` no longer absorbs a data fault into its per-creature
  retry. Both dataset readers (`evaluateDir`, the training loop) now report the
  offending file, the bytes read, the record size, and the trailing byte count
  via `assertWholeRecordRead` (`src/architecture/DatasetIO.ts`).
- **Issue #3508:** The population can no longer exceed the configured
  `populationSize`. Each generation is assembled from several slices (elites,
  completed training / discovery results, fine-tuned creatures, bred offspring,
  CRISPR variants) but only the bred slice was budgeted, so several heavy-pool
  tasks completing in one generation grew the population — and the next
  generation's fitness queue — to several times the configured size (depth 48
  for `populationSize: 15` on a contended CI runner). The assembled population
  is now trimmed back to the effective population size by `trimPopulationToSize`
  (`src/NEAT/PopulationCap.ts`), dropping the weakest non-elite creatures and
  never an elite. See
  [`docs/config/POPULATION.md`](./docs/config/POPULATION.md).
- **Issue #3419 (recurrence of #3230):** WASM activation bundle loading is now
  cache-first, removing the runtime network dependency on process start. The
  loader previously let wasm-bindgen fetch
  `wasm_activation/pkg/wasm_activation_bg.wasm` from jsr.io on **every** start,
  so a transient DNS/network blip left the bundle unloaded and later crashed
  breeding uncaught in `WasmTopologyOps.validateTopology` → `requireWasm`. The
  bundle for a given version is immutable, so the network is only needed when
  the version changes. `initWasmActivation` now loads the bytes via
  `loadWasmBundleBytes` (`src/wasm/WasmBundleCache.ts`): a JSR (`https:`)
  install reads the bytes from a version-keyed on-disk cache with **no network**
  on a cache hit, and a cache miss fetches with **bounded exponential backoff**
  before erroring; the fetched bytes are persisted for the next start. Local
  (`file:`) checkouts are unchanged (direct read, no cache). Fail-loud is
  preserved: when the bytes genuinely cannot be obtained, the existing "requires
  the NEAT-AI-core WASM bundle" error still surfaces.
- **Issue #2871:** Evolution now always finalizes even when an optional training
  task never settles. Training is a best-effort phase, but the finish-up loop in
  `Neat.finishUp()` only bounded the wait for _discovery_ tasks — the _training_
  branch waited indefinitely, so an orphaned (never-resolving) training promise
  pinned `trainingInProgress` and the run spun until an external wall-clock cap
  killed it, discarding the whole compute window with no champion checkin. The
  training branch now uses the identical bounded-wait logic as discovery (the
  smaller of an iteration-derived and a wall-clock-derived generation cap; Issue
  #2432): once the budget is exhausted the stuck training task is abandoned and
  the run finalizes and checks in the best-so-far creature. The shared cap
  computation was extracted into `computeMaxWaitGenerations()`.
- **Issue #2831:** Carry over the higher generation count when breeding and
  loading creatures. The `currentGeneration` tag is now **monotonic** —
  `writeSeedWarmupProgressTags` never lowers an existing value. Previously the
  end-of-round tagging overwrote the fittest creature's generation with the
  local `Neat.currentGeneration` counter, so a cross-bred offspring that
  inherited a higher generation (`Math.max` of its parents) from another machine
  was reset to the lower local count. With ~1-minute generations and ~15-minute
  rounds, repeatedly losing the count meant a population evolving across
  machines never converged. Breeding already takes `Math.max` of both parents;
  the carryover now also survives the save/load and end-of-round write paths.

### Removed

- **Issue #3569:** Removed per-creature evolvable hyperparameters (#3505 audit,
  slice F). The feature (Issue #1863) was fully implemented and tested, but
  `hyperparameterEvolution.enabled` defaulted to `false` and no consumer ever
  turned it on, so `Mutator` never created a hyperparameter block, no creature
  ever carried a `hyperparameters` genome field, and the `Offspring` crossover
  and carry-through branches were both unreachable. Removed the 13-field option
  surface (`NeatOptions.hyperparameterEvolution`, its `CoerceNumeric` mirror,
  both `keyof` unions, the `NeatArguments` field, the `NeatConfig` wiring, and
  `parseHyperparameterEvolution` with its re-export), the `hyperparameters`
  genome field and its export/import/clone plumbing, the `hyperparameters` entry
  in `docs/snapshot-schema.json`, and the `hyperparameterEvolution` row from the
  `bench/EvolutionPaceLeverComparison.ts` lever matrix.
  `computeSpeciesDiversity` — the one live consumer of the removed module —
  moved to `src/NEAT/SpeciesDiversity.ts`; adaptive population sizing is
  unchanged. **Breaking for embedders:** `NeatOptions.hyperparameterEvolution`
  is now a `deno check` error, and `EvolvableHyperparameters`,
  `HyperparameterEvolutionConfig`, `RequiredEvolvableHyperparameters`,
  `RequiredHyperparameterEvolutionConfig`, `DEFAULT_EVOLVABLE_HYPERPARAMETERS`
  and `DEFAULT_HYPERPARAMETER_EVOLUTION_CONFIG` are no longer exported. Existing
  creature JSON that carries a `hyperparameters` field still loads — the field
  is ignored and dropped on the next export.
- **Issue #3568:** Removed the `specialist` option surface (#3505 audit, slice
  F). The key was declared on `NeatOptions`, parsed by `parseSpecialist` and
  stored on `NeatArguments`, but never read — neither `Neat` nor `NeatEvolution`
  ever constructed a `SpecialistPipeline` from it, so
  `specialist: { mode: "auto", … }` was inert at every value, not just at its
  `"off"` default. **The feature itself is unchanged:** `SpecialistPipeline`,
  `SpecialistConfig`, `RequiredSpecialistConfig`, `SpecialistMode` and
  `DEFAULT_SPECIALIST_CONFIG` are still exported, and the pipeline still takes
  its own `Partial<RequiredSpecialistConfig>` constructor argument. **Breaking
  for embedders that set it:** `NeatOptions.specialist` is now a `deno check`
  error, and `parseSpecialist` is no longer exported — construct
  `SpecialistPipeline` directly instead.
- **Issue #3554:** Retired the `dnaSharingMode` knob preset and
  `KnobTuningStrategy` (#3505 audit, slice A). No consumer set the option, and
  its `"default"` preset was defined to equal the per-knob defaults
  `createNeatConfig()` already applied, so the whole preset layer was inert;
  those defaults are now inline literals and are unchanged. The only non-default
  value, `"aggressive"`, measured **zero lift** in the #2496 bake-off.
  **Breaking for embedders that set it:** `dnaSharingMode` is now a `deno check`
  error, and `KnobTuningStrategy`, `KNOB_TUNING_TAG_NAME`,
  `readDnaSharingModeTag`, `getDnaSharingPreset`, `DEFAULT_DNA_SHARING_PRESET`,
  `AGGRESSIVE_DNA_SHARING_PRESET`, `DnaSharingMode` and `DnaSharingPresetValues`
  are no longer exported. Set `diversityBreedingRate`,
  `interSpeciesCrossoverThreshold`, `geneticCompatibilityThreshold` and
  `compatibilityGating.*` directly instead.
- **Issue #3552:** Removed the unused `maxConns` and `maximumNumberOfNodes`
  growth-cap options (#3505 audit, slice A). No consumer set either key and both
  defaulted to `Number.MAX_SAFE_INTEGER`, so the two `Mutator`
  mutation-candidate guards they fed were inert in every production run — the
  `ADD_CONN` guard could never fire and the `ADD_NODE` guard was always true.
  **Breaking for embedders that set them:** setting either key is now a
  `deno check` error, and there is no config cap on neuron or synapse count.
  `ADD_CONN` is still bounded by the structural `maxSynapses` ceiling, and
  `costOfGrowth` remains the lever for discouraging topology growth.
- **Issue #3556:** Removed the unused `discoveryReplayDiagnostics` option and
  the replay timing payload it gated (#3505 audit, slice B). No consumer set it
  and it defaulted to `false`, so every `performance.now()` site in
  `DiscoveryReplayRunner` short-circuited and `result.diagnostics` was never
  assigned. **Breaking for embedders that opted in:** the
  `DiscoveryReplayDiagnostics` type and the optional `diagnostics` field on
  `DiscoveryReplayDirResult` are gone, so `Creature.discoveryReplayDir()` no
  longer reports per-phase timings.
- **Issue #3502:** Removed the unused `fitnessSampleRate` option added by #3257.
  No consumer ever set it (an org-wide search found references only inside this
  repository) and it defaulted to `1` — the full corpus — so production
  behaviour is unchanged. The option, its `NeatArguments` / `NeatOptions` /
  `NeatConfig` surface, `src/creature/FitnessSubsample.ts`, the `evaluateDir` /
  worker plumbing, `bench/FitnessSampleRate.ts`, and the **Fitness Corpus
  Subsampling** section of `docs/PERFORMANCE_TUNING.md` are all gone.
- **Issue #3558:** Removed the `ensembleDiversity` option and its ten fields. It
  was parsed into `NeatArguments` but never read by any code path — there was no
  `EnsembleDiversity*` implementation module at all — so setting `enabled: true`
  changed nothing. Neither GRQ nor NEAT-AI-Examples set it. The option surface
  (`src/config/EnsembleDiversityConfig.ts`, the `NeatArguments` / `NeatOptions`
  entries), the `parseEnsembleDiversity` parser, the `LARGE_NETWORK_PRESET`
  block that advertised it, and the documentation sections describing it as a
  working feature are all gone.
- **Issue #3559:** Removed the `novelty` (behavioural-diversity) selection
  option and its six fields (#3505 audit, slice C). Unlike the other slice-C
  removals this was a **working, benchmarked, documented feature** — the
  keep-or-remove decision was resolved as remove because no consumer ever
  adopted it in the seven weeks since #2932 delivered it, and an opt-in lever
  nobody sets still costs type surface, documentation and maintenance on every
  config change. `DEFAULT_NOVELTY_CONFIG.enabled` was `false` and the feature
  additionally required a problem-supplied behaviour descriptor, so ranking
  already used raw fitness in every production run and **behaviour is
  unchanged**. **Breaking for embedders that opted in:** setting `novelty` is
  now a `deno check` error. `src/config/NoveltyConfig.ts`,
  `src/NEAT/NoveltySearch.ts` (engine, archive and `blendScores`), the
  `noveltySearch` argument threaded through `Neat` into `Breed`,
  `bench/NoveltyDeceptiveEscape.ts` and `docs/NOVELTY_SEARCH.md` are all gone.
  The unrelated `noveltyEscalationActive` Discovery drought signal (#3072) is
  untouched.
- **Issue #3562:** Removed the `stabilityAdaptation` option and its ten fields
  (#3505 audit, slice D). Like its slice-C sibling `ensembleDiversity`, it was
  parsed into `NeatArguments` but never read by any code path — no
  `StabilityAdaptation*` implementation module ever existed — so setting
  `enabled: true` changed nothing. Neither GRQ nor NEAT-AI-Examples set it. The
  option surface (`src/config/StabilityAdaptationConfig.ts`, the `NeatArguments`
  / `NeatOptions` entries), the `parseStabilityAdaptation` parser, the
  `LARGE_NETWORK_PRESET` block that advertised "adapt mutation to stability",
  and the documentation and troubleshooting advice describing it as a working
  lever are all gone.
- **Issue #3566:** Removed `parallelEvaluation.maxConcurrentEvaluations` (#3505
  audit, slice E). It defaulted to `0`, and `0` made the only branch reading it
  a no-op, so evaluation already ran on every supplied worker — the removal is
  **behaviour-preserving**. Its purpose (reserving workers for training and
  discovery) was superseded by the #2245 fast/heavy worker-pool split, which
  hands evaluation only fast-pool workers; size the heavy pool with
  `heavyTaskWorkerCount` instead. **Breaking for embedders that set it:**
  passing `parallelEvaluation.maxConcurrentEvaluations` is now a `deno check`
  error. `parallelEvaluation.topologyGrouping` and the parent
  `parallelEvaluation` key are untouched.

### Security

- **Issue #3672 (CWE-1284, improper validation of a quantity used as a loop
  bound):** `Creature.fromJSON` / `loadFrom` now validate the `input` and
  `output` counts **before** the input-neuron allocation loop runs. `json.input`
  bounded that loop straight from the file, and the `creatureValidate` check
  that would have rejected a bad count ran only at the _end_ of the load — so
  `"input": -1` looped forever (`while (i--)` tests before decrementing, so it
  ran away from zero, allocating a `Neuron` and two Map entries per iteration
  and never returning control to the caller), and `"input": 100000000` requested
  a hundred million neurons before any check fired. Each count must now be an
  integer in `[1, MAX_NEURON_COUNT]` (1,000,000 — the hidden/constant neuron id
  floor in `NeuronId.ts`, above which input ids would collide) or loading throws
  `ValidationError` (`reason: "OTHER"`). The loop itself is now an explicit
  `for (let i = json.input - 1; i >= 0; i--)`.
- **Issue #3671 (CWE-20, improper input validation):** `Creature.fromJSON` /
  `loadFrom` now validate a synapse's resolved `from` / `to` endpoint. When
  neither `fromUUID`/`toUUID` nor `fromId`/`toId` resolved, the loader fell
  through to the raw parsed value with a bare `as SynapseInternal` assertion
  (erased at runtime) — no type check and no bounds check — and that value is
  template-interpolated into `new Function()` bodies by the activation compilers
  (`activations[${from}] * ${weight}` in `NeuronActivation.ts`). It completes
  the `bias` / `weight` hardening from Issue #2704: `from` and `to` were the
  remaining two interpolated values without a guard. Each endpoint must now be
  an integer in `[0, neuronCount)` or loading throws `TopologyError`
  (`INVALID_SYNAPSE_REFERENCE`, a new `TopologyErrorReason`). This also closes a
  missing bounds check — an out-of-range index previously surfaced downstream as
  a bare `TypeError` from `creatureValidate` rather than a typed error. Not
  exploitable as shipped (every production activation path routes through WASM,
  so the compiled function is never invoked), but the sink is one refactor away
  from being live.
- **Issue #3670 (CWE-22, path traversal):** `Creature.fromJSON` / `loadFrom` now
  validate the creature `uuid` taken from untrusted model JSON. The value was
  previously copied out with a bare `as CreatureInternal` assertion (erased at
  runtime), never recomputed — `CreatureUtil.makeUUID` short-circuits on any
  truthy existing value — and then concatenated into filesystem paths, one of
  which is deleted with `Deno.remove(..., { recursive: true })`. A shared
  checkpoint carrying `"uuid": "../../.."` could therefore delete a directory
  outside the discovery base. A present `uuid` must now match the canonical
  8-4-4-4-12 hexadecimal UUID layout or loading throws `ValidationError`
  (`reason: "OTHER"`); an absent `uuid` is unchanged, since `exportJSON()` omits
  it by design. Validating at the deserialisation boundary closes the discovery
  temp-directory, trace-store, failed-training-dump, and score-file sinks at
  once. As defence in depth, `DiscoverStructure` also asserts its temp directory
  resolves inside its base directory before creating or removing it. **Breaking
  only for callers that persisted a non-UUID creature `uuid`.**
- **Issue #3680 (CWE-353, missing integrity check):** WASM activation bundle
  bytes are now verified against a pinned SHA-256 **at runtime**, not only at
  build time. `deno.json` `neatCore.assetSha256` pins the release _tarball_ and
  is checked by `build.sh` alone, so bytes read back from the
  environment-controlled disk cache (`NEAT_AI_WASM_CACHE_DIR` / `XDG_CACHE_HOME`
  / `$HOME/.cache/neat-ai/wasm`) were instantiated unchecked — anyone able to
  write there could plant a `<key>.wasm` file that ran on the next start.
  `./build.sh` now also generates `src/wasm/WasmBundleSha256.ts`, whose
  `EXPECTED_WASM_BUNDLE_SHA256` constant travels with the published package, and
  `WasmBundleCache` compares it on both the cache-hit and post-fetch paths: a
  poisoned cache entry is logged, deleted, and re-fetched, while substituted
  network bytes are a hard error that is never cached or instantiated. The local
  (`file:`) build path is unchanged.

## [5.2.0] - 2026-05-30

### Changed

- Adopted the native `Temporal` API for wall-clock timestamps in training
  events, discovery cache entries, checkpoint metadata, diagnostics, and
  validation reports. Elapsed-time measurements continue to use `Date.now()` /
  `performance.now()`. (Issues #2814, #2815, #2816, #2817; policy in #2813.)

- **Issue #2791:** `trainPerGen` now auto-scales with the population for
  supervised costs so per-genome gradient training is no longer starved.
  Previously the default was `1`: with the default population of 50 only a
  single creature per generation received any backpropagation step (~2%
  coverage), leaving the rest to rely on slow random weight mutation. The
  default is now `max(1, round(populationSize × 0.2))` for recognised built-in
  supervised costs (`MSE`, `MAE`, `MAPE`, `MSLE`, `CROSS_ENTROPY`, `HINGE`) —
  `10` for a population of 50 — while custom / unrecognised costs keep the
  conservative default of `1`, so evolution-only tasks are unchanged. The
  per-generation training loop also now selects the fittest `trainPerGen`
  creatures from the score-sorted population (`selectTrainingCandidates`)
  instead of only the elitist slice, so raising `trainPerGen` above `elitism`
  actually increases gradient coverage. Explicit `trainPerGen` values (including
  `0` for pure evolution) always win. A new convergence benchmark
  (`bench/TrainPerGenConvergence.ts`) shows ~31% lower best error after 30
  generations at `trainPerGen=10` versus `trainPerGen=1` on a supervised task.

### Fixed

- **Issue #2746:** Incompatible (graft) crossover no longer corrupts
  forward-only offspring. When `editParentByIndex` renamed a parent's hidden
  neuron onto the other parent's UUID, the post-breed `breed:fixAliases`
  round-trip blindly restored the original UUID even when it collided with a
  UUID already present in the offspring. The collision made `loadFrom` re-point
  another neuron's synapses, turning a forward edge into a recurrent one
  (`from >= to`) and tripping the `breed:fixAliases` recurrent-synapse
  `TopologyError` (plus a downstream
  `RangeError: Maximum call stack size
  exceeded`) — the regression that forced
  NEAT-AI-Examples to pin back to 5.0.29. Alias restoration is now
  collision-aware (extracted to `src/breed/RestoreGraftAliases.ts`): an alias is
  only restored when it does not duplicate an existing UUID, otherwise the
  neuron keeps its deduplicated identity.

### Added

- **Issue #2902 (acceptance gate for #2892; builds on #2895, #2896, #2898,
  #2899, #2901):** `evolveDir(timeoutMinutes = T)` now carries a guaranteed
  upper bound on how long it can run. Once the absolute hard cap —
  `T +
  min(15, T)` minutes ("T+15") — passes, the run abandons any in-flight
  discovery, training, and replay work, keeps the best creature found so far,
  writes `creatureStore`, and returns. In practice a run configured with
  `--timeout=45` completes within the hour, leaving the caller time for its
  normal save / model check-in instead of being killed mid-write by an external
  watchdog. The external watchdog (e.g. GRQ's 3-hour `max-task-hours`) remains
  the unchanged backstop. The semantics — what each phase does at the cap and
  how the deadline propagates from `evolveDir` down to the worker clamps — are
  documented in the new [`docs/TIMEOUTS.md`](./docs/TIMEOUTS.md), and an
  end-to-end behavioural guard (`test/creature/EvolveDirHardDeadline.ts`) proves
  the bound holds in training and stubbed-discovery modes alike.
- **Issue #2787 (depends on Issue #2786):** Cost-aware `evolveDir` `targetError`
  early-stop and champion comparison. A new pure mapping helper
  `costNameToTaskDescriptor()` (`src/costs/CostDescriptor.ts`) gives every
  built-in cost a canonical descriptor (topology, range, output squash family),
  and custom JS costs collapse to the sentinel `OTHER` + neutral descriptor —
  the user's custom name is never echoed back. `evolveDir` / `evolveDataSet` /
  `evolveRL` now route their `error <= targetError` early-stop and
  `fittestScore > bestScore` champion comparison through `shouldEarlyStop()` /
  `isBetterChampion()` (`src/costs/CostAwareEarlyStop.ts`) so a `targetError` of
  `1.5` is interpreted in the cost's natural range — clamped/rejected for
  unit-range costs like `CROSS_ENTROPY`, applied directly for unbounded
  `MSE`/`MAE`, and (regression guard) passed through verbatim for `OTHER`. This
  is the caller-side counterpart to the Discovery cost-aware thresholds
  (`stSoftwareAU/neat-ai-discovery#1320`).

### Removed

- **Issue #2806 (part of Issue #2798):** Removed the `CATEGORICAL_ERROR` cost.
  Use `CROSS_ENTROPY` for multi-class training so the scorer, champion selection
  and `targetError` early-stop all reflect the classification task. Argmax /
  top-1 accuracy remains available as a reporting metric only — it is no longer
  selectable as a `costName`. As `CATEGORICAL_ERROR` was only ever in the
  unreleased changelog, no released behaviour changes.

### Security

- **Issue #2704:** `CreatureSerialization.fromJSON` (the default JSON-load path)
  now rejects creature JSON whose `bias` or synapse `weight` is not a finite
  number with a `TopologyError` (`INVALID_NEURON_BIAS` /
  `INVALID_SYNAPSE_WEIGHT`). Previously these fields were template-interpolated
  into `new Function()` bodies by the activation compilers
  (`NeuronActivation.ts`, `aggregate/IF.ts`, `aggregate/MINIMUM.ts`,
  `aggregate/MAXIMUM.ts`, deprecated `HYPOT*`), so a crafted string such as
  `"bias": "0); evil(); //"` could reach the function compiler and execute
  arbitrary JS in the host process. The `Neuron` constructor now also asserts a
  finite bias for non-input neurons as defence-in-depth.

## [5.0.0]

### Added

- **Issue #2630 (closes milestone #2624):** First-class reinforcement-learning
  evolution surface. Wires `Creature.evolveRL(adapter, options)` and the
  class-shaped `EpisodeAdapter` contract through the public entry point and the
  reference documentation.
  - **`Creature.evolveRL(adapter, options)`** — library-supplied way to evolve a
    population against an `EpisodeAdapter`. Reuses the population manager,
    plateau detector, lifecycle events, and stop conditions from `evolveDir()`;
    the only difference is the scorer.
  - **`EpisodeAdapter` base class** — abstract `reset`, `step`,
    `observationLength`, and `decodeAction`; overridable termination guards
    (`maxSteps`, `wallClockMs`). Contract is validated lazily on first use via
    `assertContract()`.
  - **Default termination guards** — 60 s wall-clock and 5000 steps per episode.
    Whichever guard fires first truncates the episode (Gym/Gymnasium
    `terminated` vs `truncated` semantics).
  - **3 episodes per creature** averaged for fitness, with per-generation seed
    rotation so within-generation comparisons stay fair and the population
    cannot over-fit a single seed.
  - **Opt-in evolution statistics** — when `EvolveRLOptions.statistics === true`
    the run collects a per-milestone payload (best score, neuron/synapse counts,
    mean episode steps, wall-clock) at generations
    `1, 2, 5, 10, 20, 50, 100, 200, 500, 1000` and beyond at powers of ten.
    Payloads ship on the existing `onTrainingEvent` channel as
    `EvolveRLMilestoneEvent` and are returned as `milestones` on the run
    summary.
  - **Public re-exports from `mod.ts`** — `EpisodeAdapter`, `StepResult`,
    `EpisodeResult`, `EvolveRLOptions`, and `EvolveRLMilestone` are now
    importable from the package root so downstream consumers (notably
    NEAT-AI-Examples) do not have to reach into `src/`.
  - **Docs** — `docs/REINFORCEMENT_LEARNING.md` gains a "Driving evolution with
    `evolveRL`" worked example, and `docs/API_REFERENCE.md` lists `evolveRL`
    alongside `evolveDir` / `evolveDataSet`.

- **Issue #2529:** Optional Muon-inspired orthogonalised gradient update step in
  the local backprop pass. New module `src/propagate/MuonOrthogonalisation.ts`
  implements the quintic Newton-Schulz iteration plus Frobenius rescaling, and
  `src/propagate/MuonGradientHook.ts` wires it into the backprop pipeline. Gated
  by `BackPropagationArguments.gradientOrthogonalisation: "none" | "muon"`,
  defaulting to `"none"` so existing pipelines are unchanged.

- **Issue #2545:** JSR-hosted-worker WASM bootstrap is now documented and the
  helper functions it relies on are exported from the public entry point. Fixes
  the production worker startup failure described in #2543 without forcing
  consumers onto unstable Deno worker options or inlining the WASM bytes.

- **Issue #2546:** Writer-side forward-only assertion for
  `exportJSONWithRuntimeIds()`. Production GRQ logs continued to show
  `[loadFrom] Recurrent synapse … source=fromJSON` `TopologyError` throws on
  every load even after Issue #2515 wired
  `assertNoRecurrentSynapseOnForwardOnly` into the discovery combiners and the
  public `exportJSON` save path. The audit missed `exportJSONWithRuntimeIds` —
  the internal export that worker training (`WorkerProcessor`), evolution
  scheduling (`NeatScheduling`), training teardown / outcome / setup, compaction
  (`CompactUnused`), discovery replay (`ReplayEntryApplication`), knowledge
  distillation, and the worker→main wire all route through. A forward-only
  creature that gained a recurrent synapse upstream could be persisted by any of
  those paths and surfaced only as a load-side throw on the next worker.
  Mirroring the assertion at `exportJSONWithRuntimeIds()` pins the producer's
  stack frame so the offending pipeline is named directly. Repair tools and
  legacy upgrade paths that legitimately need to serialise a not-yet-repaired
  creature use the new `exportJSONWithRuntimeIdsUnchecked()` companion (the
  `upgrade()` / `upgradeTwo()` legacy 1.x/2.x repair pipeline, and the
  `NeatScheduling` training-failure diagnostic write that already runs after a
  thrown training error and must not chain a second throw that masks the root
  cause), each with a code comment naming the bypass.

- **Issue #2523:** Breed-time fail-soft for corrupt parents. `findFather` now
  wraps the per-candidate `Creature.fromJSON(...)` call in a
  `try/catch (TopologyError)` block: a single corrupt parent is skipped with a
  structured
  `[breed-skip-corrupt-parent] hash=<h> reason=<r>
  source=findFather` warning,
  the loop tries the next-best candidate, and the run continues. After all
  candidates are skipped (capped at `min(10, populationSize)` retries) a
  recoverable `BreedExhaustionError` is raised so the breeding batch can carry
  on without killing the generation. The new
  `NeatOptions.tolerateCorruptParents` (default `true`) controls the behaviour;
  setting `false` restores the legacy fail-fast throw for diagnostic runs.
  Non-`TopologyError` exceptions are always re-thrown unchanged. The
  corrupt-parent skip count is surfaced in the per-batch `[Throughput]` summary
  as `corruptParentSkips=N` and on `ParallelBreeding.lastCorruptParentSkips` /
  `Breed.lastCorruptParentSkips`. Complements the producer-side throw added in
  Issue #2514: producers continue to fail fast, and the consumer-side breeding
  loop soldiers on through transient corruption.

### Fixed

- **Issue #2517:** `Fitness.calculate` now partitions the unique creature queue
  by `forwardOnly` before invoking the external `rust_scorer` in batch
  (directory) mode. The scorer rejects directory inputs containing any
  `forwardOnly=false` creature, so a single recurrent creature in a generation
  previously poisoned the batch and forced a per-creature fallback for the whole
  population — collapsing the once-per-generation performance benefit from Issue
  #2422.

  The new flow:

  - Forward-only creatures take the batch path (one `rust_scorer` process per
    generation, as before).
  - Recurrent creatures take the per-creature worker path directly.
  - When the forward-only subset is empty, the batch is skipped entirely (no
    temp dir, no spawn).
  - Scorer telemetry (`lastBatchScorerInvocations`, `lastScorerMs`,
    `lastScoredCreatureCount`) aggregates across both paths so observability
    remains accurate.
  - One INFO log line per generation summarises the partition, e.g.
    `Batch scorer partition: 49 forwardOnly batched, 1 recurrent
    per-creature`.

### Changed

- **Issue #2630:** Library version bumped to `5.0.0`. The change is additive —
  no existing 4.x APIs were removed or modified — but the new `evolveRL` surface
  and the `EpisodeAdapter` contract are large enough that consumers should
  consciously adopt them. The UUID-stability and semantic-version-stability
  invariants from `AGENTS.md` are unaffected.
- **Issue #2513:** Discovery throughput-stall guard in
  `DataRecorderAnalysis.runAnalysisLoop` is deferred until a warm-up window of
  two completed chunks has elapsed, and only trips when the average per-chunk
  elapsed time still exceeds `perChunkMaxMs`. Warm-up time is no longer counted
  against subsequent chunks. Removes false stall trips on cold-start runs.

### Documentation

- **Issue #2566:** Added `docs/README.md` topic-by-topic index and refreshed the
  documentation map in the project `README.md`.
- **Issue #2569:** Refreshed Discovery and TypeScript ↔ Rust FFI documentation.
- **Issue #2570:** Consolidated the core dependency and parity audit doc
  cluster.
- **Issue #2565:** Refreshed `COMPARISON.md` with features merged since
  2026-04-12.

## [3.2.0] - 2026-05-05

### Changed (breaking-by-default)

- **Issue #2514:** `Creature.loadFrom` and `Creature.fromJSON` now throw a
  `TopologyError` by default when a forward-only creature carries a `from >= to`
  synapse. The old strip-and-warn behaviour silently self-healed the topology on
  every load and hid the producing pipeline's stack frame, so upstream
  corruption became invisible. The new default surfaces the offending synapse,
  depth, source tag, and structural-hash identifier so the producer can be
  fixed.

  A new option, `throwOnRecurrent: "always" | "forwardOnly" | "never"`, is
  accepted on both `loadFrom` and `Creature.fromJSON` (defaults to
  `"forwardOnly"`). Repair tools and diagnostic paths that intentionally process
  corrupt input — `compactCreature`, the `applyChangeToCreature` family in
  `discovery/CandidateApplicationOps`, the legacy v0/v1/v2 upgrade pipeline, and
  the `compact:*` repair helpers — opt in to `"never"` explicitly with a code
  comment naming the bypass.

  Migration: callers that legitimately ingest corrupt forward-only JSON (e.g. a
  repair tool reading historical genomes) should pass
  `{ throwOnRecurrent: "never" }` to preserve the previous behaviour. Callers
  that produce forward-only JSON should ensure no recurrent edge ever appears —
  that is the whole point of the new default.
