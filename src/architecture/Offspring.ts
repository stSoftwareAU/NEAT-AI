/**
 * @module
 *
 * Builds offspring creatures from two parents for the breeding pipeline.
 *
 * NEAT-AI-core makes the child (Issue #4479): it pairs the parents' neurons by
 * their stable UUIDs, never by position, so the same genome breeds consistently
 * across machines, and says what the child remembers of them (Issue #4490). This
 * prepares the parents, hands core the random numbers, and proves that the child
 * compiles.
 */
import { assert } from "@std/assert";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import { Creature } from "@creature";
import { TopologyError } from "@errors/TopologyError.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import {
  getRandomNumberGenerator,
  randomUUID,
} from "@utils/RandomNumberGenerator.ts";
import { prepareCreatureForBreeding } from "@upgrade/Upgrade.ts";
import { writeDiagnostics } from "@utils/Diagnostics.ts";
import { getLogger } from "@utils/Logger.ts";
import { applyCoreGraph } from "@compact/CoreGraphAdapter.ts";
import type { BreedingSubPhaseAccumulator } from "@breed/BreedingSubPhaseAccumulator.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Neuron } from "@architecture/Neuron.ts";
import { nextNeuronId } from "@architecture/NeuronId.ts";
import { Synapse } from "@architecture/Synapse.ts";
import {
  compareSynapses,
  synapseRoleAt,
  synapseRoleRank,
} from "@architecture/SynapseKey.ts";
import {
  exportJSON as exportNeuronJSON,
  neuronUuid,
} from "@neuron/NeuronSerialization.ts";
import { coreBreed, type NumberedCreature } from "@wasm/WasmBreed.ts";
import {
  runProducerCompileProbe,
  setProducerStep,
} from "@wasm/ProducerCompileGuard.ts";
import {
  convertMemeticToIntIds,
  exportJSONUnchecked,
} from "@creature/CreatureSerialization.ts";
import { convertMemeticExportToWireJson } from "@creature/MemeticWireExport.ts";

/**
 * Issue #2648: Shallow-clone a parent and run `prepareCreatureForBreeding`
 * inside a guard. Returns the prepared parent on success, or `undefined`
 * when the parent's topology is too broken to validate (typed
 * `TopologyError` / `ValidationError`). Unexpected errors propagate.
 *
 * The previous flow let WASM `RuntimeError: memory access out of bounds`
 * traps from `TypedTopology.validateForwardOnly()` escape uncaught and
 * terminate the whole `evolveRL()` run. With the WASM-trap guard in
 * `WasmTopologyOps.withWasmTrapGuard`, those traps now arrive here as a
 * `TopologyError` and we can drop the offspring exactly the way the
 * producer-side compile guards already do.
 */
export function safelyPrepareParent(
  parent: Creature,
  role: "mother" | "father",
): Creature | undefined {
  try {
    return prepareCreatureForBreeding(parent.shallowClone());
  } catch (err) {
    if (err instanceof TopologyError || err instanceof ValidationError) {
      const reason = (err as { reason?: string }).reason ?? "unknown";
      getLogger().warn(
        `[Offspring] dropping offspring with corrupt ${role} ` +
          `(uuid=${parent.uuid ?? "<unknown>"}, ` +
          `neurons=${parent.neurons.length}, ` +
          `synapses=${parent.synapses.length}): ` +
          `${err.name} reason=${reason} - ${err.message}`,
      );
      return undefined;
    }
    throw err;
  }
}

/** A parent as core reads it. */
function toCore(parent: Creature): NumberedCreature {
  const { input, synapses } = parent;
  const neurons: CreatureExport["neurons"] = [];
  const names: string[] = [];
  // An old genome can list fewer inputs than it has.
  const positions = parent.neurons.map((neuron) => {
    if (neuron.type === "input") {
      names.push(`input-${neuron.id}`);
      return neuron.id;
    }
    const wire = exportNeuronJSON(neuron);
    names.push(wire.uuid!);
    return input - 1 + neurons.push(wire);
  });
  const listed: CreatureExport["synapses"] = [];
  const rows = new Float64Array(synapses.length * 4);
  let length = 0;
  for (const synapse of synapses) {
    const { from, to, weight, type, tags } = synapse;
    if (tags || synapse.frozen) {
      listed.push({
        weight,
        fromUUID: names[from],
        toUUID: names[to],
        type,
        frozen: synapse.frozen ? true : undefined,
        tags,
      });
      continue;
    }
    rows[length++] = positions[from];
    rows[length++] = positions[to];
    rows[length++] = weight;
    rows[length++] = synapseRoleRank(type);
  }
  return {
    creature: {
      input,
      output: parent.output,
      forwardOnly: parent.forwardOnly ? true : undefined,
      neurons,
      synapses: listed,
      memetic: parent.memetic && convertMemeticExportToWireJson(
        parent,
        parent.memetic,
        new Map(parent.neurons.map(({ id }, i) => [id, names[i]])),
      ),
    },
    synapses: rows.subarray(0, length),
  };
}

/**
 * The live creature core's child describes. A neuron keeps the runtime id its
 * parent gives it, the mother's before the father's, because the memetic record
 * names neurons by it.
 */
function fromCore(
  { creature: child, synapses: rows }: NumberedCreature,
  mother: Creature,
  father: Creature,
): Creature {
  const creature = new Creature(child.input, child.output, {
    lazyInitialization: true,
    feedbackEnabled: child.forwardOnly !== true,
  });
  const ids = new Map<string, number>();
  const taken = new Set<number>();
  for (const parent of [mother, father]) {
    for (const neuron of parent.neurons) {
      const uuid = neuron.type === "input"
        ? `input-${neuron.id}`
        : neuronUuid(neuron);
      if (ids.has(uuid) || taken.has(neuron.id)) continue;
      ids.set(uuid, neuron.id);
      taken.add(neuron.id);
    }
  }
  creature.neurons = mother.neurons.slice(0, child.input).map((original) =>
    new Neuron(original.id, "input", 0, creature, undefined, original.uuid)
  );
  applyCoreGraph(creature, {
    ...child,
    neurons: child.neurons.map((neuron) => {
      const id = ids.get(neuron.uuid!) ?? nextNeuronId();
      ids.set(neuron.uuid!, id);
      return { ...neuron, id };
    }),
    synapses: child.synapses.map((synapse) => ({
      ...synapse,
      fromId: ids.get(synapse.fromUUID!),
      toId: ids.get(synapse.toUUID!),
    })),
  }, { mayAdd: true });
  for (let i = 0; i < rows.length; i += 4) {
    creature.synapses.push(
      new Synapse(
        rows[i],
        rows[i + 1],
        rows[i + 2],
        synapseRoleAt(rows[i + 3]),
      ),
    );
  }
  creature.synapses.sort(compareSynapses);
  if (child.memetic) {
    creature.memetic = convertMemeticToIntIds(
      child.memetic as MemeticWireData,
      ids,
    ).memetic as MemeticInterface;
  }
  return creature;
}

export class Offspring {
  /**
   * Create an offspring from two parent networks, or none when they have none
   * this time: the child would be a copy of a parent, no order suits its
   * neurons, a frozen part would be lost, or it does not compile.
   *
   * @throws {TopologyError} When core refuses the parents. Both are written to
   *   the diagnostics.
   */
  static breed(
    mum: Creature,
    dad: Creature,
    options: {
      geneticCompatibilityThreshold?: number;
      interSpeciesCrossoverThreshold?: number;
      forwardOnly?: boolean;
      /**
       * The mother's score, when she does not carry it. A child that inherits no
       * memetic record remembers a mother who has one.
       */
      motherScore?: number;
      /** Issue #2284: Optional accumulator for sub-phase timing instrumentation. */
      subPhaseAccumulator?: BreedingSubPhaseAccumulator;
      /** Report before synchronous work so a watchdog can name a blocked step. */
      onStage?: (stage: string) => void;
    } = {},
  ): Creature | undefined {
    const acc = options.subPhaseAccumulator;
    options.onStage?.("crossover-start");
    // Issue #2648: If `prepareCreatureForBreeding` throws because the parent
    // is too broken to validate (e.g. a WASM topology trap wrapped as a
    // typed error by `WasmTopologyOps.withWasmTrapGuard`), drop the offspring
    // instead of letting the error abort the whole evolution run. Other
    // unexpected errors still propagate.
    options.onStage?.("crossover-prepare");
    const mother = safelyPrepareParent(mum, "mother");
    if (!mother) return undefined;
    const father = safelyPrepareParent(dad, "father");
    if (!father) return undefined;
    assert(
      mother.input === father.input && mother.output === father.output,
      "Parents aren't the same species",
    );

    options.onStage?.("crossover-core");
    const crossoverStartMs = acc ? Date.now() : 0;
    const child = Offspring.cross(mother, father, options);
    if (acc) acc.alignmentCrossoverMs += Date.now() - crossoverStartMs;
    if (!child) return undefined;

    options.onStage?.("crossover-repair");
    const repairStartMs = acc ? Date.now() : 0;
    const offspring = fromCore(child, mother, father);
    CreatureUtil.makeUUID(offspring);
    const compiles = Offspring.compiles(offspring, mother, father);
    if (acc) {
      acc.postBreedingRepairMs += Date.now() - repairStartMs;
      if (compiles) acc.offspringCount++;
    }
    return compiles ? offspring : undefined;
  }

  /** The child core makes of the parents, if they have one. */
  private static cross(
    mother: Creature,
    father: Creature,
    options: {
      geneticCompatibilityThreshold?: number;
      interSpeciesCrossoverThreshold?: number;
      forwardOnly?: boolean;
      motherScore?: number;
    },
  ): NumberedCreature | undefined {
    const rng = getRandomNumberGenerator();
    const answer = coreBreed(
      {
        mother: toCore(mother),
        father: toCore(father),
        motherScore: options.motherScore ?? mother.score,
        options: {
          geneticCompatibilityThreshold: options.geneticCompatibilityThreshold,
          interSpeciesCrossoverThreshold:
            options.interSpeciesCrossoverThreshold,
          forwardOnly: options.forwardOnly,
        },
      },
      () => rng.random(),
      () => randomUUID(),
    );
    if (answer.ok) return answer.child;

    const error = new TopologyError(
      `[Offspring] core refused to breed ${mother.uuid} with ${father.uuid}: ${answer.message}`,
      "INVALID_CONNECTION",
    );
    writeDiagnostics({
      error,
      prefix: "offspring-breed-validation",
      mother: exportJSONUnchecked(mother),
      father: exportJSONUnchecked(father),
    });
    throw error;
  }

  /**
   * Issue #2636: WASM compile sanity gate. A topology can pass validation yet
   * trap inside `CompiledNetwork::new`, so a one-shot compile probe drops it
   * here rather than letting it leak into training.
   */
  private static compiles(
    offspring: Creature,
    mother: Creature,
    father: Creature,
  ): boolean {
    // Issue #2685: attributes a rejection to breeding.
    setProducerStep("Offspring.breed:splice-repair");
    let result: ReturnType<typeof runProducerCompileProbe>;
    try {
      result = runProducerCompileProbe(offspring);
    } finally {
      setProducerStep(undefined);
    }
    if (result.ok) return true;

    offspring.DEBUG = false;
    const producerStep = result.producerStep ?? "Offspring.breed:splice-repair";
    const trapMessage = result.trapMessage ?? "unknown trap";
    const rng = getRandomNumberGenerator();
    writeDiagnostics({
      error: new TopologyError(
        `WASM compile failed for offspring: ${trapMessage}`,
        "INVALID_CONNECTION",
      ),
      // Issue #2672: standardised dump prefix so post-mortem tooling can
      // grep `.diagnostics/` for `offspring-wasm-compile-trap-*` files.
      prefix: `offspring-wasm-compile-trap-${offspring.uuid}`,
      mother: exportJSONUnchecked(mother),
      father: exportJSONUnchecked(father),
      offspring: exportJSONUnchecked(offspring),
      context: {
        // Replay metadata for offline reproduction (Issue #2672).
        motherUuid: mother.uuid ?? "n/a",
        fatherUuid: father.uuid ?? "n/a",
        offspringUuid: offspring.uuid,
        breedSeed: rng.seed ?? "n/a (unseeded RNG)",
        prngSeeded: rng.seeded,
        // Issue #2685: surface the originating producer step.
        producerStep,
        trapMessage,
        neuronCount: offspring.neurons.length,
        synapseCount: offspring.synapses.length,
        inputCount: offspring.input,
        outputCount: offspring.output,
        forwardOnly: offspring.forwardOnly,
      },
    });
    getLogger().warn(
      `[Offspring/breed] dropping offspring from step=${producerStep} that fails WASM compile (` +
        `neurons=${offspring.neurons.length}, inputs=${offspring.input}, ` +
        `outputs=${offspring.output}): ${trapMessage}`,
    );
    return false;
  }
}
