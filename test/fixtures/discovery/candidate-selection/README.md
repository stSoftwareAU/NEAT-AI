# Recorded candidate selection

`cases.json` holds which discovery candidates the TypeScript filter chose, for
`test/discovery/CandidateSelectionParity.ts` and
`neat-ai/tests/candidate_selection.rs`.

| Name                 | What it holds                                                          |
| -------------------- | ---------------------------------------------------------------------- |
| `threadCount`        | The worker threads there were                                          |
| `minimums`           | The places kept for each type of change                                |
| `retryFailures`      | Whether a drought let failed candidates be tried again                 |
| `failureCache`       | Whether there was a failure cache                                      |
| `successfulRemovals` | The neurons whose removal helped before, or `null` for no such list    |
| `candidates`         | Each candidate, `cached` being true for one that had failed before     |
| `draws`              | The random numbers it took, in order                                   |
| `selected`           | The candidates it chose, by position and in the order it returned them |
| `skipped`            | The candidates it left out, in the same way                            |
| `lines`              | What it logged, without the name in front                              |

An expected improvement of `"NaN"`, `"Infinity"` or `"-Infinity"` is that
number, which JSON cannot hold.

It was recorded on 29 December 2026 from
`7bc0b31188c54ae1b2c6a49e701f49775e4c11e5`. It cannot be recorded again, because
[Issue #4469](https://github.com/stSoftwareAU/NEAT-AI/issues/4469) deleted the
code that made it. Change an answer here only when the Rust is meant to behave
differently, and say why in the pull request.
