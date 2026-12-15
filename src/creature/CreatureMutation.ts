/**
 * CreatureMutation.ts - Network structure repair and random connection creation.
 *
 * Extracted from Creature.ts (Issue #1409) to keep the Creature class
 * under 500 lines and each module focused on a single responsibility.
 */

import { assert } from "@std/assert";
import type { Creature } from "@creature";
import type { Synapse } from "@architecture/Synapse.ts";
import { Synapse as SynapseClass } from "@architecture/Synapse.ts";
import {
  compareSynapses,
  isRoleReadingTarget,
  synapseRoleRank,
} from "@architecture/SynapseKey.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  pruneOrphanMemeticReferences,
  removeHiddenNeuron,
} from "@compact/CompactUtils.ts";
import { repairInvalidIfNeuronsInCreature } from "@architecture/RepairInvalidIfNeurons.ts";
import { cleanupOrphanedNeuronsInCreature } from "@compact/OrphanedNeuronCleanup.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import {
  neuronUuid,
  neuronWireLabelForDiagnostics,
} from "@neuron/NeuronSerialization.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  getRandomNumberGenerator,
  randomUUID,
} from "@utils/RandomNumberGenerator.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";

/**
 * Create a random connection for the neuron at the given index.
 */
export function makeRandomConnection(
  creature: Creature,
  indx: number,
): Synapse | null {
  assert(
    Number.isInteger(indx),
    `Index must be an integer, got: ${String(indx)}`,
  );
  assert(
    indx >= 0 && indx < creature.neurons.length,
    `Index out of range: ${indx} (neurons length: ${creature.neurons.length})`,
  );

  const toType = creature.neurons[indx].type;
  assert(toType !== "input", "Can't connect to input");
  assert(toType !== "constant", "Can't connect to constant");

  for (let attempts = 0; attempts < 12; attempts++) {
    const from = Math.min(
      creature.neurons.length - creature.output - 1,
      Math.floor(getRandomNumberGenerator().random() * indx),
    );
    const c = creature.getSynapse(from, indx);
    if (c === null) {
      return creature.connect(
        from,
        indx,
        SynapseClass.randomWeight(),
      );
    }
  }

  const firstOutputIndex = creature.neurons.length - creature.output;
  for (let from = 0; from < indx; from++) {
    if (from >= firstOutputIndex) continue;
    const c = creature.getSynapse(from, indx);
    if (c === null) {
      return creature.connect(
        from,
        indx,
        SynapseClass.randomWeight(),
      );
    }
  }
  return null;
}

/**
 * Run core's orphan cleanup on a live creature.
 *
 * When fix() was not called with forwardOnly:true the caller did not ask us
 * to strip self-connections.  cleanupOrphanedNeuronsInCreature calls
 * loadFrom with throwOnRecurrent:"never", which silently strips recurrent
 * synapses (including self-loops) from any creature whose forwardOnly flag
 * is true.  Temporarily mask the flag so only the orphan removal runs, then
 * restore it — the forwardOnly block in fix() re-applies it when needed.
 */
function runOrphanCleanup(creature: Creature, forwardOnly: boolean): void {
  const savedForwardOnly = creature.forwardOnly;
  if (!forwardOnly) creature.forwardOnly = undefined;
  cleanupOrphanedNeuronsInCreature(creature);
  if (!forwardOnly) creature.forwardOnly = savedForwardOnly;
}

/**
 * The runtime indices the per-neuron loop in fix() would remove: in-range,
 * non-output neurons whose outward synapses all lead into the set (a neuron
 * with a self-loop never qualifies), reached to a fixed point with a worklist.
 */
function danglingCascade(creature: Creature): Set<number> {
  const lastNonOutputPos = creature.neurons.length - creature.output;
  const outLeft = new Map<number, number>();
  const worklist: number[] = [];
  for (let pos = creature.input; pos < lastNonOutputPos; pos++) {
    if (creature.neurons[pos].type === "output") continue;
    const count = creature.outwardConnections(pos).length;
    outLeft.set(pos, count);
    if (count === 0) worklist.push(pos);
  }
  const removed = new Set<number>();
  for (let pos = worklist.pop(); pos !== undefined; pos = worklist.pop()) {
    removed.add(pos);
    for (const s of creature.inwardConnections(pos)) {
      if (s.from === pos) continue;
      const left = outLeft.get(s.from);
      if (left === undefined) continue;
      outLeft.set(s.from, left - 1);
      if (left - 1 === 0) worklist.push(s.from);
    }
  }
  return removed;
}

/**
 * Repair the creature into a structurally valid shape.
 *
 * Can remove recurrent synapses (when requested),
 * remove disconnected hidden neurons, run orphan cleanup, prune stale memetic
 * references, and bump semantic version to 4.0.0 when forced forward-only.
 *
 * Exact-zero finalisation is core's alone (Issue #4266): the batch ends in
 * {@link finaliseExactZero}, the narrow `exactZero` mode that removes redundant
 * exact-zero edges (f32-underflow included) with core's role, aggregate and
 * last-inbound guards, then runs the fixed-point orphan cleanup. No edge is
 * fabricated — core does not build the random inbound synapses this module
 * used to repair stripped genomes with (GRQ-12 class).
 *
 * Prefer **not** calling this on hot evolution paths when the genome is already
 * valid: structural edits and memetic clearing can **reduce fitness** relative
 * to the pre-repair network. Use it when correctness recovery matters more than
 * preserving the exact trained weights/topology.
 *
 * Duplicate synapse rows (same runtime `from`/`to` indices) are a hard error.
 * For legacy JSON with duplicate endpoints, run `mergeDuplicateSynapses()` on the
 * export object in `SynapsePruning.ts` before `Creature.fromJSON`, then `fix()`.
 */
export function fix(
  creature: Creature,
  options?: {
    forwardOnly?: boolean;
    removeBackConnections?: boolean;
    removeSelfConnections?: boolean;
  },
): void {
  const forwardOnly = options?.forwardOnly === true;
  const removeBackConnections = forwardOnly ||
    options?.removeBackConnections === true;
  const removeSelfConnections = forwardOnly ||
    options?.removeSelfConnections === true;

  const holdDebug = creature.DEBUG;
  creature.DEBUG = false;
  const startUUID = CreatureUtil.makeUUID(creature);
  creature.DEBUG = holdDebug;
  const maxTo = creature.neurons.length - 1;
  const minTo = creature.input;

  // Issue #3873: an `IF` neuron sums each role separately, so one source may
  // feed it once per role; every other squash sums regardless of role, where a
  // repeated pair is still a duplicate row.
  const seenEndpoints = new Set<string>();
  for (const s of creature.synapses) {
    const key = isRoleReadingTarget(creature.neurons, s.to)
      ? `${s.from}->${s.to}/${synapseRoleRank(s.type)}`
      : `${s.from}->${s.to}`;
    if (seenEndpoints.has(key)) {
      const fromL = neuronWireLabelForDiagnostics(
        creature.neurons[s.from],
        s.from,
      );
      const toL = neuronWireLabelForDiagnostics(creature.neurons[s.to], s.to);
      throw new ValidationError(
        `Duplicate synapse endpoints ${fromL} -> ${toL}; ` +
          `fix() does not merge rows — call mergeDuplicateSynapses() on export JSON first if you must coalesce legacy data.`,
        "DUPLICATE_SYNAPSE",
      );
    }
    seenEndpoints.add(key);
  }

  const tmpList: Synapse[] = [];

  for (const synapse of creature.synapses) {
    if (removeSelfConnections && synapse.from === synapse.to) continue;
    if (removeBackConnections && synapse.from > synapse.to) continue;

    if (synapse.to > maxTo) {
      getLogger().debug("Ignoring connection to above max", maxTo, synapse);
      continue;
    }
    if (synapse.to < minTo) {
      getLogger().debug("Ignoring connection to below min", minTo, synapse);
      continue;
    }

    tmpList.push(synapse);
  }

  creature.synapses = tmpList;

  creature.synapses.sort(compareSynapses);

  creature.clearCache();

  // Issue #4281: one core cascade replaces a full core round trip per dangling
  // neuron in the loop below. Synapses out of the cascade set only go into it,
  // so removing it costs no surviving neuron an inward synapse; requiring every
  // hidden neuron outside the set to keep one means cleanupOrphans'
  // convert-to-constant half has nothing to do, so the result equals the
  // per-neuron loop. Otherwise the loop below runs unchanged.
  const dangling = danglingCascade(creature);
  const everySurvivingHiddenHasInward = creature.neurons.every((neuron, i) =>
    neuron.type !== "hidden" || dangling.has(i) ||
    creature.inwardConnections(i).length > 0
  );
  if (dangling.size > 0 && everySurvivingHiddenHasInward) {
    runOrphanCleanup(creature, forwardOnly);
  }

  let neuronRemoved = true;
  while (neuronRemoved) {
    neuronRemoved = false;
    for (
      let pos = creature.input;
      pos < creature.neurons.length - creature.output;
      pos++
    ) {
      if (creature.neurons[pos].type === "output") continue;
      if (creature.outwardConnections(pos).length === 0) {
        if (creature.DEBUG) {
          getLogger().debug(
            `fix() removing disconnected neuron ${pos} ${
              creature.neurons[pos].id
            }`,
          );
        }
        removeHiddenNeuron(creature, pos);
        neuronRemoved = true;
        break;
      }
    }
  }

  for (let i = 1; i < creature.synapses.length; i++) {
    if (creature.synapses[i - 1].from > creature.synapses[i].from) {
      getLogger().error(
        "Synapses not sorted",
        creature.synapses[i - 1],
        creature.synapses[i],
      );
      creature.synapses.sort(compareSynapses);
      break;
    }
  }

  creature.neurons.forEach((neuron) => {
    neuron.fix();
  });

  // Some mutation/breed paths can still strand a hidden neuron with outward
  // connections but no valid inbound source. Reuse the canonical orphan cleanup
  // pass here so fix() repairs those before validation retries.
  runOrphanCleanup(creature, forwardOnly);

  // Forward-only strip / connection removal can leave IF neurons without the
  // three required inward roles; downgrade before validate (worker breeding).
  repairInvalidIfNeuronsInCreature(creature);

  // Memetic can still reference removed neurons/synapses after partial repairs;
  // strict validate (e.g. Neat.populatePopulation) would throw MEMETIC otherwise.
  pruneOrphanMemeticReferences(creature);

  if (forwardOnly) {
    creature.forwardOnly = true;
  }

  // Exact-zero finalisation is core's alone (Issue #4266): the narrow
  // `exactZero` mode prunes redundant exact-zero edges — no TS weight, role or
  // orphan logic here — and answers noOp on a clean creature. It must run at
  // the end of the batch, before the UUID recompute below, so the identity
  // rule (delete → recompute → compare) sees the finalised structure.
  // A legacy hidden neuron can carry a reserved output wire label. Runtime
  // indices distinguish the two, but the Rust UUID-only request cannot.
  // Repair only actual collisions with outputs before crossing that boundary.
  const outputUUIDs = new Set(
    creature.neurons.filter((n) => n.type === "output").map(neuronUuid),
  );
  for (const neuron of creature.neurons) {
    if (
      (neuron.type === "hidden" || neuron.type === "constant") &&
      neuron.uuid !== undefined && outputUUIDs.has(neuron.uuid)
    ) {
      neuron.uuid = randomUUID((candidate) =>
        outputUUIDs.has(candidate) ||
        creature.neurons.some((n) => n.uuid === candidate)
      );
      delete creature.uuid;
    }
  }
  finaliseExactZero(creature);

  const tmpDebug = creature.DEBUG;
  creature.DEBUG = false;
  delete creature.uuid;
  const endUUID = CreatureUtil.makeUUID(creature);
  creature.DEBUG = tmpDebug;
  if (startUUID !== endUUID) {
    delete creature.memetic;
  }
}
