/**
 * The bridge to what NEAT-AI-core sets a training run up with (Issue #4488):
 * neuron depths and serial chains, synthetic connections, the settings, and the
 * gradient-depth probe.
 *
 * It owns the wire shape and nothing else. There is no TypeScript fallback, so a
 * missing bundle throws, and so does an answer that is not one.
 */
import type { Creature } from "@creature";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { WasmError } from "@errors/WasmError.ts";
import type { LayerBucket } from "@neat/LayerBucket.ts";
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type { GradientDepthBucket } from "@propagate/GradientDepthProbe.ts";
import "@wasm/WasmAutoInit.ts";
import {
  getTrainingSupport,
  type TrainingSupport,
} from "@wasm/WasmModuleLoader.ts";
import { requireWasm } from "@wasm/WasmTopologyOps.ts";

/** Core's export of that name, or an error that says why there is none. */
function core<K extends keyof TrainingSupport>(name: K): TrainingSupport[K] {
  return requireWasm(
    getTrainingSupport()?.[name],
    name,
    undefined,
    "WasmTrainingSupport",
  );
}

/** Read an answer that says itself whether it is one. */
function answerOf<T>(name: string, json: string): T {
  const answer = JSON.parse(json);
  if (answer.ok) return answer;
  throw new WasmError(
    `${name} refused: ${answer.failure.message}`,
    "INVALID_REQUEST",
  );
}

/** Which neurons feed which, as core's depth rules are told it. */
function wiring(
  creature: Creature,
): [Uint8Array, number, Uint32Array, Uint32Array] {
  const { neurons, synapses } = creature;
  // Loops: `TypedArray.from` with a mapper is five times slower here.
  const sourceOnly = new Uint8Array(neurons.length);
  for (let i = 0; i < neurons.length; i++) {
    const { type } = neurons[i];
    if (type === "input" || type === "constant") sourceOnly[i] = 1;
  }
  const from = new Uint32Array(synapses.length);
  const to = new Uint32Array(synapses.length);
  for (let i = 0; i < synapses.length; i++) {
    from[i] = synapses[i].from;
    to[i] = synapses[i].to;
  }
  return [sourceOnly, creature.output, from, to];
}

/** The longest path from an input to each neuron, by index. */
export function coreNeuronDepths(creature: Creature): Uint32Array {
  return core("neuron_depths")(...wiring(creature));
}

/** A run of depths with one neuron each, every one feeding the next. */
export interface CoreSerialChain {
  startDepth: number;
  /** By index, shallowest first. */
  members: number[];
}

/** Every serial chain, shallowest first. */
export function coreSerialChains(creature: Creature): CoreSerialChain[] {
  const flat = core("serial_chains")(...wiring(creature));
  const chains: CoreSerialChain[] = [];
  for (let at = 0; at < flat.length;) {
    const [startDepth, length] = flat.subarray(at, at += 2);
    chains.push({ startDepth, members: [...flat.subarray(at, at += length)] });
  }
  return chains;
}

/** Where the neuron at `index` sits between the inputs and the outputs. */
export function coreLayerBucket(
  creature: Creature,
  index: number,
): LayerBucket {
  return core("layer_bucket")(...wiring(creature), index) as LayerBucket;
}

/** The connections a creature lacks between each depth and the next. */
export function coreSyntheticConnections(
  creature: Creature,
  maxPerTarget: number | undefined,
): { connections: [from: number, to: number][]; skipped: number } {
  const request = {
    creature: creature.exportJSON(),
    // Core counts 0 as no limit, and JSON has no Infinity.
    maxPerTarget: maxPerTarget === Infinity ? 0 : maxPerTarget,
  };
  return answerOf(
    "synthetic_connections",
    core("synthetic_connections")(JSON.stringify(request)),
  );
}

/** Which of `weights` training left within `threshold` of 0, by index. */
export function coreUntrainedConnections(
  weights: Float64Array,
  threshold: number | undefined,
): Uint32Array {
  return core("untrained_connections")(weights, threshold);
}

/**
 * An option as JSON can carry it. JSON would send a number that is not finite as
 * no option at all, and a function or an object is never one of core's, so each
 * goes as text, which core refuses where it reads the option.
 */
function scalar(value: unknown): unknown {
  switch (typeof value) {
    case "undefined":
    case "boolean":
    case "string":
      return value;
    case "number":
      return Number.isFinite(value) ? value : String(value);
    default:
      return value === null ? null : typeof value;
  }
}

/**
 * The settings that training options ask for.
 *
 * @param random - Called once, when neither a learning rate nor a strategy is given
 * @throws {ConfigurationError} When NEAT-AI no longer has an option, or one is
 *   not of its type
 */
export function coreTrainingConfig(
  options: object,
  random: () => number,
): BackPropagationArguments {
  const json = JSON.stringify(Object.fromEntries(
    Object.entries(options).map(([name, value]) => [name, scalar(value)]),
  ));
  const answer = JSON.parse(core("training_config")(json, random));
  if (answer.ok) return answer.config;
  throw new ConfigurationError(answer.failure.message, answer.failure.reason);
}

/** Core's profile of how much gradient reaches each depth. */
export interface CoreGradientDepth {
  samples: number;
  maxDepth: number;
  buckets: CoreGradientDepthBucket[];
  /** The longest serial chain, and what was measured over all of it. */
  serialChain:
    | (CoreSerialChain & { aggregate: CoreGradientDepthBucket })
    | null;
}

/** A {@link GradientDepthBucket}, its squashes in order. */
export type CoreGradientDepthBucket =
  & Omit<GradientDepthBucket, "zeroDerivativeSquashes">
  & { zeroDerivativeSquashes: [squash: string, blamed: number][] };

/** Measure how much gradient reaches each depth of a creature. */
export function coreGradientDepth(
  creature: Creature,
  samples: Float32Array,
  quantileSampleLimit: number | undefined,
): CoreGradientDepth {
  const json = JSON.stringify(creature.exportJSON());
  const answer = answerOf<{ profile: CoreGradientDepth }>(
    "gradient_depth",
    core("gradient_depth")(json, samples, quantileSampleLimit),
  );
  return answer.profile;
}
