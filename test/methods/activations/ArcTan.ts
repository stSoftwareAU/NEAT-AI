import { assert, assertAlmostEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import { ArcTan } from "@methods/activations/types/ArcTan.ts";
import { derivative, squash, unSquash } from "@wasm/ActivationMethods.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { SparseConfig } from "@propagate/sparse/SparseConfig.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("ArcTan - creature activation matches JS squash", () => {
  const json: CreatureInternal = {
    neurons: [
      { bias: 0, type: "output", squash: "ArcTan", index: 3 },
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
    const data = new Float32Array([a]);
    const actual = creature.activateAndTrace(data, false, sparseConfig)[0];
    const expected = squash(ArcTan.NAME, a);
    assert(
      Math.abs(expected - actual) < 0.001,
      `${p}) Expected: ${expected}, actual: ${actual}, input: ${a}`,
    );
  }
});

Deno.test("ArcTan - known values", () => {
  assertAlmostEquals(squash(ArcTan.NAME, 0), 0, 1e-6);
  assertAlmostEquals(squash(ArcTan.NAME, 1), Math.PI / 4, 1e-6);
  assertAlmostEquals(squash(ArcTan.NAME, -1), -Math.PI / 4, 1e-6);
});

Deno.test("ArcTan - output range (-pi/2, pi/2)", () => {
  const halfPi = Math.PI / 2;
  const inputs = [-1000, -10, -1, 0, 1, 10, 1000];
  for (const x of inputs) {
    const y = squash(ArcTan.NAME, x);
    assert(
      y >= -halfPi && y <= halfPi,
      `ArcTan(${x}) = ${y} should be in [-pi/2, pi/2]`,
    );
  }
});

Deno.test("ArcTan - derivative", () => {
  // arctan'(x) = 1 / (1 + x^2)
  assertAlmostEquals(derivative(ArcTan.NAME, 0), 1, 1e-6);
  assertAlmostEquals(derivative(ArcTan.NAME, 1), 0.5, 1e-6);
});

Deno.test("ArcTan - unSquash round-trip", () => {
  const inputs = [-3, -1, 0, 1, 3];
  for (const x of inputs) {
    const squashed = squash(ArcTan.NAME, x);
    const recovered = unSquash(ArcTan.NAME, squashed);
    assertAlmostEquals(recovered, x, 1e-6, `unSquash(squash(${x})) should ≈ x`);
  }
});
