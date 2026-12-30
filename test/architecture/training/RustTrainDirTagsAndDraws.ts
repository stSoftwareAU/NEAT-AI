/**
 * Issue #4489: what `trainDir` keeps from the TypeScript orchestration. The
 * engine leaves synapse tags out of its best creature and trace, and a seeded
 * run takes one random draw per data file before the config draws.
 */

import { assert, assertEquals } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { Costs } from "@costs";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { SynapseExport } from "@architecture/SynapseInterfaces.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
} from "@architecture/training/NativeBackpropLibrary.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { withRngTestLock } from "../../_rngTestLock.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);
const CAPABILITIES = Deno.readTextFileSync(
  new URL("capabilities-new.json", FIXTURE_DIR),
);
const COMPLETED_RESPONSE = JSON.parse(Deno.readTextFileSync(
  new URL("ffi-response-new-completed.json", FIXTURE_DIR),
));

/** An `IF` with two roles from `input-1`, and a plain synapse to the output. */
function creatureExport(): CreatureExport {
  return {
    input: 2,
    output: 1,
    forwardOnly: true,
    semanticVersion: "4.0.0",
    neurons: [
      { type: "hidden", uuid: "gate", squash: "IF", bias: 0.1 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "gate", weight: 1, type: "condition" },
      { fromUUID: "input-1", toUUID: "gate", weight: 0.5, type: "negative" },
      { fromUUID: "input-1", toUUID: "gate", weight: 0.7, type: "positive" },
      { fromUUID: "gate", toUUID: "output-0", weight: 0.9 },
    ],
  };
}

/** The synapse from `fromUUID` with role `type`. */
function row(
  synapses: SynapseExport[],
  fromUUID: string,
  type?: string,
): SynapseExport {
  const found = synapses.find((s) =>
    s.fromUUID === fromUUID && s.type === type
  );
  assert(found, `no synapse from ${fromUUID} with role ${type}`);
  return found;
}

const tag = (synapse: SynapseExport) => getTag(synapse, "CRISPR") ?? undefined;

/** Run `trainDir` against an engine that answers with `best`, then `after`. */
function train<T>(
  creature: Creature,
  best: CreatureExport,
  options: TrainOptions,
  after: (
    result: ReturnType<typeof trainDir>,
    dataDir: string,
    request: Record<string, unknown>,
  ) => T,
): T {
  const dataSet: DataRecordInterface[] = [0.25, 0.5, 1].map((value) => ({
    input: new Float32Array([value, value]),
    output: new Float32Array([value]),
  }));
  const dataDir = makeDataDir(dataSet, 1, {
    input: creature.input,
    output: creature.output,
  });
  const traceDir = Deno.makeTempDirSync({ prefix: "neat-rust-tags-" });
  const bestTracePath = `${traceDir}/best-trace.json`;
  Deno.writeTextFileSync(
    bestTracePath,
    JSON.stringify({
      ...best,
      neurons: best.neurons.map((neuron) => ({
        ...neuron,
        trace: {
          count: 2,
          totalBias: 0.25,
          totalAdjustedBias: 0.5,
          hintValue: 0,
          maximumActivation: 1,
          minimumActivation: 0,
        },
      })),
    }),
  );
  const double = nativeBackpropDouble({
    capabilities: CAPABILITIES,
    status: 0,
    payload: JSON.stringify({
      ...COMPLETED_RESPONSE,
      bestCreatureJson: JSON.stringify(best),
      bestTracePath,
    }),
  });
  closeNativeBackpropLibrary();
  try {
    assert(__installNativeBackpropLibraryForTests(double.handle));
    const result = trainDir(
      creature,
      dataDir,
      { iterations: 1, traceStore: traceDir, ...options },
      Costs.find("MSE"),
    );
    return after(result, dataDir, double.received[0]);
  } finally {
    closeNativeBackpropLibrary();
    Deno.removeSync(dataDir, { recursive: true });
    Deno.removeSync(traceDir, { recursive: true });
  }
}

function taggedCreature(): Creature {
  const json = creatureExport();
  row(json.synapses, "gate").tags = [{ name: "CRISPR", value: "plain" }];
  row(json.synapses, "input-1", "positive").tags = [
    { name: "CRISPR", value: "role" },
  ];
  return Creature.fromJSON(json);
}

Deno.test("Issue #4489: synapse tags the engine omits survive training", () => {
  const creature = taggedCreature();
  train(
    creature,
    creatureExport(),
    { disableRandomSamples: true },
    (result) => {
      for (
        const synapses of [
          creature.exportJSON().synapses,
          result.trace.synapses as SynapseExport[],
        ]
      ) {
        assertEquals(tag(row(synapses, "gate")), "plain");
        assertEquals(tag(row(synapses, "input-1", "positive")), "role");
        assertEquals(tag(row(synapses, "input-1", "negative")), undefined);
        assertEquals(tag(row(synapses, "input-0", "condition")), undefined);
      }
    },
  );
});

Deno.test("Issue #4489: tags the engine returns are not overwritten", () => {
  const creature = taggedCreature();
  const best = creatureExport();
  row(best.synapses, "gate").tags = [{ name: "CRISPR", value: "engine" }];
  train(creature, best, { disableRandomSamples: true }, (result) => {
    for (
      const synapses of [
        creature.exportJSON().synapses,
        result.trace.synapses as SynapseExport[],
      ]
    ) {
      assertEquals(tag(row(synapses, "gate")), "engine");
      assertEquals(tag(row(synapses, "input-1", "positive")), "role");
    }
  });
});

for (const disableRandomSamples of [false, true]) {
  Deno.test(`Issue #4489: a seeded run draws once per data file before the config (disableRandomSamples ${disableRandomSamples})`, async () => {
    await withRngTestLock(() => {
      const previous = getRandomNumberGenerator();
      try {
        // Several seeds, as one strategy in four matches by chance.
        for (let seed = 1; seed <= 8; seed++) {
          const creature = Creature.fromJSON(creatureExport());
          setRandomNumberGenerator(createSeededRng(seed));
          train(
            creature,
            creatureExport(),
            { disableRandomSamples },
            (_result, dataDir, request) => {
              const files = [...Deno.readDirSync(dataDir)].filter((entry) =>
                entry.name.endsWith(".bin")
              ).length;
              assert(files > 1, `expected several data files, got ${files}`);
              const rng = createSeededRng(seed);
              setRandomNumberGenerator(rng);
              const draws = disableRandomSamples ? 0 : files;
              for (let i = 0; i < draws; i++) {
                rng.random();
              }
              const strategy =
                createBackPropagationConfig().learningRateStrategy;
              assertEquals(
                request.learningRateStrategy,
                strategy === "warm_restart" ? "warmRestart" : strategy,
                `seed ${seed}`,
              );
            },
          );
        }
      } finally {
        setRandomNumberGenerator(previous);
      }
    });
  });
}
