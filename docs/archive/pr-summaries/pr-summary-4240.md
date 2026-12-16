## Summary

`trainDir` now trains a creature with frozen neurons or synapses in Rust. It no
longer refuses it with `FROZEN`. NEAT-AI-Backpropagation 0.1.63 (#241, merged)
leaves each frozen bias and weight bit-identical and keeps the marks, while the
rest of the creature trains. Transfer learning (`importCheckpoint` with
`freezeHidden`) therefore fine-tunes without first calling `unfreezeAll()`. A
loaded library older than 0.1.63 would move frozen values, so it is still
refused with `FROZEN` before anything is sent to it, and the message names the
version to update to.

CI builds the trainer at `39ff513` (0.1.63). The native-backprop job now runs
the frozen-training test against that engine. The workflow validator requires
coverage.yaml to build that same engine, so a pin that predates frozen support
fails CI directly.

With this PR, every acceptance criterion of the issue is met. Steps 3 and 4
merged earlier here (#4249, #4252). Step 1 merged in NEAT-AI-core (#950, #957)
and step 2 in NEAT-AI-Backpropagation (#234, #235). Closes #4240.

## Spec

### Intent and Rationale

- Before #4252, TypeScript training honoured frozen genes. When training became
  Rust-only, frozen creatures were refused, which broke fine-tuning in transfer
  learning. The issue's constraint is that every case is "handled in Rust or
  fail[s] loudly". Now that the Rust trainer models freezing, the case is
  handled in Rust rather than refused.
- The library advertises no `frozen` capability, so its crate version decides.
  `FROZEN_MIN_VERSION = "0.1.63"`, because builds just before #241 also report
  0.1.62.

### Essential Design Decisions

- A version that does not parse counts as an old library, so the request is
  refused rather than allowed to move frozen values (`keepsFrozenValues` in
  `src/architecture/training/NativeBackpropLibrary.ts`).
- The frozen check (`assertLibraryKeepsFrozen`) runs inside
  `assertRustTrainDirReady`, after the library-availability check and before
  anything is sent. A refused creature is left untouched.
- The coverage `ENGINE_REV` must equal native-backprop's `NEW_ENGINE_REV`. That
  is the engine the frozen-training test runs against.

### Undiscoverable Facts

- Intent revalidation record, first line: "Intent revalidation: review —
  reviewed Develop@456a319d82a9 — since 2026-12-09T21:00:10Z (issue opened) — 9
  overlapping, 0 cited by an owner, 1 delivered by this issue — INCOMPLETE".
  Classification: **partially superseded**. The listed commits and #4249, #4252,
  NEAT-AI-core #950 and #957, and NEAT-AI-Backpropagation #234 and #235 already
  deliver every criterion. The independent remainder is the `FROZEN` refusal,
  which #4252 added. The record was incomplete, so I listed the commits myself
  with `gh api …/commits?sha=Develop&since=…&path=…` for
  `RustTrainDirBridge.ts`, `NativeBackpropLibrary.ts`, `NeuronPropagation.ts`,
  `WasmTopologicalBackprop.ts` and `INTENT.md` (no INTENT.md commits). None
  contradicts the issue.
- NEAT-AI-core `Develop` `neat-core/src/topological_backprop.rs` defines
  `PropagateOutcome` with only `Skipped`, `NoChange` and `Standard`. `Special`
  appears only in the module comment that records its removal. This was checked
  with `gh api` in this run.
- The library built from NEAT-AI-Backpropagation `39ff513` reports version
  0.1.63. The real-engine frozen test passes against it, and that test would
  fail if the version gate refused it.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart LR
    T[trainDir] --> R{assertRustTrainDirReady}
    R -->|library missing| E1[RustTrainDirError]
    R -->|frozen part + library < 0.1.63| E2[RustTrainDirError FROZEN]
    R -->|otherwise| N[Rust trainer: frozen bias/weight bit-identical, rest trains]
```

- Red on base: with `src/` restored from `origin/Develop`, the three
  `test/transfer/Checkpoint.ts` frozen and transfer-learning tests failed with
  `RustTrainDirError: … a creature with a frozen synapse is not supported` and
  `… frozen neuron is not supported`, against the real 0.1.63 library. At the
  head they pass. `test/architecture/training/RustTrainDirFrozen.ts` does not
  type-check on base (`FROZEN_MIN_VERSION` and `frozen` are new).

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — `grep -rn "propagate(" src --include=*.ts` finds no backprop
  implementation, only calls into WASM/FFI — evidence: the grep prints nothing
  at the head; delivered by #4252 — reviewer: met
- **met** — `PropagateOutcome::Special` no longer exists in neat-core —
  evidence: NEAT-AI-core#957 (merged 2026-12-13). NEAT-AI-core `Develop`
  `neat-core/src/topological_backprop.rs` `enum PropagateOutcome` has no
  `Special` variant — reviewer: missing — reason: the reviewer said it "cannot
  be checked from this repo or diff". I read the NEAT-AI-core file on `Develop`
  with `gh api` in this run.
- **met** — Every `trainDir` call runs in Rust, or fails loudly. There is no
  TypeScript fallback. — evidence: `src/architecture/Training.ts`
  (`prepareTrainDir` → `assertRustTrainDirReady`);
  `test/architecture/training/RustTrainDirFrozen.ts` (an old library refuses
  with `FROZEN` and sends nothing) — reviewer: met
- **met** — Each of the four steps ships as its own PR, so the changes can be
  merged one at a time — evidence: step 1 NEAT-AI-core #950 and #957; step 2
  NEAT-AI-Backpropagation #234 and #235; step 3 #4249; step 4 #4252. All are
  merged and no PR mixes two steps — reviewer: partial — reason: the reviewer
  said steps 3 and 4 shipped separately and that "nothing in this diff advances
  it". The criterion is about how the steps shipped, and every step has now
  merged as its own PR.
- **unrequested** — frozen creatures train in Rust instead of being refused
  (`FROZEN_MIN_VERSION`, `nativeBackpropFrozenCapability`,
  `assertLibraryKeepsFrozen`) — reviewer: unrequested — reason: #4252's `FROZEN`
  refusal replaced the frozen-gene support of the deleted TypeScript trainer.
  The issue's constraint asks for every case to be handled in Rust; this
  restores the case in Rust.
- **unrequested** — CI `ENGINE_REV` and `NEW_ENGINE_REV` moved to `39ff513`
  (0.1.63) — reviewer: unrequested — reason: needed so CI trains frozen
  creatures on a library that keeps them.
- **unrequested** — the transfer-learning test no longer calls `unfreezeAll()`
  and asserts that frozen biases are kept — reviewer: unrequested — reason:
  follows from the frozen change. The test now covers fine-tuning with a frozen
  hidden layer.
- **unrequested** — version 9.1.24 → 9.1.25 and the `CHANGELOG.md` entry —
  reviewer: unrequested — reason: the repository's routine version and changelog
  housekeeping for a behaviour change.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repository has no `CODING-STANDARDS.md`. The reviewer was given `AGENTS.md`
and `docs/ENGINEERING_PRINCIPLES.md` instead.

- **violation** — workflow invariant documented but not validated: the new
  engine pin is load-bearing, but the validators only checked it was a 40-hex
  SHA, and native-backprop did not run the frozen test — evidence:
  `.github/workflows/coverage.yaml:91` — reason: fixed in this diff.
  `.github/workflows/native-backprop.yml` now runs
  `test/architecture/training/RustTrainDirFrozen.ts`.
  `test/ci/NativeBackpropWorkflow.ts` now requires coverage `ENGINE_REV` to
  equal `NEW_ENGINE_REV`, with a positive test and a negative LEGACY-pin test.
- **clean** — every changed test expectation fails without its code; no
  named-but-absent test; the test double is not more permissive than the real
  library; no timing APIs in `test/`; behaviour, not implementation (principle
  3); no fallback (principle 7); typed `RustTrainDirError`; neuron UUID and
  semantic-version invariants untouched; no `console.*` or `Deno.env.set`;
  Australian English; no stale "training refuses frozen" docs. Neither standards
  document names a review-only rule.

## Test Plan

- Added `test/architecture/training/RustTrainDirFrozen.ts`. It covers the
  version gate (at, above and below `FROZEN_MIN_VERSION`, and unparseable), the
  `FROZEN` refusal for a frozen neuron and a frozen synapse on an older library
  (nothing sent, creature unchanged), and real training that keeps frozen values
  bit-identical while the rest trains.
- Edited `test/transfer/Checkpoint.ts`: "training refuses frozen
  synapses/neurons" became "training keeps frozen synapses' weights and marks"
  and "… neurons' biases and marks". The refusal is obsolete because
  NEAT-AI-Backpropagation 0.1.63 models freezing. The required behaviour (frozen
  values never move) is still asserted, and the tests now also assert that the
  unfrozen parts trained. The transfer-learning test drops `unfreezeAll()` and
  asserts that the frozen hidden biases and marks survive fine-tuning.
- Edited `test/architecture/training/RustTrainDirBridge.ts`: removed the two
  `FROZEN` refusal cases. A frozen creature on a current library is no longer
  refused. The refusal on an older library is covered by the cases in
  `test/architecture/training/RustTrainDirFrozen.ts`.
- Edited `test/ci/NativeBackpropWorkflow.ts`: the file-list test also requires
  `RustTrainDirFrozen.ts` (existing three files kept). Added "coverage.yaml
  builds the native workflow's NEW engine" and "a coverage.yaml pinned to the
  LEGACY engine is rejected".
- Ran `deno test -A --preload test/_preload.ts` on
  `test/architecture/training/RustTrainDirFrozen.ts`,
  `test/architecture/training/RustTrainDirBridge.ts` and
  `test/transfer/Checkpoint.ts`, against a library built from
  NEAT-AI-Backpropagation `39ff513`: 41 passed, 0 failed.
- Ran `test/ci/NativeBackpropWorkflow.ts` and `test/ci/CoverageBackpropEnv.ts`:
  13 passed, 0 failed.
- Ran `./quality.sh` on the final code commit, with that library and a locally
  built `rust_scorer` (NEAT-AI-scorer `Develop` tip): 9,812 passed, 0 failed, 45
  ignored.
