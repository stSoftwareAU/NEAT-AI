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
import { assertNeuronRuntimeIndex } from "@architecture/CreatureValidate.ts";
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
 * Whether core's orphan cleanup has a starting point (Issue #4281): a
 * non-output neuron with no outward synapse, or a hidden neuron with no inward
 * synapse. With neither, `cleanupOrphanedNeuronsInCreature` changes nothing,
 * so fix() can skip the core round trip. Which neurons core then removes or
 * converts stays core's decision.
 */
function orphanCandidates(
  creature: Creature,
): { noOutward: boolean; hiddenNoInward: boolean } {
  let noOutward = false;
  let hiddenNoInward = false;
  for (
    let pos = creature.input;
    pos < creature.neurons.length && !(noOutward && hiddenNoInward);
    pos++
  ) {
    const type = creature.neurons[pos].type;
    if (type === "output") continue;
    if (!noOutward && creature.outwardConnections(pos).length === 0) {
      noOutward = true;
    }
    if (
      !hiddenNoInward && type === "hidden" &&
      creature.inwardConnections(pos).length === 0
    ) {
      hiddenNoInward = true;
    }
  }
  return { noOutward, hiddenNoInward };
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

  // Issue #4281: one core orphan cleanup replaces a full core round trip per
  // dangling neuron. Removing neurons with no outward synapse only drops
  // synapses into removed neurons, so with every hidden neuron holding an
  // inward synapse core's convert-to-constant half has nothing to do and the
  // result matches the per-neuron loop, which still runs afterwards for
  // anything core leaves.
  const before = orphanCandidates(creature);
  if (before.noOutward && !before.hiddenNoInward) {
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
  //
  // Issue #4281: skip the round trip (about 175 ms at 13k neurons) when core
  // has nothing to remove or convert. Its wrapper applies nothing when core
  // reports no removal and no conversion, and core refuses only shapes that
  // finaliseExactZero below sends to core again.
  const after = orphanCandidates(creature);
  if (after.noOutward || after.hiddenNoInward) {
    runOrphanCleanup(creature, forwardOnly);
  } else {
    // The skipped round trip would have checked runtime indices on export;
    // keep that check so a stale index still fails as a ValidationError.
    creature.neurons.forEach(assertNeuronRuntimeIndex);
  }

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
