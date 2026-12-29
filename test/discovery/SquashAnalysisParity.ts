import { assert, assertEquals, assertRejects } from "@std/assert";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { CandidateHarmfulNeuron } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import {
  adoptDiscoveryTeardownLatch,
  DiscoveryTeardownLatch,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { recordDiscovery } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
import { analyseSquashes } from "@architecture/ErrorGuidedStructuralEvolution/SquashAnalysis.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Creature } from "@creature";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { removeHarmfulNeuron } from "./_oneChange.ts";

/**
 * The search for better activation functions, from a real recording through the
 * Rust library. What it finds in many kinds of recording is tested next to it,
 * in `neat-ai/tests/squash_analysis.rs`. The parity gate runs these by name
 * (Issue #4471).
 */

/** Two neurons that each hear one input and give it on. */
function pair(): Creature {
  return Creature.fromJSON({
    input: 2,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "hidden-a", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "hidden-b", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 1 },
      { fromUUID: "input-1", toUUID: "hidden-b", weight: 1 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 1 },
      { fromUUID: "hidden-b", toUUID: "output-1", weight: 1 },
    ],
  });
}

const HOW = { sanitizeResources: false, sanitizeOps: false };

interface Recording {
  creature: Creature;
  structure: DiscoverStructure;
  cleanUp: () => Promise<void>;
  /** What it logged about each neuron. */
  lines: () => string[];
  ids: number[];
}

/**
 * Records {@link pair} while it is asked for `ideal` of the first input, and
 * gives the recording to `look`. The first neuron has `error` in every sample,
 * if that is given.
 */
async function withRecording(
  ideal: (input: number) => number,
  look: (recording: Recording) => Promise<void>,
  { verbose = true, error }: { verbose?: boolean; error?: number } = {},
): Promise<void> {
  await initWasmForTests();
  const creature = pair();
  CreatureUtil.makeUUID(creature);
  const folder = await Deno.makeTempDir();
  const structure = new DiscoverStructure(creature, 600, 1000, {
    recordDiscovery: (input) => {
      const neurons = input.training_data.flatMap((one) =>
        one.neuron_data ?? []
      );
      for (const neuron of neurons) {
        if (error !== undefined && neuron.neuron_uuid === "hidden-a") {
          neuron.errors = [error];
        }
      }
      return recordDiscovery(input);
    },
  }, { baseDirectory: folder });
  const logger = getLogger();
  const said: string[] = [];
  let cleaned = false;
  const log = (...parts: unknown[]) => void said.push(parts.join(" "));
  setLogger({ debug: log, info: log, warn: log, error: log });
  try {
    structure.configureLogging({ verbose, discoveryID: "squash" });
    const pending = new Map<number, Promise<void>>();
    structure.initialize(pending);
    const samples = Array.from({ length: 200 }, (_, at) => {
      const input = at / 25 - 4;
      return {
        input: Float32Array.of(input, input),
        output: Float32Array.of(ideal(input), input),
      };
    });
    assert(structure.record(samples, pending));
    await Promise.all(pending.values());
    assert(await structure.flushRustRecording());
    await look({
      creature,
      structure,
      cleanUp: () => {
        cleaned = true;
        return structure.cleanUp();
      },
      lines: () => said.filter((line) => line.includes("[discovery-analysis]")),
      ids: ["hidden-a", "hidden-b"].map((uuid) =>
        creature.neurons.find((neuron) => neuron.uuid === uuid)!.id
      ),
    });
  } finally {
    setLogger(logger);
    if (!cleaned) await structure.cleanUp();
    await Deno.remove(folder, { recursive: true });
    closeNeatAiLibrary();
  }
}

Deno.test(
  "squash_analysis_recording_parity",
  HOW,
  () =>
    withRecording(Math.tanh, async ({ structure, lines, ids }) => {
      const harmful: CandidateHarmfulNeuron[] = [];
      let cut = false;
      const found = await structure.analyzeSelectedNeuronsSquashes(
        ids,
        harmful,
        undefined,
        () => cut = true,
      );
      // The second neuron is right already.
      assertEquals(
        found?.map((one) => [one.neuronUuid, one.previousSquash, one.squash]),
        [["hidden-a", "IDENTITY", "TANH"]],
      );
      assert(found![0].expectedCreatureScoreGain > 0);
      assert(found![0].improvedError < found![0].currentError);
      assertEquals(harmful, []);
      assertEquals(cut, false);
      assertEquals(
        lines().map((line) => /neuron=\S+ outcome=\S+/.exec(line)?.[0]),
        [
          "neuron=hidden-a outcome=candidate",
          "neuron=hidden-b outcome=none",
        ],
      );
    }),
);

Deno.test(
  "squash analysis - a neuron whose error is beyond reason can be taken out",
  HOW,
  () =>
    withRecording(Math.tanh, async ({ creature, structure, ids }) => {
      const harmful: CandidateHarmfulNeuron[] = [];
      await structure.analyzeSelectedNeuronsSquashes(ids, harmful);
      assertEquals(harmful.map((one) => one.neuronUuid), ["hidden-a"]);
      assert(harmful[0].errorMagnitude > 1e10);
      assertEquals(harmful[0].sampleCount, 200);
      const without = removeHarmfulNeuron(creature, harmful[0]);
      assert(without);
      assert(!without.neurons.some((neuron) => neuron.uuid === "hidden-a"));
    }, { error: 1e16 }),
);

Deno.test(
  "squash analysis - a deadline that has passed stops it",
  HOW,
  () =>
    withRecording(Math.tanh, async ({ structure, lines, ids }) => {
      let cut = false;
      const found = await structure.analyzeSelectedNeuronsSquashes(
        ids,
        undefined,
        Date.now() - 1000,
        () => cut = true,
      );
      assertEquals(found, []);
      assert(cut);
      assertEquals(lines().length, 2);
      for (const line of lines()) {
        assert(
          line.includes("outcome=skipped-deadline stage=before-load"),
          line,
        );
      }
    }),
);

Deno.test(
  "squash analysis - says nothing when discovery is not to log",
  HOW,
  () =>
    withRecording(Math.tanh, async ({ structure, lines, ids }) => {
      const found = await structure.analyzeSelectedNeuronsSquashes(ids);
      assertEquals(found?.length, 1);
      assertEquals(lines(), []);
    }, { verbose: false }),
);

Deno.test(
  "squash analysis - cleaning up waits for it (Issue #4216)",
  HOW,
  () =>
    withRecording(Math.tanh, async ({ structure, cleanUp, ids }) => {
      const analysis = structure.analyzeSelectedNeuronsSquashes(ids);
      const cleaned = cleanUp();
      assertEquals((await analysis)?.length, 1);
      await cleaned;
    }),
);

Deno.test(
  "squash analysis - names the recording that it cannot read",
  HOW,
  async () => {
    const error = await assertRejects(
      () => analyseSquashes(pair(), "gone.parquet", ["hidden-a"], Infinity),
      DiscoveryError,
      "gone.parquet",
    );
    assert(error.message.includes("hidden-a"), error.message);
    closeNeatAiLibrary();
  },
);

Deno.test("squash analysis - is refused once the worker is about to end", async () => {
  const latch = new DiscoveryTeardownLatch();
  adoptDiscoveryTeardownLatch(latch.buffer);
  try {
    latch.begin();
    await assertRejects(
      () => analyseSquashes(pair(), "any.parquet", [], Infinity),
      DiscoveryError,
      "worker teardown has begun",
    );
  } finally {
    adoptDiscoveryTeardownLatch(new DiscoveryTeardownLatch().buffer);
    closeNeatAiLibrary();
  }
});
