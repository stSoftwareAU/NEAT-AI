# PR Summary — Issue #4296

## Summary

`calculateError` for Mish, Swish and GELU deep in the negative tail now returns
a finite, positive, moderate error instead of 0 or the ±100 clamp. The fix is in
NEAT-AI-core (#1057), so this PR moves the `neatCore` pin to NEAT-AI-core
`8650112` (Develop) and restores the Mish, Swish and GELU cases that #4295
removed from `test/methods/activations/VanishingGradientError.ts`. Closes #4296.

The pin advance also brings NEAT-AI-core #1058 (inward synapses indexed once per
IF repair pass, for #4281 and #4283), and everything core merged since the old
pin `83b97ed` (v0.38.1). Five existing tests disagreed with the new core; each
is explained below.

## Spec

### Intent and Rationale

- Past the global minimum of Swish (x ≈ −1.2785), Mish (−1.1924) and GELU
  (−0.7525) the slope is negative, zero or underflows, so dividing by it gave
  the wrong direction, ±∞ (cleaned to 0) or the clamp. Core now returns
  `x* − x`, where `x*` is the exact pre-activation that produces the target on
  the reachable branch (see NEAT-AI-core
  `docs/archive/pr-summaries/pr-summary-1057.md`).
- The restored cases use the old targets (0.5 / 1.0). With the issue's literal
  `squash(x + 0.5)` the two activations at Swish −20, Mish −20 and GELU −10 are
  equal in f32, so 0 is the correct answer there.

### Essential Design Decisions

- **Test values are pinned, not just bounded.** Each restored case asserts the
  mpmath value within 1e-4, as well as finite, positive and below 90.
- **`CalculateErrorDerivativeFormula.ts`:** the derivative-formula check now
  skips points below each activation's minimum for Swish, Mish and GELU, since
  core deliberately no longer uses the formula there. Only GELU at x = −1 was
  affected. Every other point is still checked.
- **`FinaliseExactZero.ts`:** core removed the MEAN squash family-wide
  (NEAT-AI-core #975, approved by the owner; NEAT-AI already lists MEAN as
  retired). The aggregate case keeps IF, MINIMUM and MAXIMUM, and a new test
  asserts that a creature naming MEAN is refused.
- **Compaction golden fixtures:** refreshed verbatim from core at the new pin,
  with the documented `reconnectDraws` strip reapplied to the unused fixture
  (which then matches the old copy exactly). Core added five `_unfrozen` narrow
  operation cases; they fall in groups that `CoreCompactParity.ts` already skips
  with a reason, so its expected totals move from 128/58 to 133/63.
- **`PruneSynapse.ts`:** core now models frozen topology (NEAT-AI-core #964) and
  refuses a prune that touches a frozen neuron with `FROZEN_SYNAPSE`. The old
  test froze the output neuron the prune rewrites. It now freezes only the
  synapse the prune leaves alone (and checks its weight, tags and frozen flag
  survive), and a new test asserts the refusal.
- **`SubNeuron`:** core refuses to remove a frozen neuron, which used to throw
  out of `mutate()`. `SubNeuron` no longer picks a frozen neuron, and its orphan
  cascade leaves a frozen neuron in place so the existing frozen-structure guard
  reverts the mutation. No error is caught or hidden. A new test (every hidden
  neuron frozen → no change) fails without this and passes with it. Moving the
  frozen-structure check itself into core is #4338 and is not done here.

### Undiscoverable Facts

- `./build.sh --rev 8650112…` verified the bundle against the release sidecar.
- NEAT-AI-core #1062 (magnitude outlier repair exported to WASM, for #4340) is
  in the new bundle, but nothing in NEAT-AI calls it yet.

## Evidence

- Red first: with the old pin restored (`deno.json`, `wasm_activation/pkg`,
  `src/wasm/WasmBundleSha256.ts`), all six restored tail cases fail; with the
  new pin they pass.
- The new SubNeuron test and the existing "SubNeuron leaves frozen neurons and
  synapses in place" fail on the new pin without the `SubNeuron` change and pass
  with it.
- Full `./quality.sh` (native `rust_scorer` and the Backpropagation cdylib built
  from current Develop): see the PR description for the final run.
