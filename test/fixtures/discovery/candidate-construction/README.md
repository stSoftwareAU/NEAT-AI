# Recorded candidate construction

`cases.json` holds the creatures that the TypeScript made from discovery's
proposals, for `test/discovery/CandidateConstructionParity.ts` and
`neat-ai/tests/candidate_construction.rs`. Each case is one call of the
`neat-ai` library:

| Name      | What it holds                                                                       |
| --------- | ----------------------------------------------------------------------------------- |
| `name`    | The kind of creature, and the call's number in its run                              |
| `call`    | The call, as `src/discovery/DiscoveryCandidates.ts` makes it                        |
| `request` | The creature, what discovery proposed for it, and the new UUIDs to use, in order    |
| `files`   | The entries of the success cache that the call read, by their path below its folder |
| `answer`  | What the TypeScript made, and what it logged above the debug level                  |

The creatures are small and made at random: with and without backward synapses,
aggregates, `IF` neurons, constants, frozen neurons, tags, traces, damaged
wiring and proposals that name nothing. These calls were picked from 4,654
because together they hold every type of change, field, description and nearly
every log line that those did.

It was recorded on 29 December 2026 from
`9d3d60fa1a5ec287d779d1fa293451831d14d2d3`. It cannot be recorded again, because
[Issue #4470](https://github.com/stSoftwareAU/NEAT-AI/issues/4470) deleted the
code that made it. Change an answer here only when the Rust is meant to behave
differently, and say why in the pull request.

Three things were changed after the recording, because the Rust differs on
purpose:

- `addedNeuronShortID` is made from the new neuron's UUID.
- When a combination needs a repair, its two log lines are one line.
- Lines that named where the TypeScript wrote an issue folder are left out.
