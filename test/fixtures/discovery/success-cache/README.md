# Recorded success-cache files

`cases.json` holds what the TypeScript discovery success cache and its
subnetwork index did, for `test/discovery/SuccessCacheParity.ts` and
`neat-ai/tests/success_cache.rs`. The candidates have the names they have in
[`../failure-cache/cases.json`](../failure-cache/README.md), which holds what
goes into each. No NEAT-AI-Discovery library was installed, so the files name no
version of it but the one `metadata` gives.

| Name         | What it holds                                                             |
| ------------ | ------------------------------------------------------------------------- |
| `entries`    | The file each candidate wrote, the neuron it was indexed under            |
| `collisions` | An entry, a new one of the same name, and whether the new one replaced it |
| `folder`     | More files, made by hand: other versions, missing parts, other files      |
| `listed`     | The keys listed from all of these                                         |
| `removals`   | The neurons whose removal helped                                          |
| `obsolete`   | What was archived before                                                  |
| `moved`      | The entries then archived, one of which is not there                      |
| `archived`   | The archive after that                                                    |
| `patterns`   | The index's hash for the neurons of some creatures                        |
| `forgetting` | What an index of `limit` entries holds after each step                    |

It was recorded on 28 December 2026 from
`2fd7f206bf379276fb0bb728821c1fcb0cf827c9`. It cannot be recorded again, because
[Issue #4468](https://github.com/stSoftwareAU/NEAT-AI/issues/4468) deleted the
code that made it. Change an answer here only when the Rust is meant to behave
differently, and say why in the pull request.
