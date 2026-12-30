# Compaction golden fixtures from NEAT-AI-core

This JSON file holds recorded answers from NEAT-AI-core's native
`compact_creature`. It is the reference for exact live WASM/native parity and
public compaction dispatch (Issue #4196). Canonical rewrites execute in Rust.

## Files

- `compact_wasm_parity.json`: 122 cases, including safe/aggressive/postPrune,
  malformed/refused requests, additive simplify, traced-constant and narrow
  graph operations, inward-role repair, the fixed-point cases and the 11
  `exactZero` finalisation cases (core Issue #967), and four `omitNoOpCreature`
  cases (core Issue #1065).

Each case is `{name, note, request, requestText, response}`. `request.creature`
is a `CreatureExport` in the UUID wire shape. `response` is either
`{ok, outcome, creature, steps, oldNeurons, provenance}` or a failure.

## Provenance

- Core repository path: `neat-core/tests/golden/compact_wasm_parity.json`.
  Core's record of the trace-dependent mode stays in core, since only Rust asks
  for it (Issue #4502).
- Core revision: `5f2bb50ab3ab93cbdc3b4f6fed3e8bb5264b2fb9` (NEAT-AI-core
  Develop, refreshed for Issue #4316 to take core PRs #1071 and #1076 for core
  issue #1065; earlier v0.38.1 `83b97ed` contained core PR #935 for issue #908
  and core PR #968 for issue #967).
- Core issue #779 and PR #840 (stSoftwareAU/NEAT-AI-core).
- The requests were captured from the frozen TypeScript `buildSafeCompact` at
  NEAT-AI revision `60d6b4e5`.

## Maintenance

The file is vendored verbatim from NEAT-AI-core at the pinned revision. Do not
edit or reformat them by hand, because a hand edit would silently change what
the parity test treats as core's answer.

## Readers

- `test/compact/CoreCompactParity.ts` replays the `safe` and `aggressive` cases
  through public compaction adapters and requires canonical parity.
- `test/wasm/CompactCreature.ts` also reads this fixture.
