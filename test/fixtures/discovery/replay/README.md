# Recorded discovery replays

`replays.jsonl` holds what the TypeScript replay runner did with a success
cache, before Issue #4473 moved it to Rust. Each line is one replay:

- `id`, `creature`: the creature that was given what helped others before.
- `files`: the success cache at the start, by path.
- `errors`: the error of each creature, by when it was first scored. The first
  one is the creature itself.
- `stop`: when the replay was told to stop, if it was: at the `start`, or after
  the `singles`.
- `seed`, `threads`, `costOfGrowth`, `maxSingles`, `verify`, `rescore`: the
  options.
- `tasks`: the creatures in the order in which they were scored.
- `result`, `lines`: the answer and the log.
- `left`, `archived`: the files in the cache afterwards, and those moved to
  `obsolete`.

`neat-ai/tests/replay.rs` replays them.
