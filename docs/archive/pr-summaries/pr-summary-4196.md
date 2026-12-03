# PR Summary — Issue #4196 (compaction migration 4A, stage 1)

## Summary

This PR lands the first stage the issue lays out: "First land adapter plus
shadow/differential tests". It adds one thin, fail-closed adapter over
NEAT-AI-core's `compact_creature` WASM export
(`src/wasm/WasmCompactCreature.ts`). The WASM loader now binds that export. The
PR also adds two test sets. The first replays every recorded native answer from
core through the adapter. The second compares today's TypeScript compaction with
those native answers and pins the cases where they differ.

The default is **not** switched. `Creature.compact()`, `compactVariants()` and
`compactUnused` still run the TypeScript passes. The pinned bundle (`deno.json`
`neatCore.rev` `1d44889e`) has no `compact_creature` export, and this container
cannot download the core release that does (see Undiscoverable Facts). Part of
#4196.

## Spec

### Intent and Rationale

- The issue puts the adapter and the shadow tests first and the default switch
  second. Only the first stage can be built and tested without the new bundle. A
  switch made now would make every compaction throw `MODULE_NOT_LOADED`.
- The adapter reuses the prune bridges' envelope (`callPrune`, the `required*`
  readers and `restoreCarriedMetadata` in `src/wasm/WasmPruneShared.ts`) instead
  of copying it. The only change there is that `callPrune`'s type constraint is
  relaxed to `{ creature: CreatureExport }`, the only field it reads.
- The tests' fake WASM function answers with core's real recorded native output
  (`neat-core/tests/golden/*`). It is not a fake written to expectation.

### Essential Design Decisions

- **Fail closed, no fallback.** A missing export throws `WasmError`
  `MODULE_NOT_LOADED`. Each of the following throws `INVALID_REQUEST`:
  - an answer that is not JSON;
  - a `malformed` failure;
  - a success with fields missing or of the wrong type;
  - an `outcome` other than `changed`/`noOp`;
  - a `provenance.mode` different from the requested mode.

  A refusal core understood comes back as `{ ok: false, reason, message }`. The
  adapter never hands back the input creature as a success.
- **No second opinion on core's rules.** The adapter does not check which fields
  are allowed in which mode (for example, `weightThreshold` outside `aggressive`
  mode). Core refuses such a request as malformed, and the adapter reports that
  as a bridge fault.
- **The loader binds the export defensively.** An older bundle without
  `compact_creature` leaves the pointer `null`, not `undefined`.
- **Divergences are a closed set.** `test/compact/CoreCompactParity.ts` asserts
  that the cases where TypeScript and core differ are exactly the cases in
  `KNOWN_DIVERGENCES`. Closing a divergence or opening a new one turns the test
  red, so the default switch has to deal with each one explicitly.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@f66caa577f4d — since
  2026-11-26T07:32:51Z (issue opened). The worker's check was unverified, so I
  ran it myself with
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-11-26T07:32:51Z&path=<p>"`
  for `src/Creature.ts`, `src/compact`, `src/compact/CompactCreature.ts`,
  `src/compact/CompactVariants.ts`, `src/compact/CompactUnused.ts` and
  `INTENT.md`. None of them has a commit since then. Classification:
  **actionable**.
- The dependency, NEAT-AI-core#779, is closed. Its PR NEAT-AI-core#840 merged
  `compact_creature` and the WASM export. The newest bundle release is
  `wasm-bundle-b71977584137a3a1d4e99108f0fff38bf836e5b7`, and its
  `neat-core/src/wasm_exports.rs` exports `compact_creature`.
- `./build.sh --rev b71977584137a3a1d4e99108f0fff38bf836e5b7` fails here: the
  container's proxy refuses `release-assets.githubusercontent.com`
  (`curl: (56) CONNECT tunnel failed, response 403`). `build.sh` printed
  `BUILD_STATUS=upstream-unresolved` and left the pin and the vendored bundle
  untouched. `gh release download` fails the same way.
- The differential test found a divergence core does not document. Core folds a
  constant into a LOGISTIC neuron to bias `0.4053196370601654`. TypeScript's
  double-precision sigmoid gives `0.40531961697461105`, about 2e-8 away. This
  looks like single-precision (f32) arithmetic in core's fold, and the default
  switch has to settle it. The documented divergence `constant_merge_surplus`
  also shows up.

## Evidence

Backend-only change: no UI files.

```mermaid
flowchart LR
  T["Creature.compact / compactVariants /<br/>compactUnused (TypeScript, still default)"]
  A["coreCompactCreature<br/>src/wasm/WasmCompactCreature.ts"]
  L["getCompactCreatureFn()<br/>null on the pinned bundle"]
  W["WASM compact_creature<br/>(core ≥ b719775)"]
  G[("test/fixtures/compact-core<br/>core's recorded native answers")]
  A --> L --> W
  G -. replay .-> A
  G -. differential .-> T
```

- `test/wasm/CompactCreature.ts` covers the adapter.
  - It replays all 94 recorded cases. For each one it asserts that the adapter
    sent exactly the recorded request, and that it read the outcome, steps,
    `oldNeurons`, creature counts, `unityConstant`, the malformed-request throw
    and the `INVALID_CREATURE` refusal correctly.
  - It covers fail-closed `MODULE_NOT_LOADED`, four malformed answers (each
    paired with the valid control), no mutation of the input, and tag
    restoration.
- `test/compact/CoreCompactParity.ts` compares the 25 safe and 25 aggressive
  cases. It pins four divergences:
  - `safe/constant_transitive_fold` and `aggressive/constant_transitive_fold`
    (the LOGISTIC bias, about 2e-8);
  - `safe/constant_merge_surplus` and `aggressive/constant_merge_surplus`
    (core's documented cleanup rewrite).

  The executor first ran the mode tests with an empty divergence map. They
  failed, listing exactly those four cases. Once the map was filled in, they
  passed.

## Acceptance Criteria

- **missing** — "then switch default once all existing tests and performance
  gates pass" — reason: the pinned bundle does not export `compact_creature`,
  and the release that does cannot be fetched from this container (proxy 403 on
  the release-asset host). A run that can pin
  `wasm-bundle-b71977584137a3a1d4e99108f0fff38bf836e5b7` (or newer) can route
  the callers through `coreCompactCreature`. That run must also deal with the
  four pinned divergences.
- **missing** — "Route all migrated compact/simplify/unused/variant paths
  through one thin WASM/native adapter, using latest merged core release and
  real pinned artifacts" — reason: the adapter exists, but nothing calls it yet,
  and the core pin is not advanced, for the same download reason.
- **missing** — "Keep original implementation only temporarily as a test oracle
  (not runtime fallback)" — reason: TypeScript is still the runtime default
  until the switch. It is already the oracle in
  `test/compact/CoreCompactParity.ts`.
- **missing** — "Verify evolution/training, workers, timeouts and full scoring
  non-regression" — reason: nothing to verify until the default switches.
  Running the full suite also needs `rust_scorer`, which this host does not
  have.

## Test Plan

- New: `test/wasm/CompactCreature.ts`, `test/compact/CoreCompactParity.ts`, and
  the fixtures in `test/fixtures/compact-core/`, copied verbatim from
  NEAT-AI-core at `b719775`. No existing test was edited.
- `deno test -A --parallel test/compact/*.ts test/wasm/*.ts
  test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`:
  `ok | 1016 passed | 0 failed | 7 ignored`. One of the ignored tests is the new
  live-bundle test. Its name carries the reason ("pinned bundle does not export
  compact_creature yet"), and it starts running once the pin moves. Because it
  has never run against a real export, its comparison code is not yet exercised.
- The prune bridges still pass after the `callPrune` type change:
  `test/wasm/PruneNeuron.ts` (20 passed) and `test/wasm/PruneSynapse.ts` (19
  passed).
- `./quality.sh --skip-tests < /dev/null` exited 0: format, lint, bash syntax,
  type check of every file, and WASM sync (the pin is unchanged).

<!-- vibe-quality-gate-skipped reason="the full ./quality.sh test lane fails its pre-flight on this host: Native rust_scorer is not on PATH. Ran ./quality.sh --skip-tests (exit 0) and the affected test/compact and test/wasm suites (1016 passed, 0 failed) instead" -->

Not done or not checked: the default switch, the core pin bump, the full test
suite, and the scoring, worker and timeout non-regression runs. The live-bundle
shadow test has not run against a real export.
