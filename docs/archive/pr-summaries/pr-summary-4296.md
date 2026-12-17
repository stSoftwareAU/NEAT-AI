# Document the Mish/Swish/GELU tail-error reproduction; defer the tests until neat-core has the fix (Issue #4296)

## Summary

Issue #4295 deleted the six Mish/Swish/GELU deep-negative-tail cases from
`test/methods/activations/VanishingGradientError.ts` along with the TypeScript
`calculateError`. Issue #4296 asks for them back, calling neat-core through
`calculateError(name, …)`. Against the pinned neat-core (`deno.json`
`neatCore.rev` `83b97ed`) all six fail, because the defect is in NEAT-AI-core's
`apply_calculate_error` (`neat-core/src/error.rs`). An earlier push of this PR
restored the six cases as permanently ignored tests. The review rejected that,
because an ignored test gives no regression protection and cannot be accepted as
a test change. This push removes them. The PR now carries no test or source
change: it records the reproduction and the verified core fix, and the
executable cases wait until a published core revision passes them. The issue
stays open: this is Part of #4296.

## Spec

### Intent and Rationale

- The defect is in NEAT-AI-core, not here. AGENTS.md principle 7 rules out a
  TypeScript fallback, so NEAT-AI cannot fix production behaviour on its own.
- No test is committed that cannot run. A red test would fail `./quality.sh` on
  every PR, and an ignored one protects nothing. The cases are added in the
  change that bumps `neatCore.rev` to a revision that passes them, so they are
  green from their first commit.

### Essential Design Decisions

- The reproduction targets are the removed tests' own: 0.5 at x = -10 and x =
  -5, and 1.0 at x = -20 and x = -10 for GELU. The issue's prose says
  `target = squash(x + 0.5)`, but that does not produce the issue's table: at
  the current pin it gives 0.63 for Swish at -10 and 2.39 for GELU at -5. At x =
  -20, and for GELU at -10, the raw error falls below `ERROR_EPSILON`, so it
  returns 0 on any core.
- The neat-core pin is not bumped to an unmerged NEAT-AI-core commit, because
  the guidelines forbid pulling a fix in early through a raw ref.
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
- **Push refused.** A run applied the patch to NEAT-AI-core `Develop@df832d1` on
  branch `fix/neat-ai-4296-calculate-error-tails` (commit `ce732ce`). `git push`
  was refused with
  `[PRE_PUSH_BLOCKED] CI's cargo checks cannot be reproduced locally: .github/workflows/discovery-gpu-off.yml: "(cd "${src}" && CARGO_TARGET_DIR=… cargo test --release --lib lifecycle_tests::)" cannot be reproduced faithfully`.
  The run's pre-push spec (`pre-push-spec.json`, keys `preFlightCommands`,
  `ciCargo`, `compareRef`) is built at run start from _NEAT-AI's_ workflows. Any
  push to NEAT-AI-core touches Rust, so from a NEAT-AI run it always fails. The
  gate was not bypassed.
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
  and GELU -6.33. With the change: 16 passed. With the targets above the fixed
  core returns 10.64 and 21.13 for Mish, 10.74 and 21.28 for Swish, and 5.67 and
  11.14 for GELU. `cargo test -p neat-core` passed,
  `cargo clippy -p neat-core --all-targets -- -D warnings` was clean, and
  `cargo fmt --all -- --check` reported no changes.
- **Reproduction at the current pin.** With the six cases restored and enabled,
  6 failed and 7 passed. Mish at -10 and -20 failed "error should be non-zero"
  (0). Swish at -10 and -20 and GELU at -5 failed "not be clamped to extreme,
  got -100". GELU at -10 failed "error should be non-zero" (0). These are
  exactly the issue's observed values.

## Evidence

Backend/test-only change, with no UI file. The diff against `Develop` is this
summary and the automatic patch-version increment in `deno.json`. No source or
test file differs from `Develop`.

- `deno test --allow-all test/methods/activations/VanishingGradientError.ts`:
  the seven existing tests, unchanged from `Develop`.

```mermaid
flowchart LR
    F["NEAT-AI-core fix<br/>(verified, push refused)"] -- "release + pin bump" --> W["neat-core WASM<br/>pin 83b97ed: 0 / -100 today"]
    W --> B["calculateError(name, …)<br/>src/wasm/ActivationMethods.ts"]
    B --> T["VanishingGradientError.ts<br/>6 tail cases added with the bump"]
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
- **missing** — `test/methods/activations/VanishingGradientError.ts` covers
  those cases again. — reviewer: missing — reason: the cases cannot pass until
  the pin includes the core fix, and an ignored test is not accepted. They are
  restored in the pin-bump change, using the targets and assertions recorded
  above.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — no test is skipped, weakened or removed against `Develop`. No
  TypeScript fallback for core-owned maths (principle 7). No source change.
  Australian English. NEAT vs NEAT-AI terminology. No forbidden imports.

## Test Plan

- No test file differs from `Develop`; the six restored cases that an earlier
  push added as ignored tests are removed. Test-change note (TDD rule 3): this
  PR removes no base test, and the six added tests were this PR's own earlier
  wording, so nothing from `Develop` is lost.
- The seven existing tests in
  `test/methods/activations/VanishingGradientError.ts` still pass.
- Follow-up, in the pin-bump change: add the six tail cases (`Mish`/`Swish` at
  -10 and -20, `GELU` at -5 and -10) and confirm they pass against the new pin
  before committing them.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
