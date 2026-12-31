/**
 * The training lifecycle as `trainDir` / `trainDirAsync` callers see it,
 * against cases recorded before its TypeScript moved to Rust (Issue #4489).
 * See `test/fixtures/training/README.md`.
 *
 * `neat-ai/tests/training_run.rs` holds the run inside the library to the same
 * cases. A case recorded with a drawn seed is only there, because the seed was
 * not recorded.
 */
import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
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
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../../_rngTestLock.ts";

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

const recorded: { cases: RecordedCase[] } = JSON.parse(
  Deno.readTextFileSync("test/fixtures/training/cases.json"),
);

/** The figure the MSE cost tests in `test/costs/MSE.ts` use. */
const ERROR_TOLERANCE = 1e-6;
/** Weights are f32 and an engine may be built for another CPU. */
const WEIGHT_TOLERANCE = 1e-5;

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

interface Run {
  creature: Creature;
  result: TrainingResult;
}

/** Train the recorded inputs with the recorded seed. */
async function train(
  sample: RecordedCase,
  entry: typeof trainDir | typeof trainDirAsync,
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
    return { creature, result };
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
  assertAlmostEquals(
    error,
    Math.min(...accepted.map((e) => e.afterMse)),
    ERROR_TOLERANCE,
  );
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
    // The returned trace is the engine's best trace.
    assertSameNetwork(run.result.trace, sample.bestTrace);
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

/** What `trainDir` gave, but for the last bits and the tag of the round. */
function assertAsRecorded(sample: RecordedCase, run: Run): void {
  const { result, creature } = run;
  const { outcome } = sample;
  assertAlmostEquals(result.error, outcome.error, ERROR_TOLERANCE);
  assertEquals(result.iteration, outcome.iteration);
  assertEquals(result.timedOut, outcome.timedOut);
  assertEquals(result.bestMeasure, outcome.bestMeasure);
  assertSameNetwork(creature.exportJSON(), outcome.creature);
  assertSameNetwork(result.trace, outcome.trace);
  assertEquals(result.compact === undefined, outcome.compact === null);
  if (result.compact) assertSameNetwork(result.compact, outcome.compact);
  EXPECTATIONS.get(sample.name)?.(sample, run);
}

for (const sample of recorded.cases) {
  if (sample.options.disableRandomSamples !== true) continue;
  Deno.test(`training_lifecycle_parity: ${sample.name}`, async () => {
    await withRngTestLock(async () => {
      assertAsRecorded(sample, await train(sample, trainDir));
      assertAsRecorded(sample, await train(sample, trainDirAsync));
    });
  });
}
