import { assert, assertAlmostEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { derivative, squash, unSquash } from "@wasm/ActivationMethods.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { SparseConfig } from "@propagate/sparse/SparseConfig.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("IDENTITY - creature activation matches JS squash", () => {
  const json: CreatureInternal = {
    neurons: [
      { bias: 0, type: "output", squash: "IDENTITY", index: 3 },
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
    const actual2 = creature.activateAndTrace(data, false, sparseConfig)[0];

    assert(
      Math.abs(actual - actual2) < 0.00000001,
      "repeated calls should return the same result",
    );
    const expected = squash(IDENTITY.NAME, a);
    assert(
      Math.abs(expected - actual) < 0.001,
      `${p}) Expected: ${expected}, actual: ${actual}, input: ${a}`,
    );
  }
});

Deno.test("IDENTITY - known values (pass-through)", () => {
  // WASM computes in f32, so -99.9 comes back as its nearest f32.
  assertAlmostEquals(squash(IDENTITY.NAME, 0), 0, 1e-10);
  assertAlmostEquals(squash(IDENTITY.NAME, 1), 1, 1e-10);
  assertAlmostEquals(squash(IDENTITY.NAME, -1), -1, 1e-10);
  assertAlmostEquals(squash(IDENTITY.NAME, 42.5), 42.5, 1e-10);
  assertAlmostEquals(squash(IDENTITY.NAME, -99.9), Math.fround(-99.9), 1e-10);
});

Deno.test("IDENTITY - edge cases", () => {
  assertAlmostEquals(squash(IDENTITY.NAME, 0), 0, 1e-10);
});

Deno.test("IDENTITY - derivative is always 1", () => {
  assertAlmostEquals(derivative(IDENTITY.NAME, 0), 1, 1e-10);
  assertAlmostEquals(derivative(IDENTITY.NAME, 100), 1, 1e-10);
  assertAlmostEquals(derivative(IDENTITY.NAME, -100), 1, 1e-10);
});

Deno.test("IDENTITY - unSquash round-trip", () => {
  const inputs = [-10, -1, 0, 1, 10];
  for (const x of inputs) {
    const squashed = squash(IDENTITY.NAME, x);
    const recovered = unSquash(IDENTITY.NAME, squashed);
    assertAlmostEquals(
      recovered,
      x,
      1e-10,
      `unSquash(squash(${x})) should = x`,
    );
  }
});
