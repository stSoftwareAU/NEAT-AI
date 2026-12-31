# 🎮 Where the tests of learning by playing went (Issue #4509)

A run whose creatures play episodes is run in Rust, in `libneat_ai` (Issue
#4508). Its tests moved to Rust too. This lists each old test, what it checked,
and the Rust tests that check it now. Read an old file with
`git show 7b9d1cd7:<file>`.

- A Rust test is under [`neat-ai/src/`](../../neat-ai/src), in the module that
  stands before its name, or in the named file of
  [`neat-ai/tests/`](../../neat-ai/tests).
- **Dropped** says what is no longer tested, and why.

## Moved

| Old file                                                                      | What it checked                                                                                                      | Where that is now                                                                                                                                                        |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test/creature/evolveRL_test.ts`                                              | The seeds of a generation follow from the base seed, and `fixedSeedSet` gives each generation those of the first set | `episodes`: `each_generation_has_seeds_of_its_own`                                                                                                                       |
| `test/creature/evolveRL_test.ts`                                              | A run without episodes is refused                                                                                    | Changed: fewer than one episode counts as one, as it did in a run. `evolve::play`: `the_options_say_what_is_played`                                                      |
| `test/creature/evolveRL_test.ts`                                              | No reward from zero up is an error, and below zero it is as large as the reward is low                               | `evolve::judge`: `the_mean_reward_of_a_creature_makes_its_error`                                                                                                         |
| `test/creature/evolveRL_test.ts`                                              | A run gets better, and ends once a creature is good enough                                                           | `tests/episodes.rs`: `a_run_ends_once_a_creature_is_good_enough`                                                                                                         |
| `test/creature/evolveRL_test.ts`                                              | A run ends after its generations, also when it has a time limit                                                      | `tests/episodes.rs`: `a_creature_gets_the_mean_of_the_episodes_of_its_generation`; `evolve::run`: `a_run_ends_after_its_generations`, `a_run_ends_when_its_time_is_over` |
| `test/creature/evolveRL_test.ts`<br>`test/creature/evolveRL_parallel_test.ts` | A creature gets the mean of its episodes, and each generation plays other ones                                       | `tests/episodes.rs`: `a_creature_gets_the_mean_of_the_episodes_of_its_generation`                                                                                        |
| `test/creature/evolveRL_test.ts`                                              | With `fixedSeedSet` all generations play the same episodes                                                           | `tests/episodes.rs`: `fixed_seeds_are_those_of_every_generation`                                                                                                         |
| `test/creature/evolveRL_test.ts`                                              | The same seed gives the same run                                                                                     | `tests/episodes.rs`: `a_run_learns_what_it_did`, with 1 and with 4 threads                                                                                               |
| `test/creature/EvolveRLStatistics_test.ts`                                    | Which generations are milestones                                                                                     | `evolve::play`: `milestones_become_rarer`                                                                                                                                |
| `test/creature/EvolveRLStatistics_test.ts`                                    | Milestones are told only if asked for, and the last generation always has one, once                                  | `tests/episodes.rs`: `a_run_tells_of_its_milestones_and_of_its_last_generation`                                                                                          |
| `test/creature/EvolveRLStatistics_test.ts`                                    | What a milestone says                                                                                                | `tests/episodes.rs`: `a_run_learns_what_it_did`, against recorded milestones                                                                                             |
| `test/creature/EvolveRLStatistics_test.ts`                                    | A generation that was not complete has no milestone                                                                  | `tests/episodes.rs`: `a_run_whose_environment_fails_keeps_its_best_creature_and_can_go_on_from_it`                                                                       |
| `test/creature/EvolveRLStatistics_test.ts`                                    | The time of a generation is never below zero, also when somebody sets the clock back                                 | **Dropped**: it is the `elapsedMs` of the generation's own event, and no test in Rust can set the clock                                                                  |

`tests/episodes.rs` also plays the recorded episodes and the recorded run of
`test/fixtures/evolution/episodes/walk.json`. The TypeScript code wrote that
file while it still did this work.

## Kept in TypeScript

A simulator in TypeScript still works, until the examples have theirs in Rust
([NEAT-AI-Examples#934](https://github.com/stSoftwareAU/NEAT-AI-Examples/issues/934))
and TypeScript itself goes
([#4458](https://github.com/stSoftwareAU/NEAT-AI/issues/4458)). So do the tests
of what stands between it and the run.

| File                                                                                                                                                             | What it checks                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `test/creature/RecordedEpisodes_test.ts`                                                                                                                         | The recorded run, with a simulator in TypeScript: rewards, seeds, milestones and result           |
| `test/creature/evolveRL_test.ts`                                                                                                                                 | A signal ends the run, its events reach the caller, and an adapter for other creatures is refused |
| `test/creature/evolveRL_parallel_test.ts`<br>`test/creature/EpisodeWorkerPoolWorkerInit_test.ts`<br>`test/creature/EpisodeWorkerProcessorSpecifierGuard_test.ts` | The workers that play for a TypeScript adapter                                                    |
| `test/creature/EpisodeAdapter_test.ts`<br>`test/creature/EpisodeRunner_test.ts`<br>`test/creature/EpisodePlayer_test.ts`<br>`test/PublicExports_RL_test.ts`      | The adapter and how it is played                                                                  |
| `test/creature/evolveRL_heapStability_test.ts`                                                                                                                   | A long run with a TypeScript adapter goes to its end                                              |
| `test/creature/EvolveRun.ts`<br>`test/creature/EvolveRejectsUnusableCaller_test.ts`<br>`test/creature/EvolveFirstGenerationBusyLoop_test.ts`                     | What a caller gets when a run fails, is stopped or never comes back                               |
