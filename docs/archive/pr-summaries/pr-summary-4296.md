# Restore the Mish/Swish/GELU tail cases in VanishingGradientError.ts (Issue #4296)

## Summary

Restores the six Mish/Swish/GELU deep-negative-tail cases that #4295 deleted
from `test/methods/activations/VanishingGradientError.ts`. They now call
`calculateError(name, …)` from `src/wasm/ActivationMethods.ts`. All six still
fail against the pinned neat-core (`deno.json` `neatCore.rev` `83b97ed`), so
they are ignored through one switch, `AWAITING_CORE_TAIL_FIX = true`. The fix
itself belongs in NEAT-AI-core, and this run could not push it there: the
worker's pre-push gate refused the push (see Undiscoverable Facts). Part of
#4296.

## Spec

### Intent and Rationale

- The defect is in NEAT-AI-core's `apply_calculate_error`
  (`neat-core/src/error.rs`). AGENTS.md principle 7 rules out a TypeScript
  fallback, so NEAT-AI cannot fix production behaviour on its own.
- The restored cases are committed now so the regression guard exists the moment
  the pin moves. Turning them on is a one-line change,
  `AWAITING_CORE_TAIL_FIX = false`. The repo already uses this pattern:
  `EXPECT_POST_FIX_HEAP_PROPAGATION` in
  `test/ErrorGuidedStructuralEvolution/DiscoveryWorkerHeapLimit.ts`.

### Essential Design Decisions

- The targets are the removed tests' own: 0.5 at x = -10 and x = -5, and 1.0 at
  x = -20 and x = -10 for GELU. The issue table's 0 and -100 values come from
  these targets. The issue's prose says `target = squash(x + 0.5)`, but that
  target does not produce the table: at the current pin it gives 0.63 for Swish
  at -10 and 2.39 for GELU at -5. At x = -20, and for GELU at -10, the raw error
  falls below `ERROR_EPSILON`, so it returns 0 on any core.
- The cases stay ignored rather than red, because a red test would fail
  `./quality.sh` on every PR until the core pin moves. The neat-core pin is not
  bumped to an unmerged NEAT-AI-core commit, because the guidelines forbid
  pulling a fix in early through a raw ref.
- The NEAT-AI-core fix was prepared and verified but not pushed. In Mish, Swish
  and GELU it takes the `raw_error / slope` step only when `slope > 1e-2`. Below
  that it uses `apply_unsquash(type, target, NaN) - current_value`, where the
  NaN hint starts Newton on the principal branch. The patch is in the first
  comment on #4296.

### Undiscoverable Facts

- `Intent revalidation: review — reviewed Develop@a8458afba7e2 — since 2026-12-16T12:46:56Z (issue opened) — 2 overlapping, 0 cited by an owner, 0 delivered by this issue`.
  Classification: **actionable**. Both listed commits are the #4295 deletion
  (#4297, #4313) that removed these cases and opened this issue. Neither one
  fixes the tail error.
- **Push refused.** This run applied the patch to NEAT-AI-core `Develop@df832d1`
  on branch `fix/neat-ai-4296-calculate-error-tails` (commit `ce732ce`).
  `git push` was refused with
  `[PRE_PUSH_BLOCKED] CI's cargo checks cannot be reproduced locally: .github/workflows/discovery-gpu-off.yml: "(cd "${src}" && CARGO_TARGET_DIR=… cargo test --release --lib lifecycle_tests::)" cannot be reproduced faithfully`.
  The run's pre-push spec (`pre-push-spec.json`, keys `preFlightCommands`,
  `ciCargo`, `compareRef`) is built at run start from _NEAT-AI's_ workflows. Any
  push to NEAT-AI-core touches Rust, so from a NEAT-AI run it always fails. This
  is the third run to hit the same refusal. The gate was not bypassed.
- **Owning repository for the blocker.** stSoftwareAU/VibeCoder
  `worker/deno/lib/pre_push_gate.ts`, the ciCargo scan, together with the writer
  of `pre-push-spec.json`. A push to a cross-repo dependency should be checked
  against that dependency's own workflows. No open VibeCoder issue tracks this.
  An operator can file one with the worker's `route-issue` command. This run's
  `gh` writes reach only NEAT-AI.
- **Fix results in NEAT-AI-core.**
  `cargo test -p neat-core --test error_calculate` without the `error.rs`
  change: 8 failed. Mish returned 0 at -10 and -20. Swish returned -100 at -10
  and -20. GELU returned -100 at -5 and 0 at -10. At -2, Swish returned -8.13
  and GELU -6.33. With the change: 16 passed. With this PR's targets the fixed
  core returns 10.64 and 21.13 for Mish, 10.74 and 21.28 for Swish, and 5.67 and
  11.14 for GELU. `cargo test -p neat-core` passed,
  `cargo clippy -p neat-core --all-targets -- -D warnings` was clean, and
  `cargo fmt --all -- --check` reported no changes.

## Evidence

Backend/test-only change, with no UI file.

- `deno test --allow-all test/methods/activations/VanishingGradientError.ts`: 7
  passed, 0 failed, 6 ignored.
- The same file run with `AWAITING_CORE_TAIL_FIX = false` against the current
  pin: 6 failed, 7 passed. Mish at -10 and -20 failed "error should be non-zero"
  (0). Swish at -10 and -20 and GELU at -5 failed "not be clamped to extreme,
  got -100". GELU at -10 failed "error should be non-zero" (0). These are
  exactly the issue's observed values.

```mermaid
flowchart LR
    T["VanishingGradientError.ts<br/>6 tail cases (ignored)"] --> B["calculateError(name, …)<br/>src/wasm/ActivationMethods.ts"]
    B --> W["neat-core WASM<br/>pin 83b97ed: 0 / -100"]
    F["NEAT-AI-core fix<br/>(verified, push refused)"] -. "release + pin bump" .-> W
    W -. "then set AWAITING_CORE_TAIL_FIX = false" .-> T
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **missing** — `calculateError` for Mish/Swish/GELU at the x values above
  returns a finite error whose sign matches `target − current` in value space,
  not 0 or the ±100 clamp. — reviewer: missing — reason: external: the fix is in
  NEAT-AI-core `neat-core/src/error.rs` (patch verified, in the first #4296
  comment). Pushing it from a NEAT-AI run is refused by the VibeCoder pre-push
  gate, which scans NEAT-AI's workflows. An operator must land that patch in
  NEAT-AI-core, or fix `worker/deno/lib/pre_push_gate.ts` so a dependency push
  is checked against the dependency's own workflows. After that, `neatCore.rev`
  is bumped through `./build.sh`.
- **partial** — `test/methods/activations/VanishingGradientError.ts` covers
  those cases again. — evidence:
  `test/methods/activations/VanishingGradientError.ts` (the six
  `… uses fallback at x = …` tests) — reviewer: partial — reason: the cases are
  restored and seen failing against the current pin, but they stay ignored until
  the pin includes the core fix. What remains is to set
  `AWAITING_CORE_TAIL_FIX = false` in the pin-bump change.
- **unrequested** — the `AWAITING_CORE_TAIL_FIX` switch and the rewritten header
  comment that describes it — reviewer: unrequested — reason: these let the
  restored cases land before the core fix without failing the gate. The header
  previously said the cases were removed, which is no longer true.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — the restored cases are ignored, so the requirement is only
  half delivered (principles 2 and 6: fix the canonical implementation in core
  first) — evidence: `test/methods/activations/VanishingGradientError.ts:29` —
  reason: required by #4296. The core fix cannot be pushed from this run, so the
  shortfall is recorded as missing/partial above, and this PR is Part of #4296,
  not a closing PR.
- **clean** — no timing APIs or `Deno.env` changes in tests. The tests check
  behaviour, using returned values only. No TypeScript fallback for core-owned
  maths (principle 7). Australian English. NEAT vs NEAT-AI terminology. No
  forbidden imports. The pinned SHA quoted in the comment matches `deno.json`.
  The existing ELU, SELU and normal-region tests are unchanged. The reviewer
  also noted, as optional, that the names "uses fallback" and the SHA in the
  comment may go stale. The names are kept as the original tests had them.

## Test Plan

- Modified `test/methods/activations/VanishingGradientError.ts`: added six tests
  (Mish -10/-20, Swish -10/-20, GELU -5/-10), each gated by
  `ignore: AWAITING_CORE_TAIL_FIX`. No existing test or assertion is changed or
  removed. Only the header comment is reworded, because it said the cases had
  been removed.
- Red check: with the switch `false`, all six fail against pin `83b97ed` with
  the issue's 0 and -100 values (see Evidence). With the switch `true`: 7
  passed, 6 ignored.
- `./quality.sh --skip-discovery < /dev/null` on the final code commit
  `a7334fc`: exit 0, `ok | 9827 passed (2 steps) | 0 failed | 51 ignored`.
  Discovery was skipped because the first full run built the sibling
  NEAT-AI-Discovery library and then stopped with
  `❌ Discovery library file not found`, a worker environment fault. The sibling
  NEAT-AI-scorer and NEAT-AI-Backpropagation checkouts the gate requires were
  cloned next to the worktree for this run.

<!-- vibe-quality-gate-skipped reason="discovery step only: ./quality.sh ran with --skip-discovery because the built sibling discovery library was not found in this container; every other step and all tests passed" -->

🤖 Generated with [Claude Code](https://claude.com/claude-code)
