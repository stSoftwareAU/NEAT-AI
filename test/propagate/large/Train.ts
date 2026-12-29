// deno-lint-ignore-file no-await-in-loop -- test writes iteration/trace files sequentially
import { assert } from "@std/assert";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { Costs } from "@costs";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { train } from "../../TrainTestOnlyUtil.ts";
import { initWasmForTests } from "../../_initWasm.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("large network: training error does not regress significantly across iterations", async () => {
  await initWasmForTests();
  const directory = ".test/propagate/large";
  const trainingSet = JSON.parse(
    await Deno.readTextFile("test/propagate/large/td.json"),
  );

  const json: CreatureExport = JSON.parse(
    await Deno.readTextFile("test/propagate/large/creature.json"),
  );
  // The shared fixture carries 21 self-loops. Backpropagation runs only on
  // the Rust trainer, which takes forward-only creatures (NEAT-AI #4241), so
  // train this one without them.
  json.synapses = json.synapses.filter((s) => s.fromUUID !== s.toUUID);
  const creature = Creature.fromJSON(json);
  creature.forwardOnly = true;
  await Deno.remove(directory, { recursive: true }).catch(() => {
    // Directory may not exist yet; safe to ignore.
  });
  await Deno.mkdir(directory, { recursive: true });
  await Deno.writeTextFile(
    `${directory}/first.json`,
    JSON.stringify(creature.exportJSON(), null, 1),
  );

  const cost = Costs.find("MSE");
  let errorSum = 0;
  let counter = 0;
  trainingSet.forEach((dataSet: DataRecordInterface) => {
    const output = creature.activate(new Float32Array(dataSet.input));
    const sampleError = cost.calculate(
      new Float32Array(dataSet.output),
      new Float32Array(output),
    );
    errorSum += sampleError;
    counter++;
  });

  const error = errorSum / counter;
  console.log("Error", error);

  let lastError = error;
  for (let i = 0; i < 6; i++) {
    await Deno.writeTextFile(
      `${directory}/${i}.json`,
      JSON.stringify(creature.exportJSON(), null, 1),
    );
    let results;
    for (let attempts = 0; attempts < 12; attempts++) {
      creature.forwardOnly = true;
      const attemptResults = train(creature, trainingSet, {
        targetError: 0.1,
        iterations: 1,
        learningRate: 1,
        disableRandomSamples: true,
        trainer: "ordinary",
        maximumBiasAdjustmentScale: 1,
        maximumWeightAdjustmentScale: 1,
        sparseRatio: 1,
      });
      results = attemptResults;
      if (attemptResults.error <= lastError) break;
    }
    assert(results);

    console.log(i, results.error);
    creature.validate();
    Creature.fromJSON(results.trace).validate();

    await Deno.writeTextFile(
      `${directory}/${i}-trace.json`,
      JSON.stringify(results.trace, null, 1),
    );

    if (results.compact) Creature.fromJSON(results.compact).validate();
    assert(
      results.error - lastError <= 0.35,
      `Error rate was ${results.error}, regression ${
        lastError - results.error
      }`,
    );
    lastError = results.error;
    if (lastError < 0.2) {
      console.log("Stopping early, error below 0.2");
      break;
    }
  }
});
