# 🌱 Where the tests of making a first creature went (Issue #4653)

Rust makes every new creature, in
[`first_creature.rs`](https://github.com/stSoftwareAU/NEAT-AI-core/blob/Develop/neat-core/src/first_creature.rs)
of NEAT-AI-core. The TypeScript that did it is deleted, and with it the tests of
its inner steps. Read an old file with
`git show 41fbea0b:test/architecture/<file>`.

The Rust tests are in NEAT-AI-core's `neat-core/tests/first_creature.rs`. Its
first one replays what the TypeScript made from the same random numbers, for all
the shapes, costs, ranges and data sets below.

| What was tested in `CreatureFactory.ts`                                               | Now                                                                                   |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Squash of the outputs for a cost and a range (8 tests)                                | `the_same_random_numbers_make_the_creature_that_typescript_made`                      |
| Width of the hidden layer (5 tests)                                                   | `the_hidden_layer_grows_with_the_inputs_but_not_without_end`, and 3000 inputs here    |
| Size of the weights (5 tests)                                                         | `the_same_random_numbers_make_the_creature_that_typescript_made`                      |
| Look at the records: means, inputs that never change (4 tests)                        | `a_creature_for_a_data_set_starts_near_the_mean_of_what_is_wanted`, and in TypeScript |
| Dead inputs lose their connections, or keep them in a warm-up (7 tests)               | The recorded creatures, and in TypeScript                                             |
| Refusals                                                                              | `what_cannot_be_made_is_refused`, and in TypeScript                                   |
| `CreatureFactorySeedIfRoles.ts`: an `IF` has all three roles, or is refused (7 tests) | `every_creature_can_be_used_whatever_squashes_are_drawn`, and in TypeScript           |

**Dropped:** that the pinned bundle removes a weight of -0. NEAT-AI-core tests
its own clean-up.

"In TypeScript" is `test/architecture/CreatureFactory.ts`, which now checks that
every field gets to Rust and that creatures and errors come back.

`EvolveDirThreadStart.ts` is now `a_run_that_gets_no_thread_does_not_start`. It
refused new threads to the whole Deno process, so Deno itself sometimes stopped
before the library was asked. The Rust test has a process that needs no other
thread.
