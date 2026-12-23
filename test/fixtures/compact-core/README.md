# Compaction golden fixtures from NEAT-AI-core

These two JSON files are recorded answers from NEAT-AI-core's native
`compact_creature`. They are the reference for exact live WASM/native parity and
public compaction dispatch (Issue #4196). Canonical rewrites execute in Rust.

## Files

- `compact_wasm_parity.json`: 122 cases, including safe/aggressive/postPrune,
  malformed/refused requests, additive simplify, traced-constant and narrow
  graph operations, inward-role repair, the fixed-point cases and the 11
  `exactZero` finalisation cases (core Issue #967), and four `omitNoOpCreature`
  cases (core Issue #1065).
- `compact_unused_wasm_parity.json`: 15 cases. Groups `traceDependent` and
  `accepted`.

Each case is `{name, note, request, requestText, response}`. `request.creature`
is a `CreatureExport` in the UUID wire shape. `response` is either
`{ok, outcome, creature, steps, oldNeurons, provenance}` or a failure.

## Provenance

- Core repository paths: `neat-core/tests/golden/compact_wasm_parity.json` and
  `neat-core/tests/golden/compact_unused_wasm_parity.json`.
- Core revision: `5f2bb50ab3ab93cbdc3b4f6fed3e8bb5264b2fb9` (NEAT-AI-core
  Develop, refreshed for Issue #4316 to take core PRs #1071 and #1076 for core
  issue #1065; `compact_unused_wasm_parity.json` is unchanged since
  `8650112bdbbf14ce028ecbcc3664d0043ac6fc14`, refreshed for Issue #4296; earlier
  v0.38.1 `83b97ed` contained core PR #935 for issue #908 and core PR #968 for
  issue #967).
- Core issue #779 and PR #840 (stSoftwareAU/NEAT-AI-core).
- The requests were captured from the frozen TypeScript `buildSafeCompact` at
  NEAT-AI revision `60d6b4e5`.

## Maintenance

These files are vendored verbatim from NEAT-AI-core at the pinned revision. Do
not edit or reformat them by hand, because a hand edit would silently change
what the parity test treats as core's answer.

There is one deliberate exception: NEAT-AI no longer sends the trace-dependent
reconnect-draws field that core still accepts (and ignores) for ABI parity, so
that field is stripped from every `request` object and from every `requestText`
string in the unused fixture. Reapply the same mechanical strip after copying a
future verbatim refresh from core, until core stops accepting the field. Never
strip anything from `response` objects: they record what core actually answered.

## Readers

- `test/compact/CoreCompactParity.ts` replays the `safe` and `aggressive` cases
  through public compaction adapters and requires canonical parity.
- `test/wasm/CompactCreature.ts` also reads these fixtures.
