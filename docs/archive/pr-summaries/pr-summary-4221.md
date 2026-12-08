# PR Summary — Issue #4221

## Summary

The package root `mod.ts` now exports the existing NEAT-AI-core neuron-pruning
bridge, `corePruneNeuron` (`src/wasm/WasmPruneNeuron.ts`, which calls Rust
`prune_neuron`, Issue #3975), together with its request and result types
(`PruneNeuronStats`, `PruneNeuronOutcome`, `PruneNeuronSuccess`,
`PruneNeuronRefusal`, `PruneReport`, `PruneBiasFold`, `PruneWeightShare`,
`PruneUncompensated`, `PruneProxyStats`) and the error it throws (`WasmError`,
`WasmErrorReason`). External callers that pick their own candidates, such as
Intelligent Design, can now pass a suspect hidden neuron and its measured mean
to core and get back the mean-compensated prune, without copying the graph
surgery. No pruning code changed. The bridge's code is untouched; only its
module doc comment was edited. Closes #4221.

## Spec

### Intent and Rationale

- The bridge already existed and was the fleet's only implementation. Exporting
  it unchanged satisfies the issue's "no new TypeScript algorithm, no fallback,
  no second pruning engine" without adding a wrapper.
- `WasmError` is exported as well. `corePruneNeuron` throws it
  (`MODULE_NOT_LOADED`, `INVALID_REQUEST`), so without the export an external
  caller could not use `instanceof` to tell a fault from a refusal.

### Essential Design Decisions

- I exported the existing binding as it is, including its two trailing
  injectable parameters (`pruneFn`, `loadError`). They default to the loader's
  own values, so external callers pass only `(creature, uuid, stats?)`.
- `PruneReport` (the base interface of `PruneNeuronSuccess`) is exported too, so
  the public success type doesn't reference a type that isn't exported.
- Refusals stay values (`{ ok: false, reason, message }`) and faults stay
  `WasmError` throws, exactly as the internal discovery path uses them.
- Core #908 (no fabricated zero-weight edges) needs no change here. The smoke
  test asserts that no result synapse is new and none has weight exactly zero.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@44dae0ee9fef — since
  2026-12-07T00:28:03Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**.
- The expected values in the smoke test come from running the real vendored WASM
  bundle on this fixture before the test was written. Input and output neurons
  both refuse with `PROTECTED_NEURON`. No statistics gives `NO_STATISTICS`. A
  `MAXIMUM` target gives `AGGREGATE_TARGET` even when a mean is supplied.
- This host had no `rust_scorer` binary, which `./quality.sh` requires. I built
  it from the sibling `NEAT-AI-scorer` checkout (`00734b0`) into a scratch
  target dir and passed it with `--rust-scorer-bin`.

## Evidence

This is a backend/library API change; nothing user-facing is rendered. The new
public-API smoke test, `test/wasm/PublicPruneNeuron.ts`, imports only from
`mod.ts`. It never calls the internal WASM init, so it also shows that importing
the package root is enough.

```mermaid
flowchart LR
  C["external caller<br/>(chooses a hidden UUID + measured mean)"] -->|"import from mod.ts"| B["corePruneNeuron"]
  D["discovery removal path"] --> B
  B -->|"JSON"| W["WASM prune_neuron (NEAT-AI-core)"]
  W -->|"rewrite + report, or refusal"| B
```

Docs updated:

- `docs/api/COMPUTE.md`: new "Compensated neuron pruning (core bridge)" section
  and exports list.
- `docs/api/ERRORS.md`: new `WasmError` section; the "all three classes"
  sentence now names four.
- `docs/API_REFERENCE.md`: table rows updated.
- `CHANGELOG.md`: entry under Unreleased → Added.

## Test Plan

Added `test/wasm/PublicPruneNeuron.ts`. Every test calls the real Rust
implementation through the public export:

- **Compensated bias:** with a measured mean of 0.4, output bias goes from 0.05
  to 0.15. The fold is reported (`weightSum` 0.25, `delta` 0.1, `exact` false)
  and `uncompensated` is empty. The pruned neuron and its synapses are gone, no
  edge is fabricated or left at zero weight, and the input export is not
  mutated.
- **Cascading cleanup:** an orphaned feeder (`hidden-2`) is removed and listed
  in `cascadeNeurons`.
- **Input/output protection:** `input-0` and `output-0` each return a
  `PROTECTED_NEURON` refusal with a message and no creature. Control: a hidden
  neuron in the same fixture prunes.
- **Uncompensated report:** the exact `NO_STATISTICS` entry when no mean is
  given (bias unchanged), and the exact `AGGREGATE_TARGET` entry for a `MAXIMUM`
  target even with a mean.
- **Surviving metadata:** creature tags, neuron tags and `frozen`, and synapse
  tags and `frozen` all survive on the remaining elements.
- **Fail loud:** a NaN mean throws the `WasmError` imported from `mod.ts`, with
  `INVALID_REQUEST`, and the message names `meanActivation`.

No existing test was edited.

Results on the final head:

- `deno test -A test/wasm/PublicPruneNeuron.ts test/wasm/PruneNeuron.ts test/architecture/PublicAPI.ts`:
  49 passed, 0 failed.
- `test/docs/ApiReferenceSplit.ts`, `test/docs/ApiReferenceSourceFacts.ts` and
  `test/docs/ErrorsDocMatchesValidationError.ts`: all passed.
- `./quality.sh --rust-scorer-bin=<built rust_scorer>`: exit 0, with
  `ok | 10864 passed (5 steps) | 0 failed | 55 ignored (23m21s)`.

Not done or not checked:

- No independent Spec/Standards reviewers were dispatched, because the issue has
  no acceptance-criteria heading.
- The new links to the emoji headings (the `WasmError` section in
  `docs/api/ERRORS.md` and the pruning section in `docs/api/COMPUTE.md`) follow
  GitHub's slug rule but were not checked against a rendered page.
- The "ship via ordinary release flow" step happens on merge, through the
  repository's auto-version and publish workflows.
