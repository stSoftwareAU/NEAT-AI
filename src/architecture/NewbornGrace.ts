/**
 * @module
 *
 * Newborn grace period for structurally inserted neurons (Issue #3970).
 *
 * A neuron that NEAT-AI-core's `ADD_NODE` inserts under a reduced `structuralWeightScale`
 * carries a near-identity outward weight, so its effect score in
 * {@link compactUnused} — `activation range × outward weight` — is close to
 * zero. That makes it the *first* neuron compaction removes, deleting the new
 * structure before the gradient step that was meant to give it a job.
 *
 * The grace budget travels with the neuron as a tag rather than as a config
 * value threaded through the training path, so it survives export/import and
 * is honoured in worker processes that never see the `NeatConfig`. Tags are
 * excluded from `CreatureUtil.makeUUID`, so tagging a newborn cannot change a
 * creature's identity. Core writes the tag and owns its ageing arithmetic; this
 * module applies the edits.
 */
import { trainingGrace } from "@architecture/training/RustTrainingPolicy.ts";
import { addTag, getTag, removeTag } from "@stsoftware/tags/mod";
import type { TagsInterface } from "@stsoftware/tags/mod";

/** Tag holding the number of compaction passes a neuron is still exempt from. */
export const NEWBORN_GRACE_TAG = "newborn-grace";

/**
 * Reads a neuron's remaining grace, in compaction passes.
 *
 * An absent, unparseable or negative tag reads as `0` — no protection — so a
 * damaged tag can never freeze a neuron in the creature permanently. Core caps
 * oversized budgets at 4,294,967,295 rounds.
 *
 * @param target - Any tagged neuron shape (live neuron, export, or trace).
 *
 * @returns Remaining protected passes, never negative.
 */
export function newbornGraceRemaining(target: TagsInterface): number {
  return trainingGrace([getTag(target, NEWBORN_GRACE_TAG) ?? null])
    .remaining[0];
}

/**
 * Consumes one round of grace from every protected neuron in a creature,
 * removing the tag once it is exhausted.
 *
 * Called by {@link compactUnused} on each pass that actually compacted the
 * creature, so a newborn is protected for exactly the number of passes it was
 * given and is an ordinary removal candidate afterwards.
 *
 * @param creature - Any creature-shaped object with a `neurons` array.
 */
export function ageNewbornGrace(
  creature: { neurons: readonly TagsInterface[] },
): void {
  const { aged } = trainingGrace(
    creature.neurons.map((n) => getTag(n, NEWBORN_GRACE_TAG) ?? null),
  );
  for (let row = 0; row < aged.length; row++) {
    const edit = aged[row];
    if (edit.action === "remove") {
      removeTag(creature.neurons[row], NEWBORN_GRACE_TAG);
    } else if (edit.action === "set") {
      addTag(creature.neurons[row], NEWBORN_GRACE_TAG, edit.value);
    }
  }
}
