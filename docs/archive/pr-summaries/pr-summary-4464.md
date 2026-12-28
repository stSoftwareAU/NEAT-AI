## Summary

Part of #4464

Develop has already delivered this change in #4511 (Issue #4453), which pins a
NEAT-AI-core release whose back-connection operators run backward (Issues #4464
and #4466). Merging Develop into this branch resolved every conflict in
Develop's favour, so this PR now adds only this summary. It changes no code,
tests, dependencies or behaviour.

What the branch carried and Develop replaced:

- `SubBackCon` as a core operator: Develop has it, and `CoreMutationName` lists
  every operator run through `mutate_creature_turn`.
- The `addBackwardConnection` helper in `test/creature/CreatureMutations.ts`
  worked around #4466. `ADD_BACK_CONN` now adds backward connections, so the
  helper and its call are gone.
- The `SubConnection` synapse-pruning note in `AGENTS.md` and the
  `mutate_creature` wording in `CHANGELOG.md` described code Develop replaced.
  Both files match Develop.

## Acceptance Criteria

All three are delivered by Develop, not by this PR's remaining diff.

- **met** — `SUB_BACK_CONN` removes connections from a later neuron to an
  earlier one, and only those. — evidence: `test/mutate/SubBackCon.ts`.
- **met** — NEAT-AI's tests and recorded cases change the direction on purpose,
  and the change to evolution of recurrent creatures is stated. — evidence: the
  Issues #4464 and #4466 entry in `CHANGELOG.md`, and the
  `test/mutate/RustMutationParity.ts` entry in `docs/PARITY_GATE.md`.
- **met** — a test with one backward and one forward connection, where only the
  backward one may go. — evidence:
  `test/mutate/SubBackCon.ts::SubBackCon - removes the backward connection, never the forward one`.

## Test Plan

Run against the merged tree:

- `deno test -A test/mutate/SubBackCon.ts test/mutate/AddBackCon.ts
  test/mutate/RustMutationParity.ts test/creature/CreatureMutations.ts`:
  85 passed, 0 failed.
- `deno fmt --check`, `deno lint` and `deno check` passed on the files that had
  conflicts.

The full regression suite and `./quality.sh` were not run for this conflict
repair.
