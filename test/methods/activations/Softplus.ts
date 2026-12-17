import { assert } from "@std/assert";
import { squash } from "@wasm/ActivationMethods.ts";
import { Creature } from "@creature";
import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import { Softplus } from "@methods/activations/types/Softplus.ts";
import { SparseConfig } from "@propagate/sparse/SparseConfig.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("Softplus", () => {
  const json: CreatureInternal = {
    neurons: [
      { bias: 0, type: "output", squash: "Softplus", index: 3 },
    ],
    synapses: [
      { weight: 1, from: 0, to: 1 },
    ],
    input: 1,
    output: 1,
  };
  const creature = Creature.fromJSON(json);
  const sparseConfig = new SparseConfig(
    creature.exportJSON(),
    createBackPropagationConfig({}),
  );
  for (let p = 0; p < 1000; p++) {
    const a = Math.random() * 4 - 2;

    const data = [a];
    const actual =
      creature.activateAndTrace(new Float32Array(data), false, sparseConfig)[0];
    const actual2 =
      creature.activateAndTrace(new Float32Array(data), false, sparseConfig)[0];

    assert(
      Math.abs(actual - actual2) < 0.00000001,
      "repeated calls should return the same result",
    );
    const expected = squash(Softplus.NAME, a);

    assert(
      Math.abs(expected - actual) < 0.00001,
      p + ") Expected: " + expected + ", actual: " + actual + ", data: " + data,
    );
  }
});
