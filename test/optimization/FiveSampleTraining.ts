/**
 * Training five samples reduces the error and moves every prediction toward its
 * target. Kept from `MiniBatch.ts` when `batchSize` was removed (Issue #4240):
 * the Rust trainer has no mini-batch size.
 */
import { assert } from "@std/assert";
import { Creature } from "@creature";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { train } from "../TrainTestOnlyUtil.ts";

Deno.test("optimization/FiveSampleTraining - training moves every sample toward its target", () => {
  const creature = Creature.fromJSON({
    neurons: [
      { type: "input", index: 0 },
      { type: "output", squash: "IDENTITY", index: 1, bias: 0 },
    ],
    synapses: [
      { from: 0, to: 1, weight: 0.5, type: "positive" },
    ],
    input: 1,
    output: 1,
  });

  const trainingData = [
    { input: new Float32Array([1]), output: new Float32Array([1]) },
    { input: new Float32Array([2]), output: new Float32Array([2]) },
    { input: new Float32Array([3]), output: new Float32Array([3]) },
    { input: new Float32Array([4]), output: new Float32Array([4]) },
    { input: new Float32Array([5]), output: new Float32Array([5]) },
  ];

  // Compute initial error: weight=0.5, output = input*0.5
  let initialError = 0;
  for (const sample of trainingData) {
    const output = creature.activate(sample.input, false);
    initialError += (sample.output[0] - output[0]) ** 2;
  }
  initialError /= trainingData.length;

  const options: TrainOptions = {
    iterations: 10,
    learningRate: 0.1,
    targetError: 0.001,
  };

  creature.forwardOnly = true;
  const result = train(creature, trainingData, options);

  assert(Number.isFinite(result.error), "Error should be finite");
  assert(
    result.error < initialError,
    `Training should reduce error: got ${result.error}, initial was ${initialError}`,
  );

  // Verify the trained creature produces reasonable outputs for all samples
  // (weight should have moved towards 1.0 from 0.5)
  for (const sample of trainingData) {
    const output = creature.activate(sample.input, false);
    const sampleError = Math.abs(sample.output[0] - output[0]);
    assert(
      sampleError < Math.abs(sample.output[0] * 0.5),
      `Sample input=${
        sample.input[0]
      }: prediction error ${sampleError} should be less than initial`,
    );
  }
});
