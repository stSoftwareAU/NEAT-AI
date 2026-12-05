# Compaction golden fixtures from NEAT-AI-core

These two JSON files are recorded answers from NEAT-AI-core's native
`compact_creature`. They are the reference for exact live WASM/native parity and
public compaction dispatch (Issue #4196). Canonical rewrites execute in Rust.

## Files

- `compact_wasm_parity.json`: 91 cases, including safe/aggressive/postPrune,
  malformed/refused requests and additive simplify, traced-constant and narrow
  graph operations.
- `compact_unused_wasm_parity.json`: 15 cases. Groups `traceDependent` and
  `refused`.

Each case is `{name, note, request, requestText, response}`. `request.creature`
is a `CreatureExport` in the UUID wire shape. `response` is either
`{ok, outcome, creature, steps, oldNeurons, provenance}` or a failure.

## Provenance

- Core repository paths: `neat-core/tests/golden/compact_wasm_parity.json` and
  `neat-core/tests/golden/compact_unused_wasm_parity.json`.
- Core revision: local migration candidate, pending the released revision
  required by `docs/COMPACTION_RUST_CUTOVER.md`. Refresh from the final release
  before merge.
- Core issue #779 and PR #840 (stSoftwareAU/NEAT-AI-core).
- The requests were captured from the frozen TypeScript `buildSafeCompact` at
  NEAT-AI revision `60d6b4e5`.

## Maintenance

These files are vendored verbatim. Refresh them from NEAT-AI-core at a new
revision. Do not edit or reformat them by hand, because a hand edit would
silently change what the parity test treats as core's answer.

## Readers

- `test/compact/CoreCompactParity.ts` replays the `safe` and `aggressive` cases
  through public compaction adapters and requires canonical parity.
- `test/wasm/CompactCreature.ts` also reads these fixtures.
