# Recorded discovery cycles

`cycles.jsonl` holds what the TypeScript discovery cycle did with what a search
found, before Issue #4472 moved it to Rust. Each line is one case:

- `creature`, `discovery`: the creature that was searched and what was found.
- `files`: what the success cache holds at the start.
- `errors`: the error of each creature, by when it was first scored. The first
  one is the creature that was searched.
- `runs`: one or two cycles one after the other, on the same caches. `tasks` has
  the creatures in the order in which they were scored, `result` the answer,
  `lines` the log, and `successes`, `failures` and `archive` the files.

Folders, times and durations read `<dir>`, `<now>` and `#`, and the version of
NEAT-AI-Discovery reads `<discovery>`. `neat-ai/tests/cycle.rs` replays it.

Combinations that begin alike share their first changes since Issue #4617. So
the log lines that TypeScript repeated for each of them are gone from here, and
so are the four runs in which a combination needed a repair with a random
weight: the random numbers are now drawn in another order.
