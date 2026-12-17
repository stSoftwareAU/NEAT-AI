import { assert } from "@std/assert";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { Creature } from "@creature";
import { train } from "../TrainTestOnlyUtil.ts";
import { initWasmForTests } from "../_initWasm.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("Learn: training completes and returns finite error", async () => {
  await initWasmForTests();
  const nn = Creature.fromJSON(
    {
      neurons: [
        {
          bias: -0.05601433047338172,
          index: 2,
          type: "hidden",
          squash: "LOGISTIC",
        },
        {
          bias: -0.03918215964297005,
          index: 3,
          type: "hidden",
          squash: "BIPOLAR",
        },
        {
          bias: 0.5402230858136775,
          index: 4,
          type: "output",
          squash: "IDENTITY",
        },
        {
          bias: -1.2019708378892324,
          index: 5,
          type: "output",
          squash: "IDENTITY",
        },
      ],
      synapses: [
        { weight: 2.0458515029017104, from: 0, to: 2 },
        { weight: -0.07677399122336755, from: 1, to: 3 },
        { weight: -0.5014045264238365, from: 1, to: 4 },
        { weight: 0.17748749525130925, from: 1, to: 5 },
        { weight: 0.0359712181205063, from: 2, to: 3 },
        { weight: -1.0963423331951507, from: 2, to: 4 },
        { weight: 2.2532403719566836, from: 2, to: 5 },
        { weight: -0.4016561292244124, from: 3, to: 5 },
      ],
      input: 2,
      output: 2,
    },
  );

  nn.fix();
  nn.validate();

  // Issue #4240: trainDir refuses `log` (the Rust trainer never read it), and
  // `elitism` is an evolve option training never used.
  const options: TrainOptions = {
    iterations: 10000,
  };

  const dataSet: DataRecordInterface[] = [];
  for (let i = 0; i < 10; i++) {
    const input = [Math.random() * 2 - 1, Math.random() * 2 - 1];
    const dr = {
      input: new Float32Array(input),
      output: new Float32Array([
        (input[0] + input[1]) / -2,
        input[0] + input[1],
      ]),
    };

    dataSet.push(dr);
  }

  nn.forwardOnly = true;
  const result = train(nn, dataSet, options);

  nn.validate();

  assert(result !== undefined, "Training should return a result");
  assert(
    Number.isFinite(result.error),
    `Training error should be finite, got: ${result.error}`,
  );
  assert(
    result.error >= 0,
    `Training error should be non-negative, got: ${result.error}`,
  );
});
