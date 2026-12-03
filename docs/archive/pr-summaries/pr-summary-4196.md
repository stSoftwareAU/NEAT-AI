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
- **Divergences are a closed set, pinned to their exact differences.**
  `test/compact/CoreCompactParity.ts` asserts that the cases where TypeScript
  and core differ are exactly the cases in `KNOWN_DIVERGENCES`. Each entry also
  pins the complete list of diff lines its case may show (the one `output-0`
  bias pair for the fold cases, the extra `const-d` neuron and its synapse for
  the merge cases). An object present on one side only is pinned with its full
  values (`const-d` as a constant with no squash and bias 0.25, its synapse with
  weight 0.9), so a changed bias or weight on the retained constant fails too.
  Closing a divergence, opening a new one, or widening a known one (a larger
  wrong bias, a missing neuron, an extra synapse) turns the test red, so the
  default switch has to deal with each one explicitly.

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
    sent exactly the recorded request. For a success it compares, against core's
    recorded answer, the outcome, every decoded step in full (`rule`,
    `removedNeurons`, `rescaledNeurons`, `synapsesBefore`, `synapsesAfter`),
    `oldNeurons`, `provenance.mode`, `provenance.sourceRevision`,
    `provenance.crateVersion`, the whole compacted creature and `unityConstant`.
    It also checks the malformed-request throw and the `INVALID_CREATURE`
    refusal.
  - No recorded answer carries a `crateVersion`, so a separate probe checks that
    a string `crateVersion` is passed through and a non-string one is dropped.
  - It covers fail-closed `MODULE_NOT_LOADED`, four malformed answers (each
    paired with the valid control), no mutation of the input, and tag
    restoration.
  - Red check: setting every decoded step's `rule` to `"x"` in `readSuccess`
    failed 64 of the replay cases. Setting `provenance.sourceRevision` to
    `"bogus"` failed 90. With the adapter restored, the file passes (103 passed,
    1 ignored).
- `test/compact/CoreCompactParity.ts` compares the 25 safe and 25 aggressive
  cases. It pins four divergences:
  - `safe/constant_transitive_fold` and `aggressive/constant_transitive_fold`
    (the LOGISTIC bias, about 2e-8);
  - `safe/constant_merge_surplus` and `aggressive/constant_merge_surplus`
    (core's documented cleanup rewrite).

  Each pinned case lists its exact diff lines, including the type, squash, bias
  and weight of any neuron or synapse that exists on one side only, so any
  further difference inside a known case fails too.

  The executor first ran the mode tests with an empty divergence map. They
  failed, listing exactly those four cases. Once the map was filled in, they
  passed.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — "First land adapter plus shadow/differential tests" — evidence:
  `src/wasm/WasmCompactCreature.ts`, `src/wasm/WasmModuleLoader.ts`
  (`getCompactCreatureFn`),
  `test/wasm/CompactCreature.ts::coreCompactCreature
  replays <case> as core answered it`,
  `test/compact/CoreCompactParity.ts` — reviewer: met
- **missing** — "then switch default once all existing tests and performance
  gates pass" — reviewer: missing — reason: `Creature.compact()`,
  `compactVariants()` and `compactUnused` still run the TypeScript passes. The
  pinned bundle has no `compact_creature`, and the release that does
  (`wasm-bundle-b71977584137a3a1d4e99108f0fff38bf836e5b7`) still cannot be
  downloaded here: `gh release download` was retried on 2026-12-03 and got
  `Forbidden` from `release-assets.githubusercontent.com`.
- **missing** — "Route all migrated compact/simplify/unused/variant paths
  through one thin WASM/native adapter, using latest merged core release and
  real pinned artifacts" — reviewer: missing — reason: the adapter exists, but
  nothing in `src/` or `mod.ts` calls it yet. `deno.json` `neatCore.rev` is
  still `1d44889e`, because the same download is blocked.
- **partial** — "Keep original implementation only temporarily as a test oracle
  (not runtime fallback)" — evidence: `test/compact/CoreCompactParity.ts` —
  reviewer: partial — reason: TypeScript is already the oracle in the
  differential test, but it is still the only runtime implementation until the
  switch.
- **missing** — "Verify evolution/training, workers, timeouts and full scoring
  non-regression" — reviewer: missing — reason: no such run is possible until
  the default switches. The full suite also needs `rust_scorer`, which this host
  does not have.
- **partial** — "Fail closed, keep original candidate, no silent fallback" —
  evidence:
  `test/wasm/CompactCreature.ts::coreCompactCreature fails closed
  with MODULE_NOT_LOADED and the loader's cause`
  and the `INVALID_REQUEST` probes — reviewer: partial — reason: the adapter
  fails closed, but keeping the original candidate is the caller's job, and
  there is no caller yet.
- **met** — "Preserve Creature.compact(), compactVariants(), return types, tags,
  UUID/score cache invalidation, options, trace semantics and public exports" —
  evidence: none of these is touched; tag restoration is tested in
  `test/wasm/CompactCreature.ts::coreCompactCreature: restores neuron and
  creature tags core dropped`
  — reviewer: met (trivially, since nothing is switched)
- **met** — "no new compaction rules" — evidence: the diff adds no rule logic;
  core owns the rules — reviewer: met
- **partial** — "All existing tests must pass" — evidence: the targeted suites
  pass (see Test Plan) — reviewer: partial — reason: the full suite was not run,
  because the `./quality.sh` test lane needs `rust_scorer`.
- **met** — "independently mergeable" — evidence: the change only adds code and
  does not change behaviour — reviewer: met

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

There is no `CODING-STANDARDS.md`. The reviewer checked the diff against
`AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`.

- **violation** — ENGINEERING_PRINCIPLES §6 (finish each step) and §4 (one
  implementation owner) — evidence: `src/wasm/WasmCompactCreature.ts`
  (`coreCompactCreature`) — reason: not fixed. This is a partial migration: the
  adapter lands with no production caller, for the bundle-download reason above.
- **violation** (minor) — DOC_STYLE rule 1 (define each acronym at first use) —
  evidence: `test/fixtures/compact-core/README.md:3` and `:16` — reason: not
  fixed. "JSON", "UUID" and "TS" are not expanded, which matches the sibling
  fixture READMEs.
- **violation** — doc accuracy — evidence: `src/wasm/WasmCompactCreature.ts`
  `CoreCompactSuccess.provenance.sourceRevision` — reason: fixed in this diff.
  The comment called the field the core revision that answered. In every
  recorded answer it is the NEAT-AI commit `60d6b4e5`. (The spec reviewer raised
  this one.)
- **clean** — no TypeScript fallback (principle 7); typed `WasmError` only; no
  `console.*` in `src/`; Australian English; no timing APIs or `Deno.env.set` in
  tests; behaviour-level assertions; UUID-only wire format; the prune envelope
  is reused, not copied; semantic version and neuron UUIDs untouched.

## Test Plan

- `deno test -A test/wasm/CompactCreature.ts test/compact/CoreCompactParity.ts`
  at the head: `ok | 106 passed | 0 failed | 1 ignored`.
- New: `test/wasm/CompactCreature.ts`, `test/compact/CoreCompactParity.ts`, and
  the fixtures in `test/fixtures/compact-core/`, copied verbatim from
  NEAT-AI-core at `b719775`. No existing test was edited.
- `deno test -A --parallel test/compact/*.ts test/wasm/*.ts
  test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`:
  `ok | 1017 passed | 0 failed | 7 ignored`. One of the ignored tests is the new
  live-bundle test. Its name carries the reason ("pinned bundle does not export
  compact_creature yet"), and it starts running once the pin moves. Because it
  has never run against a real export, its comparison code is not yet exercised.
- The prune bridges still pass after the `callPrune` type change:
  `test/wasm/PruneNeuron.ts` (20 passed) and `test/wasm/PruneSynapse.ts` (19
  passed).
- `./quality.sh --skip-tests < /dev/null` exited 0: format, lint, bash syntax,
  type check of every file, and WASM sync (the pin is unchanged).

<!-- vibe-quality-gate-skipped reason="the full ./quality.sh test lane fails its pre-flight on this host: Native rust_scorer is not on PATH. Ran ./quality.sh --skip-tests (exit 0) and the affected test/compact and test/wasm suites (1017 passed, 0 failed) instead" -->

Not done or not checked: the default switch, the core pin bump, the full test
suite, and the scoring, worker and timeout non-regression runs. The live-bundle
shadow test has not run against a real export.
