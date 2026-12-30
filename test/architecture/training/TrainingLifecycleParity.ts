/**
 * The training lifecycle as `trainDir` / `trainDirAsync` callers see it,
 * against cases recorded before its TypeScript moved to Rust (Issue #4489).
 * See `test/fixtures/training/README.md`.
 *
 * Replay cases always run: the in-process double answers with the recorded
 * engine response. Live cases run the real engine in
 * `NEAT_AI_BACKPROP_DEADLINE_NEW`, and are ignored when it is unset.
 */
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import {
  trainDir,
  trainDirAsync,
  type TrainingResult,
} from "@architecture/Training.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  nativeBackpropLibFileName,
  type NativeBackpropSymbols,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../../_rngTestLock.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

interface RecordedCase {
  name: string;
  seed: number;
  cost: string;
  traceStore?: boolean;
  /** Records per `.bin` file; all in one file when unset. */
  partition?: number;
  options: TrainOptions;
  creature: CreatureExport;
  dataset: { input: number[]; output: number[] }[];
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  journal: { epoch: number; afterMse: number; accepted: boolean }[];
  bestTrace?: CreatureExport;
  outcome: {
    error: number;
    iteration: number;
    timedOut: boolean;
    bestMeasure: string;
    creature: CreatureExport;
    trace: unknown;
    compact: unknown;
  };
}

const recorded: { capabilities: string; cases: RecordedCase[] } = JSON.parse(
  Deno.readTextFileSync("test/fixtures/training/cases.json"),
);

/** The figure the MSE cost tests in `test/costs/MSE.ts` use. */
const ERROR_TOLERANCE = 1e-6;
/** Weights are f32 and an engine may be built for another CPU. */
const WEIGHT_TOLERANCE = 1e-5;

/** The symbols `trainDir` calls, for loading the engine under test. */
const ENGINE_SYMBOLS: NativeBackpropSymbols = {
  "neat_backprop_abi_version": {
    parameters: [],
    result: "u32",
    nonblocking: false,
  },
  "neat_backprop_version": {
    parameters: [],
    result: "pointer",
    nonblocking: false,
  },
  "neat_backprop_capabilities": {
    parameters: [],
    result: "pointer",
    nonblocking: false,
    optional: true,
  },
  "neat_backprop_train": {
    parameters: ["buffer", "usize", "buffer"],
    result: "i32",
    nonblocking: false,
  },
  "neat_backprop_train_nonblocking": {
    name: "neat_backprop_train",
    parameters: ["pointer", "usize", "pointer"],
    result: "i32",
    nonblocking: true,
  },
  "neat_backprop_buffer_free": {
    parameters: ["buffer"],
    result: "void",
    nonblocking: false,
  },
};

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

interface Run {
  creature: Creature;
  result: TrainingResult;
  /** The trace directory passed as `traceStore`, or `null`. */
  traceDir: string | null;
}

/**
 * Train the recorded inputs with the recorded seed on whatever library is
 * installed. `beforeTrain` gets the trace directory, when the case has one.
 */
async function train(
  sample: RecordedCase,
  entry: typeof trainDir | typeof trainDirAsync,
  beforeTrain: (traceDir: string | null) => void,
): Promise<Run> {
  const creature = Creature.fromJSON(structuredClone(sample.creature));
  creature.validate();
  const records = sample.dataset.map((r) => ({
    input: new Float32Array(r.input),
    output: new Float32Array(r.output),
  }));
  const dataDir = makeDataDir(records, sample.partition ?? records.length, {
    input: creature.input,
    output: creature.output,
  });
  const traceDir = sample.traceStore ? await Deno.makeTempDir() : null;
  const previousRng = getRandomNumberGenerator();
  try {
    beforeTrain(traceDir);
    setRandomNumberGenerator(createSeededRng(sample.seed));
    const options: TrainOptions = {
      ...sample.options,
      ...(traceDir === null ? {} : { traceStore: traceDir }),
    };
    const result = await entry(
      creature,
      dataDir,
      options,
      Costs.find(sample.cost),
    );
    return { creature, result, traceDir };
  } finally {
    setRandomNumberGenerator(previousRng);
    await Deno.remove(dataDir, { recursive: true });
    if (traceDir !== null) await Deno.remove(traceDir, { recursive: true });
  }
}

/** The last epoch was rejected as worse, and the best one is what is kept. */
function assertBestKept(sample: RecordedCase, error: number): void {
  const accepted = sample.journal.filter((e) => e.accepted);
  const last = sample.journal[sample.journal.length - 1];
  assertEquals(last.accepted, false, "the last epoch was rejected");
  assert(accepted.length < sample.journal.length);
  assertEquals(error, Math.min(...accepted.map((e) => e.afterMse)));
  assert(last.afterMse > error, "the last epoch is worse than the best");
}

/** Each `[from, to, tag]` edge carries its `edge` tag. */
function assertEdgeTags(
  creature: unknown,
  edges: [string, string, string][],
): void {
  const { synapses } = creature as CreatureExport;
  for (const [from, to, value] of edges) {
    const edge = synapses.find((s) => s.fromUUID === from && s.toUUID === to);
    assertEquals(edge?.tags, [{ name: "edge", value }], `${from} -> ${to}`);
  }
}

/** A frozen neuron and synapse kept to the bit, with the metadata around them. */
function assertFrozenAndMetadata(
  { creature, result }: Run,
  frozenNeuron: string,
  neuronTags: [string, string][],
  edgeTags: [string, string, string][],
): void {
  const exported = creature.exportJSON();
  const hidden = exported.neurons.find((n) => n.uuid === frozenNeuron);
  assertEquals(hidden?.bias, 0.25);
  assertEquals(hidden?.frozen, true);
  const edge = exported.synapses.find((s) =>
    s.fromUUID === frozenNeuron && s.toUUID === "output-0"
  );
  assertEquals(edge?.weight, 0.3);
  assertEquals(edge?.frozen, true);
  for (const [uuid, value] of neuronTags) {
    const neuron = exported.neurons.find((n) => n.uuid === uuid);
    assertEquals(neuron?.tags, [{ name: "role", value }], uuid);
  }
  assertEdgeTags(exported, edgeTags);
  assertEdgeTags(result.trace, edgeTags);
  assertEquals(
    exported.tags?.find((t) => t.name === "lineage")?.value,
    "fixture",
  );
  assertEquals(exported.semanticVersion, "4.0.0");
}

/** A trace without what `trainDir` adds to the engine's: output ids and tags. */
function engineView(trace: unknown) {
  const { neurons, synapses } = json(trace) as CreatureExport;
  return {
    neurons: neurons.map(({ id: _id, ...neuron }) => neuron),
    synapses: synapses.map(({ tags: _tags, ...synapse }) => synapse),
  };
}

/** Literal checks for the behaviour a case was recorded to show. */
type Expectation = (sample: RecordedCase, run: Run) => void;
const EXPECTATIONS = new Map<string, Expectation>([
  ["best_epoch_is_not_last", (sample, { result }) => {
    assertBestKept(sample, result.error);
  }],
  ["frozen_parts_and_metadata", (_sample, run) => {
    assertFrozenAndMetadata(run, "h1", [["h1", "anchor"], ["h2", "free"]], [
      ["h1", "output-0", "kept"],
      ["h2", "output-0", "free"],
    ]);
  }],
  ["worst_epoch_last_keeps_everything", (sample, run) => {
    // The journal's `afterMse` is the output-weighted figure, as the error is.
    assertBestKept(sample, run.result.error);
    assertFrozenAndMetadata(run, "h-frozen", [
      ["h-free", "free"],
      ["h-frozen", "anchor"],
      ["output-0", "first"],
    ], [
      ["input-0", "h-free", "in-free"],
      ["h-free", "output-0", "out-free"],
      ["h-frozen", "output-0", "kept"],
    ]);
    assertEquals(
      engineView(run.result.trace),
      engineView(sample.bestTrace),
      "the returned trace is the engine's best trace",
    );
  }],
  ["expired_deadline", (sample, { creature, result }) => {
    assertEquals(result.error, 0.4321);
    assertEquals(result.timedOut, true);
    assertEquals(
      json(creature.exportJSON()),
      json(Creature.fromJSON(structuredClone(sample.creature)).exportJSON()),
      "nothing was trained",
    );
  }],
]);

async function replay(
  sample: RecordedCase,
  entry: typeof trainDir | typeof trainDirAsync,
): Promise<void> {
  // The double's payload is fixed at install, after the trace file exists.
  let received: Record<string, unknown>[] = [];
  closeNativeBackpropLibrary();
  try {
    const run = await train(sample, entry, (traceDir) => {
      const response = { ...sample.response };
      if (traceDir !== null) {
        const tracePath = join(traceDir, "recorded-best-trace.json");
        Deno.writeTextFileSync(tracePath, JSON.stringify(sample.bestTrace));
        response.bestTracePath = tracePath;
      }
      const double = nativeBackpropDouble({
        capabilities: recorded.capabilities,
        status: 0,
        payload: JSON.stringify(response),
      });
      received = double.received;
      assert(__installNativeBackpropLibraryForTests(double.handle));
    });

    assertEquals(received.length, 1, "one native train call");
    const { trainingData, outputDir, traceStore, creatureJson, ...sent } =
      received[0];
    assertEquals(typeof trainingData, "string");
    assertEquals(typeof outputDir, "string");
    assertEquals(traceStore, run.traceDir);
    if (sample.options.disableRandomSamples !== true) {
      // The engine seed is a fresh random draw each run.
      const seed = sent.seed as number;
      assert(Number.isInteger(seed) && seed >= 0 && seed <= 0xffff_ffff);
      delete sent.seed;
    }
    assertEquals(
      { ...sent, creature: JSON.parse(creatureJson as string) },
      sample.request,
      "request sent to the engine",
    );

    const { result, creature } = run;
    const expected = sample.outcome;
    assertEquals(result.error, expected.error);
    assertEquals(result.iteration, expected.iteration);
    assertEquals(result.timedOut, expected.timedOut);
    assertEquals(result.bestMeasure, expected.bestMeasure);
    assertEquals(json(creature.exportJSON()), expected.creature);
    assertEquals(json(result.trace), expected.trace);
    assertEquals(json(result.compact ?? null), expected.compact);
    EXPECTATIONS.get(sample.name)?.(sample, run);
  } finally {
    closeNativeBackpropLibrary();
    closeNeatAiLibrary();
  }
}

for (const sample of recorded.cases) {
  Deno.test(`training_lifecycle_parity: ${sample.name}`, async () => {
    await withRngTestLock(async () => {
      await replay(sample, trainDir);
      await replay(sample, trainDirAsync);
    });
  });
}

/** Same neurons and synapses in order, every bias and weight close. */
function assertSameNetwork(actual: unknown, expected: unknown): void {
  const a = json(actual) as CreatureExport;
  const b = expected as CreatureExport;
  const shape = (c: CreatureExport) => ({
    neurons: c.neurons.map((n) => [n.uuid, n.squash]),
    synapses: c.synapses.map((s) => [s.fromUUID, s.toUUID, s.type ?? null]),
  });
  assertEquals(shape(a), shape(b));
  const values = (c: CreatureExport) => [
    ...c.neurons.map((n) => n.bias),
    ...c.synapses.map((s) => s.weight),
  ];
  const recordedValues = values(b);
  values(a).forEach((value, i) =>
    assertAlmostEquals(value, recordedValues[i], WEIGHT_TOLERANCE)
  );
}

function engineDir(): string | undefined {
  return Deno.env.get("NEAT_AI_BACKPROP_DEADLINE_NEW")?.trim() || undefined;
}

const liveDir = engineDir();

/** Why a case cannot run live, or `undefined` when it can. */
function liveSkipReason(sample: RecordedCase): string | undefined {
  if (sample.options.disableRandomSamples !== true) {
    return "SKIPPED: the engine seed is a random draw";
  }
  return liveDir === undefined
    ? "REQUIRES NEAT_AI_BACKPROP_DEADLINE_NEW"
    : undefined;
}

for (const sample of recorded.cases) {
  const name = `training_lifecycle_parity: ${sample.name} (real engine)`;
  const reason = liveSkipReason(sample);
  Deno.test({
    name: reason === undefined ? name : `[${reason}] ${name}`,
    ignore: reason !== undefined,
    fn: async () => {
      await withRngTestLock(async () => {
        closeNativeBackpropLibrary();
        try {
          const { result, creature } = await train(sample, trainDir, () => {
            const engine = Deno.dlopen(
              join(liveDir!, nativeBackpropLibFileName()),
              ENGINE_SYMBOLS,
            );
            assert(__installNativeBackpropLibraryForTests(engine));
          });
          assertAlmostEquals(
            result.error,
            sample.outcome.error,
            ERROR_TOLERANCE,
          );
          assertSameNetwork(creature.exportJSON(), sample.outcome.creature);
          assertSameNetwork(result.trace, sample.outcome.trace);
        } finally {
          closeNativeBackpropLibrary();
          closeNeatAiLibrary();
        }
      });
    },
  });
}
