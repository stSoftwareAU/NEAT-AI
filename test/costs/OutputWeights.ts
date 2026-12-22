/**
 * `outputWeights` validation: one shared validator, applied once at
 * configuration time, plus the per-creature output-count check.
 *
 * A weighted MSE is only computed by the Rust engines, so every refusal here is
 * a request that would otherwise have been scored or trained unweighted.
 */
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { evolveDir } from "@creature/CreatureTraining.ts";
import {
  assertOutputWeightsMatchOutputs,
  formatOutputWeights,
  refuseOutputWeights,
  validateOutputWeights,
} from "@costs/OutputWeights.ts";

Deno.test("outputWeights: good weights under MSE and RMSE are accepted as a frozen copy", () => {
  for (const cost of ["MSE", "RMSE"]) {
    const input = [3, 1, 0.5];
    const weights = validateOutputWeights(input, cost);
    assertEquals(weights, [3, 1, 0.5]);
    assertEquals(Object.isFrozen(weights), true);
    // A copy: changing the caller's array cannot change the run's weights.
    input[0] = 99;
    assertEquals(weights, [3, 1, 0.5]);
  }
});

Deno.test("outputWeights: unset stays unset", () => {
  assertEquals(validateOutputWeights(undefined, "MAE"), undefined);
  assertEquals(createNeatConfig({}).outputWeights, undefined);
});

Deno.test("outputWeights: an empty list is refused", () => {
  const error = assertThrows(
    () => validateOutputWeights([], "MSE"),
    ConfigurationError,
  );
  assertEquals(error.reason, "OUT_OF_RANGE");
  assertStringIncludes(error.message, "must not be empty");
});

Deno.test("outputWeights: zero and negative weights are refused, naming the index", () => {
  for (const [weights, index] of [[[1, 0, 1], 1], [[1, 2, -0.5], 2]] as const) {
    const error = assertThrows(
      () => validateOutputWeights(weights, "MSE"),
      ConfigurationError,
    );
    assertEquals(error.reason, "OUT_OF_RANGE");
    assertStringIncludes(error.message, `outputWeights[${index}]`);
    assertStringIncludes(error.message, "greater than zero");
  }
});

Deno.test("outputWeights: NaN and infinite weights are refused", () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    const error = assertThrows(
      () => validateOutputWeights([1, bad], "MSE"),
      ConfigurationError,
    );
    assertEquals(error.reason, "OUT_OF_RANGE");
    assertStringIncludes(error.message, "outputWeights[1]");
  }
});

Deno.test("outputWeights: a non-number entry is refused", () => {
  const error = assertThrows(
    () =>
      validateOutputWeights([1, "2"] as unknown as readonly number[], "MSE"),
    ConfigurationError,
  );
  assertEquals(error.reason, "NOT_FINITE");
});

Deno.test("outputWeights: a cost other than MSE or RMSE is refused", () => {
  for (const cost of ["MAE", "MAPE", "CROSS_ENTROPY", "CostFX"]) {
    const error = assertThrows(
      () => validateOutputWeights([1, 2], cost),
      ConfigurationError,
    );
    assertEquals(error.reason, "CROSS_FIELD_VALIDATION");
    assertStringIncludes(error.message, `cost ${cost}`);
    assertStringIncludes(error.message, "MSE or RMSE");
  }
});

Deno.test("createNeatConfig: validates outputWeights once, at configuration time", () => {
  const config = createNeatConfig({ outputWeights: [3, 1, 0.5] });
  assertEquals(config.outputWeights, [3, 1, 0.5]);

  const rmse = createNeatConfig({ costName: "RMSE", outputWeights: [2, 1] });
  assertEquals(rmse.outputWeights, [2, 1]);

  assertThrows(
    () => createNeatConfig({ costName: "MAE", outputWeights: [1, 2] }),
    ConfigurationError,
    "MSE or RMSE",
  );
  assertThrows(
    () => createNeatConfig({ outputWeights: [1, 0] }),
    ConfigurationError,
    "greater than zero",
  );
});

Deno.test("createNeatConfig: outputWeights cannot be combined with outputRanges", () => {
  assertThrows(
    () =>
      createNeatConfig({
        outputWeights: [1],
        outputRanges: [{ min: 0, max: 1 }],
      }),
    ConfigurationError,
    "outputRanges",
  );
});

Deno.test("evolveDir refuses output weights that do not match the creature's outputs before starting workers", async () => {
  const dataSetDir = await Deno.makeTempDir({ prefix: "neat-output-weights-" });
  try {
    await assertRejects(
      () =>
        evolveDir(new Creature(2, 1), dataSetDir, {
          outputWeights: [3, 1, 0.5],
          threads: 1,
        }),
      ConfigurationError,
      "1 output(s)",
    );
  } finally {
    await Deno.remove(dataSetDir, { recursive: true });
  }
});

Deno.test("outputWeights: a count that differs from the creature's outputs is refused", () => {
  assertOutputWeightsMatchOutputs(undefined, 5);
  assertOutputWeightsMatchOutputs([1, 2, 3], 3);
  const error = assertThrows(
    () => assertOutputWeightsMatchOutputs([1, 2], 5),
    ConfigurationError,
  );
  assertEquals(error.reason, "CROSS_FIELD_VALIDATION");
  assertStringIncludes(error.message, "2 weight(s)");
  assertStringIncludes(error.message, "5 output(s)");
});

Deno.test("outputWeights: an entry point without a dataset refuses weights", () => {
  refuseOutputWeights(undefined, "evolveEnv");
  assertThrows(
    () => refuseOutputWeights([1], "evolveEnv"),
    ConfigurationError,
    "evolveEnv cannot apply it",
  );
});

Deno.test("outputWeights: the scorer flag value is comma-separated", () => {
  assertEquals(formatOutputWeights([3, 1, 0.5]), "3,1,0.5");
  assertEquals(formatOutputWeights([0.25]), "0.25");
});

Deno.test("outputWeights: invalid array shapes are refused without coercion", () => {
  for (const weights of [null, "1", 1, {}, new Float32Array([1])]) {
    const error = assertThrows(
      () => validateOutputWeights(weights as readonly number[], "MSE"),
      ConfigurationError,
    );
    assertEquals(error.reason, "INVALID_TYPE");
  }
  for (const value of ["2", null, true, undefined, 1n]) {
    const error = assertThrows(
      () =>
        validateOutputWeights([value] as unknown as readonly number[], "MSE"),
      ConfigurationError,
    );
    assertEquals(error.reason, "NOT_FINITE");
    assertStringIncludes(error.message, "outputWeights[0]");
  }
  const sparse = assertThrows(
    () => validateOutputWeights(new Array<number>(1), "MSE"),
    ConfigurationError,
  );
  assertEquals(sparse.reason, "NOT_FINITE");
});

Deno.test("outputWeights: validation uses the native Float32 precision boundary", () => {
  const accepted = [2 ** -149, 3.4028234663852886e38, 1 + 2 ** -25];
  assertEquals(validateOutputWeights(accepted, "MSE"), accepted);
  assertEquals(
    createNeatConfig({ outputWeights: accepted }).outputWeights,
    accepted,
  );
  assertOutputWeightsMatchOutputs(accepted, 3);
  for (const bad of [2 ** -150, 2 ** 128]) {
    for (
      const validate of [
        () => validateOutputWeights([bad], "MSE"),
        () => createNeatConfig({ outputWeights: [bad] }),
        () => assertOutputWeightsMatchOutputs([bad], 1),
      ]
    ) {
      const error = assertThrows(validate, ConfigurationError);
      assertEquals(error.reason, "OUT_OF_RANGE");
      assertStringIncludes(error.message, "outputWeights[0]");
    }
  }
});
