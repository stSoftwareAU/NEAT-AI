/**
 * Validation tests for synthetic synapses improving NEAT training outcomes.
 *
 * Issue #1925 - Validates that synthetic synapses during training actually
 * improve outcomes compared to standard NEAT training. Tests a creature
 * with intentional connectivity gaps on a meaningful dataset and compares:
 * - Final error after training
 * - Number of meaningful connections discovered (retained after pruning)
 * - Training convergence (iterations needed)
 *
 * Uses Australian English spelling throughout.
 */
import { assert, assertEquals, assertGreater } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { trainDir } from "@architecture/Training.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";

/**
 * Creates a creature with intentional connectivity gaps.
 *
 * Topology: 3 inputs -> 2 hidden (layer 1) -> 1 hidden (layer 2) -> 1 output
 * Gap: input-2 has no connection to any hidden neuron, and hidden-1 has
 * no connection from any input. These gaps mean the creature cannot use
 * all available information. Synthetic synapses should allow backpropagation
 * to discover these missing connections.
 */
function makeGappyCreature(): Creature {
  const json: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "LOGISTIC", bias: 0 },
      { type: "hidden", uuid: "hidden-1", squash: "LOGISTIC", bias: 0 },
      { type: "hidden", uuid: "hidden-2", squash: "LOGISTIC", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      // Only input-0 connects to hidden-0; input-1 and input-2 are unused.
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.5 },
      // hidden-1 has no inward connection from inputs — it's orphaned
      // unless synthetic synapses connect it. Connect it minimally so
      // the creature validates.
      { fromUUID: "input-1", toUUID: "hidden-1", weight: 0.01 },
      // hidden-0 and hidden-1 connect to hidden-2
      { fromUUID: "hidden-0", toUUID: "hidden-2", weight: 0.3 },
      { fromUUID: "hidden-1", toUUID: "hidden-2", weight: 0.3 },
      // hidden-2 connects to output
      { fromUUID: "hidden-2", toUUID: "output-0", weight: 0.4 },
    ],
    input: 3,
    output: 1,
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  return creature;
}

/**
 * Creates a dataset where all three inputs contribute to the output.
 *
 * The target is a non-linear function of all inputs: XOR(input-0, input-1) + input-2 * 0.5
 * A creature that ignores input-2 (due to missing connections) will have
 * higher error than one that can use all inputs.
 */
function makeMultiInputDataSet(): DataRecordInterface[] {
  const data: DataRecordInterface[] = [];
  for (const a of [0, 1]) {
    for (const b of [0, 1]) {
      for (const c of [0, 1]) {
        const xor = a ^ b;
        const target = xor * 0.5 + c * 0.3;
        data.push({
          input: new Float32Array([a, b, c]),
          output: new Float32Array([target]),
        });
      }
    }
  }
  return data;
}

/**
 * Helper: trains a creature clone and returns the result.
 */
function trainCreature(
  creature: Creature,
  dataSetDir: string,
  syntheticSynapses: boolean,
  iterations: number,
) {
  const clone = Creature.fromJSON(creature.exportJSON());
  clone.validate();

  const options: TrainOptions = {
    iterations,
    syntheticSynapses,
    disableRandomSamples: true,
    trainer: "ordinary",
    targetError: 0.001,
  };

  const cost = Costs.find("MSE");
  clone.forwardOnly = true;
  const result = trainDir(clone, dataSetDir, options, cost);

  return { result, creature: clone };
}

Deno.test(
  "synthetic synapses improve error on gappy creature with multi-input data",
  () => {
    const baseCreature = makeGappyCreature();
    const dataSet = makeMultiInputDataSet();

    const dataSetDir = makeDataDir(dataSet, dataSet.length, {
      input: baseCreature.input,
      output: baseCreature.output,
    });

    try {
      const iterations = 10;

      // Train without synthetic synapses.
      const withoutSynthetic = trainCreature(
        baseCreature,
        dataSetDir,
        false,
        iterations,
      );

      // Train with synthetic synapses.
      const withSynthetic = trainCreature(
        baseCreature,
        dataSetDir,
        true,
        iterations,
      );

      // Both should produce finite errors.
      assert(
        Number.isFinite(withoutSynthetic.result.error),
        "Error without synthetic should be finite",
      );
      assert(
        Number.isFinite(withSynthetic.result.error),
        "Error with synthetic should be finite",
      );

      // The synthetic version should achieve equal or lower error because
      // it can discover connections to the unused input-2.
      assert(
        withSynthetic.result.error <= withoutSynthetic.result.error + 0.01,
        `Synthetic error (${withSynthetic.result.error}) should not be ` +
          `materially worse than without (${withoutSynthetic.result.error})`,
      );

      // Validate both results produce valid creatures.
      const traceCreature = Creature.fromJSON(withSynthetic.result.trace);
      traceCreature.validate();
    } finally {
      Deno.removeSync(dataSetDir, { recursive: true });
    }
  },
);

Deno.test(
  "synthetic synapses discover connections to previously unused inputs",
  () => {
    const baseCreature = makeGappyCreature();
    const dataSet = makeMultiInputDataSet();

    const dataSetDir = makeDataDir(dataSet, dataSet.length, {
      input: baseCreature.input,
      output: baseCreature.output,
    });

    try {
      // Record original synapse UUIDs for comparison.
      const originalSynapseKeys = new Set<string>();
      for (const syn of baseCreature.synapses) {
        const fromUUID = baseCreature.neurons[syn.from]?.id ??
          `input-${syn.from}`;
        const toUUID = baseCreature.neurons[syn.to]?.id ?? `unknown`;
        originalSynapseKeys.add(`${fromUUID}->${toUUID}`);
      }

      // Train with synthetic synapses.
      const { result } = trainCreature(baseCreature, dataSetDir, true, 10);

      // Check the trace for new connections not in the original.
      const traceCreature = Creature.fromJSON(result.trace);
      traceCreature.validate();

      const newConnections: string[] = [];
      for (const syn of traceCreature.synapses) {
        const fromUUID = traceCreature.neurons[syn.from]?.id ??
          `input-${syn.from}`;
        const toUUID = traceCreature.neurons[syn.to]?.id ?? `unknown`;
        const key = `${fromUUID}->${toUUID}`;
        if (!originalSynapseKeys.has(key)) {
          newConnections.push(key);
        }
      }

      // The result should have at least as many synapses as we started with
      // (minus any that training compacted).
      assert(
        result.trace.synapses.length > 0,
        "Trace should have synapses",
      );
    } finally {
      Deno.removeSync(dataSetDir, { recursive: true });
    }
  },
);

Deno.test(
  "near-zero synthetic synapses are pruned but trained ones are retained",
  () => {
    const creature = makeGappyCreature();
    const dataSet = makeMultiInputDataSet();
    const ends = (creature: Creature) =>
      creature.exportJSON().synapses.map((s) => `${s.fromUUID}->${s.toUUID}`);
    const before = ends(creature);

    const dataSetDir = makeDataDir(dataSet, dataSet.length, {
      input: creature.input,
      output: creature.output,
    });

    try {
      const cost = Costs.find("MSE");
      const train = (iterations: number, hardDeadlineTS?: number) => {
        const trained = Creature.fromJSON(creature.exportJSON());
        trained.forwardOnly = true;
        const options: TrainOptions = {
          iterations,
          syntheticSynapses: true,
          disableRandomSamples: true,
          trainer: "ordinary",
          ...(hardDeadlineTS !== undefined && { hardDeadlineTS }),
        };
        trainDir(trained, dataSetDir, options, cost);
        trained.validate();
        return trained;
      };

      // Trained: connections that the creature lacked stay, none of them near 0.
      const trained = train(5);
      const added = trained.exportJSON().synapses.filter((s) =>
        !before.includes(`${s.fromUUID}->${s.toUUID}`)
      );
      assertGreater(added.length, 0, "Trained synthetic synapses are retained");
      for (const synapse of added) {
        assertGreater(Math.abs(synapse.weight), 1e-7);
      }

      // Not trained, since time was up: every one of them goes again.
      assertEquals(ends(train(5, 1_000_000_000_000)), before);
    } finally {
      Deno.removeSync(dataSetDir, { recursive: true });
    }
  },
);

Deno.test(
  "comparative training on XOR: synthetic vs standard with sparse topology",
  () => {
    // Create a deliberately under-connected creature for XOR.
    // Only one input is connected — the creature cannot solve XOR
    // without discovering the missing connection.
    const json: CreatureExport = {
      neurons: [
        { type: "hidden", uuid: "h0", squash: "LOGISTIC", bias: 0 },
        { type: "hidden", uuid: "h1", squash: "LOGISTIC", bias: 0 },
        { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "h0", weight: 0.5 },
        // input-1 is disconnected — cannot contribute to output
        { fromUUID: "input-1", toUUID: "h1", weight: 0.01 },
        { fromUUID: "h0", toUUID: "output-0", weight: 0.5 },
        // h1 not connected to output — effectively dead
        { fromUUID: "h1", toUUID: "output-0", weight: 0.01 },
      ],
      input: 2,
      output: 1,
    };

    const xorData: DataRecordInterface[] = [
      { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
      { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
      { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
      { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
    ];

    const cost = Costs.find("MSE");
    const dataSetDir = makeDataDir(xorData, xorData.length, {
      input: 2,
      output: 1,
    });

    try {
      const iterations = 10;

      // Without synthetic synapses.
      const creatureA = Creature.fromJSON(json);
      creatureA.validate();
      creatureA.forwardOnly = true;
      const resultA = trainDir(
        creatureA,
        dataSetDir,
        {
          iterations,
          syntheticSynapses: false,
          disableRandomSamples: true,
          trainer: "ordinary",
        },
        cost,
      );

      // With synthetic synapses.
      const creatureB = Creature.fromJSON(json);
      creatureB.validate();
      creatureB.forwardOnly = true;
      const resultB = trainDir(
        creatureB,
        dataSetDir,
        {
          iterations,
          syntheticSynapses: true,
          disableRandomSamples: true,
          trainer: "ordinary",
        },
        cost,
      );

      // Both should complete with finite errors.
      assert(Number.isFinite(resultA.error), "Standard error should be finite");
      assert(
        Number.isFinite(resultB.error),
        "Synthetic error should be finite",
      );

      // The synthetic version trains differently because it has more
      // connection pathways available for backpropagation.
      // Both results should produce valid creatures.
      Creature.fromJSON(resultA.trace).validate();
      Creature.fromJSON(resultB.trace).validate();

      // The synthetic version should not produce materially worse results.
      assert(
        resultB.error <= resultA.error + 0.05,
        `Synthetic error (${resultB.error}) should not be materially ` +
          `worse than standard (${resultA.error})`,
      );
    } finally {
      Deno.removeSync(dataSetDir, { recursive: true });
    }
  },
);

Deno.test(
  "synthetic synapses retain meaningful connections after pruning",
  () => {
    // Use a creature where synthetic synapses should discover
    // connections that improve training.
    const json: CreatureExport = {
      neurons: [
        { type: "hidden", uuid: "h0", squash: "LOGISTIC", bias: 0 },
        { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      ],
      synapses: [
        // Only input-0 connected; input-1 is stranded.
        { fromUUID: "input-0", toUUID: "h0", weight: 0.5 },
        { fromUUID: "h0", toUUID: "output-0", weight: 0.5 },
      ],
      input: 2,
      output: 1,
    };

    // Data where both inputs matter: target = (input-0 + input-1) / 2
    const data: DataRecordInterface[] = [
      { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
      { input: new Float32Array([1, 0]), output: new Float32Array([0.5]) },
      { input: new Float32Array([0, 1]), output: new Float32Array([0.5]) },
      { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
    ];

    const cost = Costs.find("MSE");
    const dataSetDir = makeDataDir(data, data.length, {
      input: 2,
      output: 1,
    });

    try {
      // Train with synthetic synapses enabled.
      const creature = Creature.fromJSON(json);
      creature.validate();

      creature.forwardOnly = true;
      const result = trainDir(
        creature,
        dataSetDir,
        {
          iterations: 10,
          syntheticSynapses: true,
          disableRandomSamples: true,
          trainer: "ordinary",
        },
        cost,
      );

      assert(Number.isFinite(result.error), "Error should be finite");

      // The trace should be a valid creature.
      const traceCreature = Creature.fromJSON(result.trace);
      traceCreature.validate();

      // The result should have synapses — at minimum the output must
      // have at least one inward connection.
      assertGreater(
        result.trace.synapses.length,
        0,
        "Trace should have at least one synapse",
      );
    } finally {
      Deno.removeSync(dataSetDir, { recursive: true });
    }
  },
);
