## Summary

Part of #4464

Restore `SUB_BACK_CONN` to its canonical core owner. `SubBackCon` is again a
thin `CoreMutationOperator` subclass; `CoreMutationName` includes it. Remove the
TypeScript candidate-selection detour and its shared pruning base, and restore
`SubConnection` to its existing implementation.

The intended direction correction changes evolution of recurrent creatures
(`Mutation.ALL`); the default `Mutation.FFW` excludes this operator. That
correction is not yet delivered by the pinned core bundle.

## Acceptance Criteria

- **missing** — `SUB_BACK_CONN` removes connections from a later neuron to an
  earlier one, and only those. — reason: blocked: stSoftwareAU/NEAT-AI-core#1109
  — canonical fix is open; consume its released bundle after it lands.
- **partial** — NEAT-AI's tests and recorded cases change the direction on
  purpose, and the PR says evolution of recurrent creatures changes. — reason:
  corrected fixtures remain, but must be verified against the released corrected
  core.
- **met** — a test with one backward and one forward connection, where only the
  backward one may go. — evidence:
  `test/mutate/SubBackCon.ts::SubBackCon - removes the backward connection, never the forward one`.

## Evidence

- #4464: SUB_BACK_CONN removes forward connections, so nothing removes a
  backward one.
- `gh pr view 1109 --repo stSoftwareAU/NEAT-AI-core` reports OPEN at
  `8c8cb504515382c9f9bafe01b670c2ecde6244fa`. Its diff changes
  `Graph::back_connections` to `from > to`, with both ends in focus, and routes
  removal through core pruning. No duplicate dependency PR is needed.
- The restored identity assertion first failed on this PR's TypeScript detour:
  `test/mutate/RustMutationParity.ts`: 45 passed, 4 failed with
  `a neuron that stayed was replaced`. This is evidence against the reviewed
  implementation, not a red run on Develop.

## Test Plan

- Preserve all direction, focus, frozen, IF-role and memetic regression tests in
  `test/mutate/SubBackCon.ts`, and the Mutator coverage in
  `test/creature/CreatureMutations.ts`.
- Restore the unconditional surviving-neuron object identity assertion in
  `test/mutate/RustMutationParity.ts` for both operators. No assertion is
  skipped or weakened. Corrected recorded answers remain pending validation
  against the upstream release; they are not regenerated from faulty core.
- Final targeted run:
  `deno test -A test/mutate/SubBackCon.ts test/mutate/RustMutationParity.ts`
  failed: 20 passed, 43 failed. First failure: forward-only creature was
  mutated. The pinned core still applies the wrong direction.
- Changed-file `deno fmt`, `deno lint` and `deno check` passed.
- `./quality.sh < /dev/null` failed before checks: native `rust_scorer` was not
  found. Full gate did not pass.

## Documentation

Read the mutation ownership row in `docs/TS_RUST_MIGRATION.md` and synapse
pruning sections in `AGENTS.md` and `docs/DISCOVERY_ARCHITECTURE.md`. Removed
the detour descriptions and corrected AGENTS' stale claim that recurrent
operators still rewrite in TypeScript. Removed the premature changelog entry.
`docs/PARITY_GATE.md` continues to describe the intentionally corrected
fixtures.

Not checked: corrected released core bundle and full quality gate. Remaining
risk: the direction regressions stay red until the upstream dependency lands.
