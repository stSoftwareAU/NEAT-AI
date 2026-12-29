import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertNotEquals,
} from "@std/assert";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import {
  adoptDiscoveryTeardownLatch,
  DiscoveryTeardownLatch,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { recordTrainingData } from "@architecture/ErrorGuidedStructuralEvolution/Recording.ts";
import { readDiscoveryRecords } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Creature } from "@creature";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import {
  recordSamples,
  writeSamples,
} from "../ErrorGuidedStructuralEvolution/_recordSamples.ts";
import { initWasmForTests } from "../_initWasm.ts";

/**
 * The recording of what a creature does with the training data, through the
 * Rust library. What it records of many kinds of creature is tested next to it,
 * in `neat-ai/tests/recording.rs`. The parity gate runs these by name
 * (Issue #4471).
 */

const HOW = { sanitizeResources: false, sanitizeOps: false };

/** Gives out twice what it hears. */
function doubling(): Creature {
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 2 }],
  });
  CreatureUtil.makeUUID(creature);
  return creature;
}

/** One sample for each of `inputs`, that ought to give 1. */
const samples = (...inputs: number[]) =>
  inputs.map((input) => ({
    input: Float32Array.of(input),
    output: Float32Array.of(1),
  }));

async function withStructure(
  look: (structure: DiscoverStructure, lines: string[]) => Promise<void>,
  verbose = true,
): Promise<void> {
  await initWasmForTests();
  const folder = await Deno.makeTempDir();
  const structure = new DiscoverStructure(doubling(), 600, 1000, {}, {
    baseDirectory: folder,
  });
  const logger = getLogger();
  const lines: string[] = [];
  const log = (...parts: unknown[]) => void lines.push(parts.join(" "));
  setLogger({ debug: log, info: log, warn: log, error: log });
  try {
    structure.configureLogging({ verbose, discoveryID: "recording" });
    structure.initialize();
    await look(structure, lines);
  } finally {
    setLogger(logger);
    await structure.cleanUp();
    await Deno.remove(folder, { recursive: true });
    closeNeatAiLibrary();
  }
}

Deno.test(
  "recording_through_rust_parity",
  HOW,
  () =>
    withStructure(async (structure) => {
      const recorded = await recordSamples(structure, samples(0.5, 1, 1.5));

      assert(recorded.complete && !recorded.timedOut);
      assertEquals([recorded.records, recorded.files, recorded.fileSet], [
        3,
        1,
        1,
      ]);
      assertEquals([recorded.coverage, recorded.tooLittle], [1, null]);
      assertEquals(recorded.errors.map(({ uuid }) => uuid), ["output-0"]);
      assertAlmostEquals(recorded.errors[0].error, 3, 1e-6);

      const read = await readDiscoveryRecords({
        parquet_file: recorded.recording!,
        neuron_uuid: "output-0",
      });
      const made = read?.records?.map(({ activation, errors }) => [
        activation,
        ...errors,
      ]);
      assertEquals(made, [[1, 0], [2, -1], [3, -2]]);
    }),
);

/** What is recorded of a few of 100 samples in a run with this seed. */
async function sampled(seed: number): Promise<number[] | undefined> {
  const before = getRandomNumberGenerator();
  setRandomNumberGenerator(createSeededRng(seed));
  let taken: number[] | undefined;
  try {
    await withStructure(async (structure) => {
      const file = `${structure.getTempDir()}/samples.bin`;
      await writeSamples(file, samples(...Array(100).keys()));
      const { recording } = await structure.record({
        files: [file],
        sampleRate: 0.05,
        batchSize: 100,
        minimumCoverage: 0,
      });
      const read = await readDiscoveryRecords({
        parquet_file: recording!,
        neuron_uuid: "output-0",
      });
      taken = read?.records?.map(({ activation }) => activation);
    });
  } finally {
    setRandomNumberGenerator(before);
  }
  return taken;
}

Deno.test(
  "recording - takes the same samples each time that a run has a seed",
  HOW,
  async () => {
    const taken = await sampled(1);
    assertEquals(taken?.length, 5);
    assertEquals(await sampled(1), taken);
    assertNotEquals(await sampled(2), taken);
  },
);

Deno.test(
  "recording - nothing to record is no failure",
  HOW,
  () =>
    withStructure(async (structure) => {
      const recorded = await recordSamples(structure, []);
      assert(recorded.complete);
      assertEquals([recorded.records, recorded.recording], [0, null]);
    }),
);

Deno.test(
  "recording - says what went wrong, also when it is to be quiet",
  HOW,
  () =>
    withStructure(async (structure, lines) => {
      // Something stands where the chunks have to go.
      await Deno.writeTextFile(`${structure.getTempDir()}/chunks`, "");
      const recorded = await recordSamples(structure, samples(1));
      assert(!recorded.complete);
      assert(lines.some((line) => line.includes("chunks")), lines.join("\n"));
    }, false),
);

Deno.test(
  "recording - stops once the worker is about to end",
  HOW,
  async () => {
    const folder = await Deno.makeTempDir();
    const latch = new DiscoveryTeardownLatch();
    adoptDiscoveryTeardownLatch(latch.buffer);
    try {
      const file = `${folder}/samples.bin`;
      await writeSamples(file, samples(...Array(1000).fill(1)));
      // One file may not come twice, unless there are others.
      const other = `${folder}/other.bin`;
      await Deno.copyFile(file, other);
      const files = Array(100_000).fill([file, other]).flat();
      const recording = recordTrainingData({
        creature: doubling(),
        files,
        folder,
        sampleRate: 1,
        batchSize: 1000,
        recordsPerChunk: 100_000,
        bytesPerChunk: 1e9,
        keepChunks: false,
        minimumCoverage: 0,
      });
      latch.begin();
      const recorded = await recording;
      assert(!recorded.complete);
      assert(recorded.files < files.length);
      assertEquals(recorded.lines.map(({ text }) => text), [
        "The recording was stopped.",
      ]);
    } finally {
      adoptDiscoveryTeardownLatch(new DiscoveryTeardownLatch().buffer);
      await Deno.remove(folder, { recursive: true });
      closeNeatAiLibrary();
    }
  },
);
