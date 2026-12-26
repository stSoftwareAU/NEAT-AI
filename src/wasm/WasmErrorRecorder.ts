/**
 * @module
 *
 * The bridge to core's error recorder (Issue #4417).
 *
 * For every neuron a sample's output error reaches, core's `ErrorRecorder`
 * answers the neuron's pre-squash value and the error attributed to it. This
 * layer packs the creature, names the neurons it gets back, and nothing else:
 * how an error is shared between parents is core's decision.
 *
 * There is no TypeScript fallback. A bundle without the recorder throws a
 * {@link WasmError}; a creature or sample core refuses throws a
 * {@link TopologyError}.
 */

import type { Creature } from "@creature";
import type { DiscoverRecord } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { WasmError } from "@errors/WasmError.ts";
import { getSynapseTypeCode } from "@wasm/CompileToWasm.ts";
import { resolveWasmSquashName } from "@wasm/SquashType.ts";
import { getErrorRecorderClass } from "@wasm/WasmModuleLoader.ts";

/** Core's `ErrorRecorder` as the generated glue exposes it. */
export interface WasmErrorRecorderInstance {
  record(activations: Float32Array, expected: Float32Array): Float64Array;
  free(): void;
}

/** Constructor of {@link WasmErrorRecorderInstance}; one entry per neuron or synapse. */
export interface WasmErrorRecorderConstructor {
  new (
    neuronTypes: Uint8Array,
    squashTypes: Uint8Array,
    biases: Float64Array,
    rangeLow: Float64Array,
    rangeHigh: Float64Array,
    inwardCounts: Uint32Array,
    from: Uint32Array,
    weights: Float64Array,
    roles: Uint8Array,
    outputCount: number,
  ): WasmErrorRecorderInstance;
}

/** Must match `NEURON_TYPE_*` in core's `topological_backprop.rs`. */
const NEURON_TYPE_CODE = { input: 0, hidden: 1, output: 2, constant: 3 };

/** Numbers per recorded neuron: index, value, has an error, error. */
const STRIDE = 4;

/** Run a core call, turning its refusal into a typed error. */
function rethrowRefusal<T>(call: () => T): T {
  try {
    return call();
  } catch (cause) {
    throw new TopologyError(
      `Core could not record the creature: ${String(cause)}`,
      "INVALID_STATE",
    );
  }
}

/**
 * Records samples of one creature. The creature's structure, weights and
 * biases are read once, here; {@link record} reads only its activations.
 */
export class ErrorRecorder {
  private readonly recorder: WasmErrorRecorderInstance;

  constructor(private readonly creature: Creature) {
    const Recorder = getErrorRecorderClass();
    if (!Recorder) {
      throw new WasmError(
        "WASM ErrorRecorder is unavailable",
        "MODULE_NOT_LOADED",
      );
    }

    const { neurons } = creature;
    const count = neurons.length;
    const neuronTypes = new Uint8Array(count);
    const squashTypes = new Uint8Array(count);
    const biases = new Float64Array(count);
    const rangeLow = new Float64Array(count);
    const rangeHigh = new Float64Array(count);
    const inwardCounts = new Uint32Array(count);
    const from = new Uint32Array(creature.synapses.length);
    const weights = new Float64Array(creature.synapses.length);
    const roles = new Uint8Array(creature.synapses.length);

    let synapse = 0;
    for (const neuron of neurons) {
      const { index } = neuron;
      neuronTypes[index] = NEURON_TYPE_CODE[neuron.type];
      if (neuron.type === "input" || neuron.type === "constant") continue;

      const { range } = neuron.findSquash();
      if (!resolveWasmSquashName(neuron.squash!)) {
        throw new TopologyError(
          `Core cannot record squash ${neuron.squash}`,
          "INVALID_SQUASH",
        );
      }
      squashTypes[index] = neuron.cachedSquashType();
      biases[index] = neuron.bias;
      rangeLow[index] = range.low;
      rangeHigh[index] = range.high;

      const inward = creature.inwardConnections(index);
      inwardCounts[index] = inward.length;
      for (const link of inward) {
        from[synapse] = link.from;
        weights[synapse] = link.weight;
        roles[synapse] = getSynapseTypeCode(link.type);
        synapse++;
      }
    }

    this.recorder = rethrowRefusal(() =>
      new Recorder(
        neuronTypes,
        squashTypes,
        biases,
        rangeLow,
        rangeHigh,
        inwardCounts,
        from,
        weights,
        roles,
        creature.output,
      )
    );
  }

  /**
   * Record the sample the creature last activated, keyed by neuron ID.
   *
   * @param expected The target of each output.
   */
  record(expected: Float32Array): Map<number, DiscoverRecord> {
    const { activations } = this.creature.state;
    const recorded = rethrowRefusal(() =>
      this.recorder.record(activations, expected)
    );
    const records = new Map<number, DiscoverRecord>();
    for (let at = 0; at < recorded.length; at += STRIDE) {
      const index = recorded[at];
      records.set(this.creature.neurons[index].id, {
        activation: activations[index],
        errors: recorded[at + 2] === 1 ? [recorded[at + 3]] : [],
        value: recorded[at + 1],
      });
    }
    return records;
  }

  /** Release the memory core holds for the creature. */
  free(): void {
    this.recorder.free();
  }
}
