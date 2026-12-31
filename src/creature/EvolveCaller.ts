import type { Creature } from "@creature";
import { toError } from "@utils/ErrorSerialisation.ts";
import { ValidationError } from "@errors/ValidationError.ts";

/**
 * Refuses a creature that cannot evolve, before a run does anything (Issue #4078).
 * `label` is the name of the method that was called.
 *
 * @throws {ValidationError} It lacks inputs or outputs, or `validate()` refuses it.
 */
export function assertEvolveCallerUsable(
  creature: Creature,
  label: string,
): void {
  const reason = whyUnusable(creature);
  if (reason === undefined) return;
  throw new ValidationError(
    `${label}: caller creature is unusable (${reason})`,
    "OTHER",
  );
}

function whyUnusable(creature: Creature): string | undefined {
  const required = creature.input + creature.output;
  const { length } = creature.neurons;
  if (length < required) {
    return `neurons.length ${length} < input + output ${required}`;
  }
  try {
    creature.validate();
  } catch (error) {
    return `validate() failed: ${toError(error).message}`;
  }
}
