/**
 * What `DiscoverStructure.analyseSelectedNeurons` asks of the native analysis,
 * what it makes of the answer, and what a cleanup in the meantime waits for
 * (Issues #4126, #4216, #4471).
 *
 * The analysis itself needs a GPU, so a double stands in for it.
 * `neat-ai/tests/analysis.rs` has the Rust side.
 */
import { stubRecording } from "./_stubRecording.ts";
import { recordSamples } from "./_recordSamples.ts";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  DiscoverStructure,
  type DiscoverStructureDeps,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import {
  analyseNeurons,
  type NeuronAnalysisRequest,
  type NeuronFindings,
} from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysis.ts";
import { DiscoveryLibraryLifetime } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryLibraryLifetime.ts";
import { DISCOVERY_GPU_ENV } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import { DEFAULT_MEMORY_CONFIG } from "@config/MemoryConfig.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { getLogger, setLogger, SILENT_LOGGER } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { noFindings, noGpu } from "./_neuronFindings.ts";

function makeCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-1", weight: 0.5 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "output-0", weight: -0.25 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

const FOUND: NeuronFindings = {
  helpfulSynapses: [{
    fromNeuronUuid: "input-1",
    toNeuronUuid: "hidden-1",
    weight: 0.3,
    targetNeuronImpact: 1.0,
    expectedCreatureErrorReduction: 0,
    expectedCreatureScoreGain: 0.5,
    improvedCount: 5,
    totalCount: 10,
  }],
  cutShort: false,
  lines: [],
};

function runtimeIdForUuid(creature: Creature, uuid: string): number {
  const id = creature.neurons.find((neuron) => neuron.uuid === uuid)?.id;
  if (typeof id !== "number") {
    throw new Error(`Missing runtime id for ${uuid}`);
  }
  return id;
}

/** Lets the event loop turn once. */
function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 5));
}

type Analyse = NonNullable<DiscoverStructureDeps["analyseNeurons"]>;

function makeDeps(analyse: Analyse): DiscoverStructureDeps {
  return {
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordTrainingData: stubRecording(),
    analyseNeurons: analyse,
    readDiscoveryRecords: () => ({ success: true, records: [] }),
  };
}

const ONE_RECORD = [{
  input: Float32Array.from([0.1, 0.2]),
  output: Float32Array.from([0.3]),
}];

/**
 * Runs `body` with a recorded structure. Returns the warnings of the log, but
 * for those on how the neurons were chosen.
 */
async function withStructure(
  deps: DiscoverStructureDeps,
  body: (structure: DiscoverStructure, creature: Creature) => Promise<void>,
  options: ConstructorParameters<typeof DiscoverStructure>[4] = {},
): Promise<string[]> {
  await initWasmForTests();
  const warnings: string[] = [];
  const ignore = () => {};
  const before = getLogger();
  setLogger({
    debug: ignore,
    info: ignore,
    warn: (...parts: unknown[]) => warnings.push(parts.join(" ")),
    error: ignore,
  });
  const creature = makeCreature();
  const baseDirectory = await Deno.makeTempDir();
  const structure = new DiscoverStructure(creature, 60, 100, deps, {
    baseDirectory,
    ...options,
  });
  try {
    structure.initialize();
    await recordSamples(structure, ONE_RECORD);
    await body(structure, creature);
  } finally {
    await structure.cleanUp();
    await Deno.remove(baseDirectory, { recursive: true });
    setLogger(before);
  }
  return warnings.filter((line) => !line.includes("Focus selection summary"));
}

Deno.test("analyseSelectedNeurons asks about the neurons it is given (Issue #4471)", async () => {
  const asked: NeuronAnalysisRequest[] = [];
  const analyse: Analyse = (request) => {
    asked.push(request);
    return noFindings();
  };
  const soon = Date.now() + 1000;
  await withStructure(makeDeps(analyse), async (structure, creature) => {
    const focus = ["output-0", "hidden-1"]
      .map((uuid) => runtimeIdForUuid(creature, uuid));
    structure.extendTimeoutForAnalysis(1);
    await structure.analyseSelectedNeurons(focus, soon);
    await structure.analyseSelectedNeurons(focus, soon + 1e9);

    assertEquals(asked[0].creature, creature);
    assertStringIncludes(asked[0].recording, structure.getTempDir());
  }, { costName: "MAE", maxAnalysisMemoryMb: 512 });

  assertEquals(asked[0].neurons, ["output-0", "hidden-1"]);
  assertEquals(asked[0].costName, "MAE");
  assertEquals(asked[0].memoryBudgetMb, 512);
  assertEquals(asked[0].deadline, soon, "the chunk ends first");
  const deadline = asked[1].deadline ?? Infinity;
  assertEquals(deadline < soon + 1e9, true, "the analysis ends first");
});

Deno.test("analyseSelectedNeurons returns what an asynchronous analysis found (Issue #4126)", async () => {
  const analyse = async () => {
    await yieldToEventLoop();
    return FOUND;
  };
  const warnings = await withStructure(
    makeDeps(analyse),
    async (structure, creature) => {
      const hiddenId = runtimeIdForUuid(creature, "hidden-1");
      assertEquals(await structure.analyseSelectedNeurons([hiddenId]), FOUND);
    },
  );
  assertEquals(warnings, []);
});

Deno.test("a failed analysis is logged and does not stop the next one (Issue #4126)", async () => {
  let calls = 0;
  const analyse = async () => {
    const call = ++calls;
    await yieldToEventLoop();
    if (call === 1) throw new Error("native analysis failed");
    return FOUND;
  };
  const warnings = await withStructure(
    makeDeps(analyse),
    async (structure, creature) => {
      const hiddenId = runtimeIdForUuid(creature, "hidden-1");
      const [first, second] = await Promise.all([
        structure.analyseSelectedNeurons([hiddenId]),
        structure.analyseSelectedNeurons([hiddenId]),
      ]);
      assertEquals(first, undefined);
      assertEquals(second, FOUND);
    },
  );
  assertEquals(warnings.length, 1, warnings.join("\n"));
  assertStringIncludes(warnings[0], "native analysis failed");
});

Deno.test("an analysis that memory pressure cancelled gives no candidates (Issue #4200)", async () => {
  const cancelled = Promise.withResolvers<void>();
  const deps: DiscoverStructureDeps = {
    ...makeDeps(async () => {
      await cancelled.promise;
      return FOUND;
    }),
    analysisMemoryGuard: {
      logger: SILENT_LOGGER,
      intervalMs: 5,
      deps: {
        usageBytes: () => undefined,
        childResidentBytes: () => 2,
        cancelMemoryPressure: () => {
          cancelled.resolve();
          return true;
        },
      },
    },
  };
  const warnings = await withStructure(
    deps,
    async (structure, creature) => {
      const hiddenId = runtimeIdForUuid(creature, "hidden-1");
      assertEquals(
        await structure.analyseSelectedNeurons([hiddenId]),
        undefined,
      );
    },
    { memoryConfig: { ...DEFAULT_MEMORY_CONFIG, nativeBudgetBytes: 1 } },
  );
  assertEquals(warnings.length, 1, warnings.join("\n"));
  assertStringIncludes(warnings[0], "cancelled by memory pressure");
});

Deno.test("without a GPU the log says so and there are no findings (Issue #2115)", async () => {
  const warnings = await withStructure(
    makeDeps(noGpu),
    async (structure, creature) => {
      const hiddenId = runtimeIdForUuid(creature, "hidden-1");
      assertEquals(
        await structure.analyseSelectedNeurons([hiddenId]),
        undefined,
      );
    },
  );
  assertEquals(warnings.length, 1, warnings.join("\n"));
  assertStringIncludes(warnings[0], "GPU adapter not available");
});

Deno.test("nothing is asked about no neurons, an unknown neuron, or with discovery off (Issue #4471)", async () => {
  let calls = 0;
  let enabled = true;
  const deps: DiscoverStructureDeps = {
    ...makeDeps(() => {
      calls++;
      return noFindings();
    }),
    isRustDiscoveryEnabled: () => enabled,
  };
  const warnings = await withStructure(deps, async (structure, creature) => {
    const hiddenId = runtimeIdForUuid(creature, "hidden-1");
    assertEquals(await structure.analyseSelectedNeurons([]), undefined);
    assertEquals(
      await structure.analyseSelectedNeurons([hiddenId, 987_654]),
      undefined,
    );
    enabled = false;
    assertEquals(await structure.analyseSelectedNeurons([hiddenId]), undefined);
  });
  assertEquals(calls, 0);
  assertEquals(warnings.length, 2, warnings.join("\n"));
  assertStringIncludes(warnings[0], "987654 is missing a stable wire uuid");
  assertStringIncludes(warnings[1], "Rust discovery unavailable");
});

Deno.test("analyseNeurons refuses at once when the GPU is switched off (Issue #4200)", async () => {
  const before = Deno.env.get(DISCOVERY_GPU_ENV);
  Deno.env.set(DISCOVERY_GPU_ENV, "off");
  try {
    const error = await assertRejects(
      () =>
        analyseNeurons({
          creature: makeCreature(),
          recording: "/nonexistent.parquet",
          neurons: ["output-0"],
          costName: "MSE",
        }),
      DiscoveryError,
      DISCOVERY_GPU_ENV,
    );
    assertEquals(error.reason, "GPU_UNAVAILABLE");
  } finally {
    if (before === undefined) Deno.env.delete(DISCOVERY_GPU_ENV);
    else Deno.env.set(DISCOVERY_GPU_ENV, before);
  }
});

Deno.test("cleanup preserves the discovery directory until the analysis settles (Issue #4126)", async () => {
  await initWasmForTests();
  const creature = makeCreature();
  const hiddenId = runtimeIdForUuid(creature, "hidden-1");
  let release!: (result: NeuronFindings) => void;
  let started!: () => void;
  const pending = new Promise<NeuronFindings>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => started = resolve);
  let removed = false;
  const baseDirectory = await Deno.makeTempDir();
  const structure = new DiscoverStructure(creature, 60, 100, {
    ...makeDeps(() => {
      started();
      return pending;
    }),
    removeTempDir: async (dir) => {
      removed = true;
      await Deno.remove(dir, { recursive: true });
    },
  }, { baseDirectory });
  structure.initialize();
  await recordSamples(structure, [{
    input: Float32Array.from([0.1, 0.2]),
    output: Float32Array.from([0.3]),
  }]);
  const analysis = structure.analyseSelectedNeurons([hiddenId]);
  await entered;
  const cleanup = structure.cleanUp();
  try {
    // Let cleanup progress through its asynchronous steps.
    await yieldToEventLoop();
    assertEquals(removed, false);
  } finally {
    release(FOUND);
    await Promise.all([analysis, cleanup]);
  }
  assertEquals(removed, true);
  await Deno.remove(baseDirectory, { recursive: true });
});

Deno.test("cleanup defers shared library close until another discovery finishes (Issue #4126)", async () => {
  await initWasmForTests();
  let closed = 0;
  const lifetime = new DiscoveryLibraryLifetime(() => closed++);
  let release!: (result: NeuronFindings) => void;
  let started!: () => void;
  const pending = new Promise<NeuronFindings>((resolve) => release = resolve);
  const entered = new Promise<void>((resolve) => started = resolve);
  const creatureA = makeCreature();
  const creatureB = makeCreature();
  const baseA = await Deno.makeTempDir();
  const baseB = await Deno.makeTempDir();
  const deps = {
    ...makeDeps(() =>
      lifetime.run(async () => {
        started();
        return await pending;
      })
    ),
    closeRustLibrary: () => lifetime.close(),
  };
  const a = new DiscoverStructure(creatureA, 60, 100, deps, {
    baseDirectory: baseA,
  });
  const b = new DiscoverStructure(creatureB, 60, 100, deps, {
    baseDirectory: baseB,
  });
  a.initialize();
  b.initialize();
  await recordSamples(b, [{
    input: Float32Array.from([0.1, 0.2]),
    output: Float32Array.from([0.3]),
  }]);
  const analysis = b.analyseSelectedNeurons([
    runtimeIdForUuid(creatureB, "hidden-1"),
  ]);
  await entered;
  try {
    await a.cleanUp();
    assertEquals(closed, 0);
  } finally {
    release(FOUND);
    await analysis;
    await b.cleanUp();
    await Deno.remove(baseA, { recursive: true });
    await Deno.remove(baseB, { recursive: true });
  }
  assertEquals(closed, 2);
});

Deno.test("a requested library close waits for all analyses, including failures", async () => {
  let closed = 0;
  const lifetime = new DiscoveryLibraryLifetime(() => closed++);
  let finish!: () => void;
  let fail!: (reason: Error) => void;
  const first = lifetime.run(() =>
    new Promise<void>((resolve) => finish = resolve)
  );
  const second = lifetime.run(() =>
    new Promise<void>((_resolve, reject) => fail = reject)
  );
  lifetime.close();
  finish();
  await first;
  assertEquals(closed, 0);
  fail(new Error("analysis failed"));
  try {
    await second;
    throw new Error("expected rejection");
  } catch (error) {
    assertEquals((error as Error).message, "analysis failed");
  }
  assertEquals(closed, 1);
});

Deno.test("cleanup waits for a choice of neurons that is under way (Issue #4216)", async () => {
  await initWasmForTests();
  const creature = makeCreature();
  const choiceEntered = Promise.withResolvers<void>();
  const choiceRelease = Promise.withResolvers<void>();
  const base = await Deno.makeTempDir();
  const structure = new DiscoverStructure(creature, 60, 100, {
    ...makeDeps(() => Promise.resolve(FOUND)),
    selectFocusNeurons: async () => {
      choiceEntered.resolve();
      await choiceRelease.promise;
      return {
        mode: "weighted",
        reason: "the only one",
        neurons: [{ uuid: "hidden-1", weight: 1 }],
        removals: [],
        lines: [],
      };
    },
  }, { baseDirectory: base });
  structure.initialize();
  await recordSamples(structure, [{
    input: Float32Array.from([0.1, 0.2]),
    output: Float32Array.from([0.3]),
  }]);
  const choice = structure.selectNeuronsWeightedByError(1, 0);
  await choiceEntered.promise;
  const cleanup = structure.cleanUp();
  try {
    await yieldToEventLoop();
    assertEquals((await Deno.stat(structure.getTempDir())).isDirectory, true);
    assertEquals(creature.neurons.length, 4);
  } finally {
    choiceRelease.resolve();
    await cleanup;
    await Deno.remove(base, { recursive: true });
  }
  assertEquals((await choice).length, 1);
});
