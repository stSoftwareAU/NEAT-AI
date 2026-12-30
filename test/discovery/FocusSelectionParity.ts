import { assert, assertEquals, assertRejects } from "@std/assert";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { recordDiscovery } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Creature } from "@creature";
import { TopologyError } from "@errors/TopologyError.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";

/**
 * The choice of the neurons that an analysis looks at, from a real recording
 * through the Rust library. What it chooses in many kinds of recording is
 * tested next to it, in `neat-ai/tests/focus_selection.rs`. The parity gate
 * runs these by name (Issue #4471).
 */

/** Neurons with less and less to say. The output hardly hears the last one. */
function fading(): Creature {
  const weights = [1, 0.5, 0.25, 1e-9];
  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      ...weights.map((_, at) => ({
        type: "hidden" as const,
        uuid: `hidden-${at}`,
        squash: "IDENTITY",
        bias: 0,
      })),
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: weights.flatMap((weight, at) => [
      { fromUUID: "input-0", toUUID: `hidden-${at}`, weight: 1 },
      { fromUUID: `hidden-${at}`, toUUID: "output-0", weight },
    ]),
  });
}

const HOW = { sanitizeResources: false, sanitizeOps: false };

interface Recording {
  structure: DiscoverStructure;
  /** The UUIDs of the neurons with these ids. */
  names: (ids: number[]) => (string | undefined)[];
  /** What it logged since the recording. */
  lines: string[];
  /** The file that says how the neurons were chosen. */
  trace: (name?: string) => Promise<Trace>;
}

interface Trace {
  selectionMethod: string;
  totalCandidates: number;
  selectedCount: number;
  retryNumber?: number;
  candidates: {
    neuronUuid: string;
    totalError: number;
    impact: number;
    potentialErrorReduction: number;
    selected: boolean;
  }[];
}

/** Gives a recording of {@link fading} to `look`. */
async function withRecording(
  look: (recording: Recording) => Promise<void>,
  { verbose = true, record = true }: { verbose?: boolean; record?: boolean } =
    {},
): Promise<void> {
  await initWasmForTests();
  const creature = fading();
  CreatureUtil.makeUUID(creature);
  const folder = await Deno.makeTempDir();
  const structure = new DiscoverStructure(creature, 600, 1000, {
    recordDiscovery,
  }, { baseDirectory: folder });
  const logger = getLogger();
  const lines: string[] = [];
  const log = (...parts: unknown[]) => void lines.push(parts.join(" "));
  setLogger({ debug: log, info: log, warn: log, error: log });
  try {
    structure.configureLogging({ verbose, discoveryID: "focus" });
    const pending = new Map<number, Promise<void>>();
    structure.initialize(pending);
    if (record) {
      const samples = Array.from({ length: 100 }, (_, at) => ({
        input: Float32Array.of(at / 25 - 2),
        output: Float32Array.of(3),
      }));
      assert(structure.record(samples, pending));
      await Promise.all(pending.values());
      assert(await structure.flushRustRecording());
    }
    lines.length = 0;
    await look({
      structure,
      names: (ids) =>
        ids.map((id) =>
          creature.neurons.find((neuron) => neuron.id === id)?.uuid
        ),
      lines,
      trace: async (name = "focus-selection") =>
        JSON.parse(
          await Deno.readTextFile(`${structure.getTempDir()}/${name}.json`),
        ),
    });
  } finally {
    setLogger(logger);
    await structure.cleanUp();
    await Deno.remove(folder, { recursive: true });
    closeNeatAiLibrary();
  }
}

Deno.test(
  "focus_selection_recording_parity",
  HOW,
  () =>
    withRecording(async ({ structure, names, lines, trace }) => {
      const chosen = await structure.selectNeuronsWeightedByError(2, 1e-3);
      assertEquals(chosen.length, 2);
      assertEquals(new Set(chosen).size, 2);

      const last = structure.getLastFocusSelection();
      assertEquals(last?.mode, "weighted");
      assertEquals(last?.neurons.map(({ id }) => id), chosen);
      assert(last!.neurons.every(({ weight }) => weight! > 0));
      assert(last!.weightConcentrationRatio! > 0);

      // The neuron that the output hardly hears is not worth it.
      const told = await trace();
      assertEquals(told.selectionMethod, "weighted");
      assertEquals(told.totalCandidates, 4);
      assertEquals(told.selectedCount, 2);
      assert(told.candidates.every((one) => one.totalError > 0));
      assert(told.candidates.every((one) => one.neuronUuid !== "hidden-3"));
      assertEquals(
        told.candidates.filter((one) => one.selected)
          .map((one) => one.neuronUuid).sort(),
        names(chosen).toSorted(),
      );

      // Instead, the creature may do without it.
      const removals = structure.getRemovalCandidates();
      assertEquals(removals?.map((one) => one.neuronUuid), ["hidden-3"]);
      assert(Number.isFinite(removals![0].meanActivation));
      assert(lines.some((line) => line.includes("Found 1 removal candidate ")));
      assert(lines.some((line) => line.includes("selection prioritised: ")));
    }),
);

Deno.test(
  "focus selection - chooses all that are worth it, and no other",
  HOW,
  () =>
    withRecording(async ({ structure, names, trace }) => {
      const all = await structure.selectNeuronsWeightedByError(10, 1e-3);
      assertEquals(names(all).toSorted(), [
        "hidden-0",
        "hidden-1",
        "hidden-2",
        "output-0",
      ]);
      const { candidates } = await trace();
      const gains = candidates.map((one) => one.potentialErrorReduction)
        .toSorted((one, other) => one - other);
      assertEquals(gains.length, 4);

      // A cost between the two smallest gains leaves the smallest out.
      const cost = (gains[0] + gains[1]) / 2;
      const fewer = await structure.selectNeuronsWeightedByError(10, cost, 1);
      assertEquals(fewer.length, 3);
      const retry = await trace("focus-selection-retry-1");
      assertEquals(retry.retryNumber, 1);
      assert(
        retry.candidates.every((one) => one.potentialErrorReduction > cost),
      );
    }),
);

Deno.test(
  "focus selection - draws the same neurons each time that a run has a seed",
  HOW,
  () =>
    withRecording(async ({ structure }) => {
      const before = getRandomNumberGenerator();
      const draw = async (seed: number) => {
        setRandomNumberGenerator(createSeededRng(seed));
        const first = await structure.selectNeuronsWeightedByError(3, 1e-3);
        const second = await structure.selectNeuronsWeightedByError(3, 1e-3);
        return [...first, ...second].join();
      };
      try {
        const drawn = await draw(1);
        assertEquals(await draw(1), drawn);
        const others = [await draw(2), await draw(3), await draw(4)];
        assert(others.some((other) => other !== drawn));
      } finally {
        setRandomNumberGenerator(before);
      }
    }),
);

Deno.test(
  "focus selection - chooses none when nothing is worth it",
  HOW,
  () =>
    withRecording(async ({ structure, lines }) => {
      assertEquals(await structure.selectNeuronsWeightedByError(10, 1e9), []);
      assert(
        lines.some((line) =>
          line.includes(
            "neurons have potentialErrorReduction below costOfGrowth",
          )
        ),
      );
    }),
);

Deno.test(
  "focus selection - serves the neurons that the caller named first",
  HOW,
  () =>
    withRecording(async ({ structure, names }) => {
      structure.setForcedFocusNeurons(["hidden-3", "output-0", "hidden-0"]);
      const choose = async () =>
        names(await structure.selectNeuronsWeightedByError(2, 1e-3));
      assertEquals(await choose(), ["hidden-3", "output-0"]);
      assertEquals(structure.getLastFocusSelection()?.mode, "forced");
      assertEquals(await choose(), ["hidden-0"]);
      assertEquals((await choose()).length, 2);
      assertEquals(structure.getLastFocusSelection()?.mode, "weighted");
    }),
);

Deno.test(
  "focus selection - says nothing when discovery is not to log",
  HOW,
  () =>
    withRecording(async ({ structure, lines }) => {
      assertEquals(
        (await structure.selectNeuronsWeightedByError(2, 1e-3)).length,
        2,
      );
      // Loading the library is told however quiet discovery is.
      assertEquals(
        lines.filter((line) => !line.includes("library loaded")),
        [],
      );
    }, { verbose: false }),
);

Deno.test(
  "focus selection - chooses none before anything is recorded",
  HOW,
  () =>
    withRecording(async ({ structure, lines }) => {
      assertEquals(await structure.selectNeuronsWeightedByError(2, 1e-3), []);
      assertEquals(lines, ["No recorded data to choose neurons from."]);
    }, { record: false }),
);

Deno.test(
  "focus selection - refuses a neuron that the creature does not have",
  HOW,
  () =>
    withRecording(async ({ structure }) => {
      const deps = (structure as unknown as {
        deps: { selectFocusNeurons: unknown };
      }).deps;
      deps.selectFocusNeurons = () =>
        Promise.resolve({
          mode: "weighted",
          reason: "made up",
          neurons: [{ uuid: "gone" }],
          removals: [],
          lines: [],
        });
      await assertRejects(
        () => structure.selectNeuronsWeightedByError(2, 1e-3),
        TopologyError,
        "gone",
      );
    }),
);
