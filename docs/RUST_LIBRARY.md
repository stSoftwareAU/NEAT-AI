# 🦀 The Rust library: where it lives and what it offers

NEAT-AI is moving from TypeScript to Rust
([Issue #4449](https://github.com/stSoftwareAU/NEAT-AI/issues/4449)). At the end
of that move a Rust program needs one crate (a Rust package) to depend on. This
document says where that crate lives, what it offers first, and how the
TypeScript package calls it while parts of both exist. The maintainer's decision
is recorded on
[Issue #4451](https://github.com/stSoftwareAU/NEAT-AI/issues/4451).

The rules that every step follows are in
[ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md). What has moved so far is
in [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md).

## 🎯 The decision in short

- **The evolution code lives in this repository**, as a Cargo workspace with one
  crate, `neat-ai`.
- **Code that works on creatures in memory goes to
  [NEAT-AI-core](https://github.com/stSoftwareAU/NEAT-AI-core)**: the creature
  type, its JSON, its validation, the mutation operators, genetic distance and
  crossover.
- **The TypeScript package calls both in the ways that it already uses**:
  NEAT-AI-core through the WebAssembly (WASM) bundle, and the new crate as a
  native library through Deno's Foreign Function Interface (FFI).

```mermaid
flowchart TD
    App["Rust program"] --> Lib["neat-ai crate<br/>(this repository)"]
    TS["TypeScript package<br/>(until it is retired)"] -- "native library, FFI" --> Lib
    TS -- "WASM bundle" --> Core
    Lib --> Disc["NEAT-AI-Discovery"]
    Lib --> Back["NEAT-AI-Backpropagation"]
    Lib --> Score["NEAT-AI-scorer"]
    Lib --> Core["NEAT-AI-core"]
    Disc --> Core
    Back --> Core
    Score --> Core
```

## 🏠 The three homes compared

The evolution loop calls the scorer, NEAT-AI-Backpropagation and
NEAT-AI-Discovery. Each of those already depends on a released version of
NEAT-AI-core. So the crate that holds the loop has to sit above all four.

| Question                       | Crate in NEAT-AI-core                                                                      | Workspace in this repository                                                                         | New repository                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Direction of dependencies      | A ring. Core would need a release of each engine, and each engine needs a release of core. | One way. The crate sits above the engines and nothing below it depends on it.                        | One way.                                                                   |
| What core's other users build  | The GPU and Parquet libraries join the workspace, its lock file and its checks.            | No change for them.                                                                                  | No change for them.                                                        |
| Moving one step                | The Rust lands in core, is released and pinned, and then the TypeScript is deleted here.   | One PR adds the Rust, runs the existing TypeScript tests against it and deletes the TypeScript.      | As for core: a release and a pin sit between the two halves of every step. |
| Name, issues, history and tags | They split between two repositories.                                                       | They stay. Each release here already makes a `v<version>` tag, which is how the family pins a crate. | They split, and this repository ends as an archive.                        |
| Continuous integration (CI)    | Core's checks also cover the evolution code.                                               | Two toolchains until the TypeScript is retired, then Rust only.                                      | One toolchain, but about a dozen workflows to copy and keep in step.       |
| Verdict                        | Right for the in-memory code, wrong for the loop.                                          | **Chosen for the loop.**                                                                             | Costs more at every step, and gains only a clean start.                    |

A ring of releases is the deciding fault of the first home. A core release
starts an update in each engine, and each engine's release would then start an
update in core. While the pins disagree, Cargo also locks two copies of
`neat-core`, and a creature from one copy is not the same type as a creature
from the other.

### What this choice costs

- Building this repository needs a Rust toolchain, pinned in
  `rust-toolchain.toml`. Shared numerical code still belongs in NEAT-AI-core.
- Every engine must pin the same NEAT-AI-core release as the crate.
  NEAT-AI-Forests has the same need for its two pins, and its
  `scripts/check-neat-core-version.sh` is the check to reuse.
- `scripts/family-pins.sh`, which moves the family's pins, accepts only
  repository names that start with `NEAT-AI-`. Its one home is NEAT-AI-core, and
  it needs a small change there to accept `NEAT-AI` too.
- NEAT-AI-Discovery uses `wgpu` 30 and the scorer uses `wgpu` 31. One library
  that holds both would carry the GPU code twice until they agree.
- The four engines have not yet been linked into one library. The first step
  that needs two of them has to prove it.

## ✂️ Which side a piece belongs on

Put a piece in **NEAT-AI-core** when it needs only creatures, numbers and the
random draws that the caller hands in. Put it in the **`neat-ai` crate** when it
needs files, threads, a clock, a GPU, or a choice about how a run goes.

| Issue                                                        | Moves                                          | Home                                          |
| ------------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------- |
| [#4452](https://github.com/stSoftwareAU/NEAT-AI/issues/4452) | Creature type, validation and JSON (done)      | NEAT-AI-core, on the type that it already has |
| [#4453](https://github.com/stSoftwareAU/NEAT-AI/issues/4453) | Mutation operators                             | NEAT-AI-core                                  |
| [#4454](https://github.com/stSoftwareAU/NEAT-AI/issues/4454) | Genetic distance, crossover, choice of parents | NEAT-AI-core                                  |
| [#4455](https://github.com/stSoftwareAU/NEAT-AI/issues/4455) | Discovery cycle: caches, candidates, runner    | `neat-ai` crate                               |
| [#4456](https://github.com/stSoftwareAU/NEAT-AI/issues/4456) | Training, fine tuning and intelligent design   | `neat-ai` crate                               |
| [#4457](https://github.com/stSoftwareAU/NEAT-AI/issues/4457) | Options, species, selection and the loop       | `neat-ai` crate                               |
| [#4458](https://github.com/stSoftwareAU/NEAT-AI/issues/4458) | Retires the TypeScript package                 | This repository, which is then only Rust      |

The choice of parents goes to core because it is arithmetic on scores and
distances with draws from the caller. Which creatures it chooses between, and
the species and budgets that decide so, stay with the loop.

The crate is in [`neat-ai/`](../neat-ai). Its first pieces are the discovery
failure cache ([#4467](https://github.com/stSoftwareAU/NEAT-AI/issues/4467)) and
success cache ([#4468](https://github.com/stSoftwareAU/NEAT-AI/issues/4468)),
the choice of which candidates to try
([#4469](https://github.com/stSoftwareAU/NEAT-AI/issues/4469)), the making of
them ([#4470](https://github.com/stSoftwareAU/NEAT-AI/issues/4470)), the
recording, the choice of neurons to look at and the analysis of them
([#4471](https://github.com/stSoftwareAU/NEAT-AI/issues/4471)), the whole cycle
around them ([#4472](https://github.com/stSoftwareAU/NEAT-AI/issues/4472)), and
the replay of what helped before
([#4473](https://github.com/stSoftwareAU/NEAT-AI/issues/4473)), parts of #4455.
From #4456 it has the training orchestration
([#4489](https://github.com/stSoftwareAU/NEAT-AI/issues/4489)), fine tuning
([#4491](https://github.com/stSoftwareAU/NEAT-AI/issues/4491)) and Intelligent
Design ([#4492](https://github.com/stSoftwareAU/NEAT-AI/issues/4492)). The
options of evolution
([#4494](https://github.com/stSoftwareAU/NEAT-AI/issues/4494)) came next from
#4457. [EVOLVE_OPTIONS.md](EVOLVE_OPTIONS.md) lists each of them. The species
([#4496](https://github.com/stSoftwareAU/NEAT-AI/issues/4496)) followed: which
one a creature belongs to, how well each does, and which have stopped improving.
So did the budgets
([#4498](https://github.com/stSoftwareAU/NEAT-AI/issues/4498)): the places of
each species and of each kind of creature, and how long a run and its training
tasks may take. Then came the breeding of a generation
([#4500](https://github.com/stSoftwareAU/NEAT-AI/issues/4500)): who lives on as
they are, who breeds with whom, and in which order. Then the saving of the
population ([#4504](https://github.com/stSoftwareAU/NEAT-AI/issues/4504)). Last
came the loop itself
([#4506](https://github.com/stSoftwareAU/NEAT-AI/issues/4506)), so a whole run
is in the crate now.

Native Rust callers use the public `training` modules: `training::run` trains a
creature from a folder of data, and the others hold the dataset policy,
settings, outcomes, finalisation and trace alignment. The JSON handlers call
those same functions. The host still supplies the live-creature adapters; shared
newborn-grace arithmetic is re-exported from core rather than copied.

### What a run can be resumed from

`neat_ai::checkpoint` saves a population as a folder with one file per creature,
and loads it again with the fittest one as its champion. A run that starts from
such a folder has:

- **Each creature whole:** its structure, biases and weights, its score and
  error, all its tags, what it remembers of its past changes, and the version
  that wrote it.
- **How far the warm-up is:** the generation count, as a tag on each creature.

The rest starts afresh, as it did in TypeScript:

| Not saved                                        | What the next run does                          |
| ------------------------------------------------ | ----------------------------------------------- |
| Species, and how long each has been stuck        | Sorts the creatures again, with no history      |
| Training and discovery tasks that were under way | Schedules new ones                              |
| The state of the random numbers                  | Starts from `seed`, or from a new one           |
| The time used, and the number of generations     | Has the whole `timeoutMinutes` and `iterations` |
| The course of the score, and the plateau check   | Begins a new one                                |
| Rates that adapt during a run                    | Go back to the options                          |

What discovery learnt is not part of this. Its success and failure caches are
folders of their own, which any run can read.

## 🔌 The smallest public interface

`mod.ts` exports 252 names. Code in the other public repositories uses 20 of
them, and all of that code is in NEAT-AI-Examples. The full list, with where
each name is used, is in
[evidence/mod-exports-4451.md](evidence/mod-exports-4451.md).

| Status        | Exports | What happens to them                                             |
| ------------- | ------- | ---------------------------------------------------------------- |
| Used          | 20      | Covered by the interface below, or no longer needed, as listed   |
| Own code only | 5       | Move with the code around them, and stay private                 |
| Test only     | 76      | Stay private. Each test moves with the code that it checks       |
| Unused        | 151     | Not offered in Rust. One is added when a real caller asks for it |

Private programs were not read. Each one's imports are checked against the full
list before the TypeScript package is retired.

### From the `neat-ai` crate

Evolution is settled
([#4653](https://github.com/stSoftwareAU/NEAT-AI/issues/4653)).
[`neat-ai/examples/xor.rs`](../neat-ai/examples/xor.rs) is a whole program that
uses it, and depends on nothing but `neat-ai`:
`cargo run --release --example xor`.

| Rust, in `neat_ai::evolve` unless it says otherwise | Replaces                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| `evolve(setup, first, others, tell)`                | `Creature.evolveDir`, `Creature.evolveDataSet`, and the option `creatures` |
| `Setup::new(options, judge)`                        | `NeatOptions`                                                              |
| `Judge::Data(folder)`                               | The folder that `evolveDir` gets                                           |
| `Judge::Records(records)`                           | The records that `evolveDataSet` gets                                      |
| `Ended { result, best }`                            | The result of `evolveDir`, and the creature that it changed                |
| `events::Note`, given to `tell`                     | `TrainingEvent`, `onTrainingEvent`, and what the log says                  |
| `Evolution::start`, `next` and `stop`               | An `await` that does other things meanwhile                                |
| `neat_ai::random::Numbers`                          | `createSeededRng`                                                          |

`evolve` returns the best creature in its result. The TypeScript method changes
the creature that it was called on, which Rust callers would find surprising. A
run that fails still gives its best creature. A program that wants to stop a run
early, or scores the creatures itself, uses `Evolution` in place of `evolve`.

The options are JSON with the names that they have in TypeScript:
`r#"{"seed": 42, "targetError": 0.02}"#.parse()?`. All of them are there, with
the same defaults and checks. `mutation` is a list of names, and `CRISPRs` and
`creatures` are lists of what the files of those hold.

The names below are still a proposal. The step that adds each one settles its
exact form.

| Rust                                          | Replaces                                                                  | First caller                       |
| --------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------- |
| `score_dir(creature, data_dir, &options)`     | `Creature.scoreDir`                                                       | Most examples, to check a champion |
| `discovery_dir(creature, data_dir, &options)` | `Creature.discoveryDir`                                                   | `discovery_at_scale`               |
| `improve_squashes(creature, …)`               | `scanForSquashImprovements`, `combineImprovements`, `alternativeSquashes` | `intelligent_design`               |

### Learning by playing

A run can also have its creatures play episodes, as `evolveRL` does. The names
below are final ([#4508](https://github.com/stSoftwareAU/NEAT-AI/issues/4508)),
and [`neat-ai/examples/walk`](../neat-ai/examples/walk/main.rs) uses them:
`cargo run --release --example walk`.

| Rust, in `neat_ai::episodes` unless it says otherwise     | Replaces                                      |
| --------------------------------------------------------- | --------------------------------------------- |
| `Environment`                                             | `EpisodeAdapter`                              |
| `Environment::reset`, which writes the first observation  | `reset`                                       |
| `Environment::step`, which gets the output of a creature  | `decodeAction`, then `step`                   |
| `Environment::max_steps`, `time_limit`                    | `maxSteps`, `wallClockMs`                     |
| `Step { reward, terminated }`                             | `StepResult`                                  |
| `play(&mut environment, &creature, seed)` and `Episode`   | `runEpisode`, `EpisodeResult`                 |
| `End`                                                     | `terminated`, `truncated`, `truncationReason` |
| `evolve::Judge::Episodes(Player::of(Walk::default))`      | `evolveRL(adapter)`, `adapterDescription`     |
| `evolve::Setup::new(options, judge)`, with the same names | `EvolveRLOptions`                             |
| The event `EvolverlMilestone(Milestone)`                  | `EvolveRLMilestone`                           |
| The event `EpisodeTrials(Played)`                         | `onEpisodeTrials`, `EpisodeTrialsEvent`       |

Seven examples call `evolveRL`: `cart_pole`, `lunar_lander`, `maze_navigation`,
`mountain_car`, `snake_game`, `tsp_constructive` and `tsp_two_opt`. Moving one
takes these steps, and
[NEAT-AI-Examples#934](https://github.com/stSoftwareAU/NEAT-AI-Examples/issues/934)
plans them:

1. **The state moves into the environment.** An adapter is handed its state and
   gives a new one back. An `Environment` holds it, and `reset` begins afresh.
2. **`step` starts with the body of `decodeAction`.** There is no type for an
   action to pass on.
3. **An environment that ends an episode early** sets `terminated`. Reaching
   `max_steps` or `time_limit` needs no code.
4. **All that is random follows from the seed** that `reset` gets. The seeds of
   a run are the ones that the TypeScript package made from the same `seed`.
5. **Threads need nothing.** Each one gets an environment of its own.

An environment in JavaScript still works through `EpisodeAdapter` until #4458
retires the package. The run in Rust says which creatures play and with which
seeds, the package plays, and the run makes fitness and milestones of it.

### From NEAT-AI-core

The `neat-ai` crate gives these out as `neat_ai::neat_core`, so that a caller
needs one dependency and has the same type of creature as the library.

| Rust                                                         | Replaces                                                                                                 |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `Creature::new`, `with_layers`, `for_problem`, `for_dataset` | `new Creature`, `Creature.forProblem`, `Creature.forDataset`                                             |
| `Creature::from_json`, `to_json`                             | `Creature.fromJSON`, `exportJSON`                                                                        |
| `activate`, `validate`                                       | The methods of the same names. A creature remembers nothing between records, so there is no `clearState` |
| `connect`, `disconnect`                                      | The methods of the same names                                                                            |
| `uuid`                                                       | `CreatureUtil.makeUUID`                                                                                  |
| `CreatureExport`, `NeuronExport`, `SynapseExport`            | The types of the same names                                                                              |
| `ProblemHints`                                               | `DatasetFactoryOptions`                                                                                  |
| `write_training_dir`, `read_training_dir`                    | The files that `evolveDir` reads                                                                         |
| The traced constant fold that core already has               | `foldTracedConstantsIndexed`                                                                             |

### Used today, and not carried over

- `setMaxCachedWasmCreatureActivations`: there is no WASM cache in Rust.
- `setRandomNumberGenerator`: the `seed` option replaces a random number
  generator that the whole process shares.
- `safeWriteJson`: writing a file is not evolution. The examples keep their own
  helper.

## 🌉 How TypeScript calls the Rust while both exist

Both routes are in use today.

| Route          | For                 | As today in                                                                  |
| -------------- | ------------------- | ---------------------------------------------------------------------------- |
| WASM bundle    | NEAT-AI-core pieces | `src/wasm/`, vendored by `build.sh` and pinned in `deno.json`                |
| Native library | `neat-ai` crate     | `src/utils/NeatAiLibrary.ts`, which opens `libneat_ai` through `Deno.dlopen` |

- **One native library, not one per engine.** `libneat_ai` holds the crate and
  the engines that it calls. When a step moves to the crate, TypeScript stops
  opening that engine's own library. NEAT-AI-Discovery was the first engine in
  it ([#4471](https://github.com/stSoftwareAU/NEAT-AI/issues/4471)), and
  NEAT-AI-Backpropagation is the second
  ([#4620](https://github.com/stSoftwareAU/NEAT-AI/issues/4620)).
- **The engines and the crate pin the same NEAT-AI-core.** Otherwise the library
  would hold two copies of it, and a creature from one is not the same type as a
  creature from the other.
- **It is installed like the other engines.** `./scripts/runlib.sh` builds the
  library and puts it in `~/.cargo/lib/`. `NEAT_AI_LIB_PATH` names another
  place. The package on JSR does not carry it.
- **A program comes with it.** The same command puts `neat_ai` in
  `~/.cargo/bin/`. NEAT-AI-Discovery does its GPU work in a process of its own,
  so that a failing driver cannot take the evolution down with it, and this is
  the program that it starts. Run by hand, it evolves a creature without any
  JavaScript:
  `neat_ai evolve --creature FILE --data FOLDER --result FILE [--options FILE]`.
- **Whole steps cross the boundary, not single operations.** A call passes
  creatures as JSON and data as directory paths, and gets JSON back. When there
  can be many creatures, each is on a line of its own, because all of them
  together can be longer than the longest text that V8 allows. The crate does
  not call back into TypeScript in the middle of a step. What crosses the other
  way are the events of a run, also as JSON. `evolveRL` also gets the creatures
  of each generation, and the seeds to play with in your environment.
- **Each step has one owner.** The PR that connects the Rust deletes the
  TypeScript for that step
  ([principle 6](ENGINEERING_PRINCIPLES.md#6-migrate-typescript--rust-incrementally-and-finish-each-step)).
  If the library is missing, the call fails and says so. It never falls back
  ([principle 7](ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path)).
- **The same tests judge both.** The existing TypeScript tests run against the
  Rust in the same PR, and the [parity gate](PARITY_GATE.md) decides when the
  TypeScript may go.
- **One version.** The crate and the package carry the same version number and
  the same `v<version>` tag, so one pin names both.

The order follows from this. The loop moved to Rust last, in #4506, once the
steps that it calls were Rust. `evolveDir` in TypeScript now starts a run in the
crate and passes on what it says. #4458 deletes it.

## 📚 See also

- [ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md): the rules for every
  migration.
- [TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md): what has moved and what is next.
- [CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md): how the WASM bundle is
  pinned and rolled back.
- [GLOSSARY.md](GLOSSARY.md): the terms used here.
