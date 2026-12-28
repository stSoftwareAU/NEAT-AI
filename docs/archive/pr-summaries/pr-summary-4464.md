## Summary

**Evolution of recurrent creatures changes.** `SUB_BACK_CONN` now removes
connections from a later neuron to an earlier one, and only those. It used to
pick connections from an earlier neuron to a later one, so no mutation was aimed
at a backward connection.

- `SubBackCon` chooses the connection, and NEAT-AI-core's `prune_synapse`
  removes it and tidies up, as `SUB_CONN` already does. The two operators share
  that code in a new base class, `PruneConnectionOperator`. `SUB_CONN` behaves
  as before.
- A creature with no backward connection is left alone, and a seeded run that
  uses `Mutation.ALL` takes a different path.
- `Mutation.FFW`, the default list, does not contain the operator, so default
  runs do not change.

Closes #4464

## Spec

### Intent and Rationale

- The wrong choice is made in NEAT-AI-core (`Graph::back_connections`). This run
  could not open a PR there: the worker's cross-repo check does not count the
  `neatCore` pin in `deno.json` as a declared dependency.
- `AGENTS.md` already treats choosing the synapse as the operator's own policy
  in TypeScript, with core owning the rewrite. This follows that rule, and there
  is still one implementation and no fallback.

### Essential Design Decisions

- `SubBackCon` no longer calls core's `mutate_creature`, and `CoreMutationName`
  no longer lists `SUB_BACK_CONN`, so the forward version cannot be wired back
  in by accident. The operator can move back once core picks backward
  connections.
- Both ends must be in focus, as before. `SUB_CONN` needs only one.
- One synapse goes at a time. When a source feeds an earlier `IF` in two roles,
  one role is removed; before, both went.
- `prune_synapse` also writes a constant as 1 with its value moved into its
  weights, and the creature is reloaded, so its neuron objects are new ones.
  Both are already true of `SUB_CONN`.

### Undiscoverable Facts

- The issue says `ADD_BACK_CONN` adds backward connections. It adds forward
  ones, so `SUB_BACK_CONN` finds nothing to remove unless the creature already
  had a backward connection. Filed as #4466, and not changed here.
- NEAT-AI-core still has the old direction at `b4f280d9` (its `Develop` at the
  time of writing), so that copy still needs the fix.
- Intent revalidation: unverified — reviewed Develop@7e4899174af6 — since
  2026-12-28T02:53:27Z (issue opened). Checked by hand: the only later commit on
  `Develop` is #4465, which moved the operator to Rust unchanged. In
  NEAT-AI-core they are #1096 and #1099, and neither changes the direction.
  There is no `INTENT.md`. Classification: **actionable**.

## Evidence

No visual surface changes. The path through the operator is now:

```mermaid
flowchart LR
  M["Mutator: SUB_BACK_CONN"] --> S["SubBackCon<br/>from later to earlier,<br/>both ends in focus"]
  S --> P["core prune_synapse"]
  P -- "refused, e.g. frozen" --> N["creature unchanged"]
  P -- "removed" --> C["creature reloaded,<br/>memetic record dropped"]
```

- Mutation, creature and docs tests on the final code: 823 passed, 0 failed.
- Parity gate step 3, on the pinned core: 68 passed, 0 failed.
- `#4466: ADD_BACK_CONN adds forward connections, so no mutation adds a backward one`

**The full quality gate did not finish.** It was stopped at 28 minutes, during
the last of its 9 steps, the tests. Formatting, linting, the bash check,
type-checking and the WASM sync had passed, and the discovery library was not
available to verify. About 4,580 tests had passed and 3 had failed:

- two in `test/architecture/training/NativeDeadlineIntegration.ts`
- one in `test/architecture/training/RustTrainDirFrozen.ts`

The same 3 fail with the same errors on the base commit with the same trainer
library, which was built from the latest NEAT-AI-Backpropagation, not the
revision CI pins.

Run whole, the parity gate stopped at step 2: the download of a newer core
bundle was refused with HTTP 403 here.

<!-- vibe-quality-gate-skipped reason="ran for 28 minutes and was stopped by the time limit during the test step; not enough run budget to run it again" -->

## Reproduction

- **symptom** — `SUB_BACK_CONN` removes a connection from an earlier neuron to a
  later one and leaves the backward one in place
- **status** — `verified` — the regression test was observed failing against the
  unfixed code (`0>2` removed, `3>2` kept) and passing after the fix
- **regression test** —
  `test/mutate/SubBackCon.ts::SubBackCon - removes the backward connection, never the forward one`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — `SUB_BACK_CONN` removes connections from a later neuron to an
  earlier one, and only those. — evidence: `src/mutate/SubBackCon.ts`,
  `test/mutate/SubBackCon.ts::SubBackCon - leaves forward connections alone` —
  reviewer: met
- **met** — NEAT-AI's tests and the recorded cases that pin the present
  direction are changed on purpose, and the PR says evolution of recurrent
  creatures changes. — evidence: `test/data/recorded-mutations.json`,
  `test/mutate/RustMutationParity.ts`, and the first line of this summary —
  reviewer: met — reason: the reviewer judged the tests and recorded cases; this
  text was written afterwards
- **met** — a test with one backward and one forward connection, where only the
  backward one may go. — evidence:
  `test/mutate/SubBackCon.ts::SubBackCon - removes the backward connection, never the forward one`
  — reviewer: met
- **unrequested** — the choice moves from core back to TypeScript, and the
  removal from `mutate_creature` to `prune_synapse` — reviewer: unrequested —
  reason: core's copy could not be changed from this run
- **unrequested** — `SubConnection`'s body moves to `PruneConnectionOperator` —
  reviewer: unrequested — reason: both operators share it instead of keeping two
  copies

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

This repository has no `CODING-STANDARDS.md`. The reviewer used `AGENTS.md`,
`docs/ENGINEERING_PRINCIPLES.md` and Vibe Coder's `CODING-STANDARDS.md`.

- **violation** — a normal removal could log a false stale-file warning about
  the memetic record — evidence: `src/mutate/PruneConnectionOperator.ts:104` —
  reason: fixed in this diff
- **violation** — no test still protected the rule that both ends must be in
  focus — evidence: `test/mutate/SubBackCon.ts:184` — reason: fixed in this diff
- **clean** — neuron and creature UUIDs, semantic version, synapse identity, no
  TypeScript fallback, logging, frozen structure, Australian English, NEAT and
  NEAT-AI wording, behaviour tests only, no timing or environment changes in
  tests, docs updated with the code

The worst issue on each axis: for the spec, core's copy is still wrong; for
standards, the lost focus protection, now restored.

## Test Plan

- `test/mutate/SubBackCon.ts` — the old fixtures called forward connections
  "back" ones, which the issue makes untrue, so they now hold real backward
  connections. Every purpose is kept, and "at least once in 50 attempts" and
  `<=` checks became exact. Added: one connection each way, forward only, one
  role into an `IF`, a frozen connection, only the target in focus, and no
  stale-file warning. The last two were each seen to fail without the code they
  protect.
- `test/data/recorded-mutations.json` — only the `SUB_BACK_CONN` answers change
  ("changed on purpose"). They were worked out from the rule. One product in the
  first case that changes a creature uses core's last digits. The inputs, focus
  lists, draws and all `SUB_SELF_CONN` cases are unchanged.
- `test/mutate/RustMutationParity.ts` — "a neuron that stayed was replaced" now
  applies to `SUB_SELF_CONN` only, because `SubBackCon` reloads the creature.
  The recorded creatures still prove the result. It also checks that a creature
  with forward connections is among those left alone.
- `test/creature/CreatureMutations.ts` — goes through `Mutator`. `SUB_BACK_CONN`
  gets a real backward connection first, because `ADD_BACK_CONN` does not add
  one (#4466), and the number of backward connections must fall.
