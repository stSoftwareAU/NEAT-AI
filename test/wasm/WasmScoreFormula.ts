/**
 * WASM score formula wrappers (Issue #4303).
 *
 * NEAT-AI-core owns the score formula (`value_penalty`, `magnitude_penalty`,
 * `mean_magnitude_penalty`, `sum_magnitude_penalties`, `calculate_score` and
 * `magnitude_cost`). These tests pin the `WasmStandaloneFunctions` wrappers
 * against the language-neutral magnitude corpus, against score literals worked
 * out by hand from literal numbers, and against core's refusals, which must
 * surface as thrown errors rather than as a returned value.
 */
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertThrows,
} from "@std/assert";
import { initWasmActivation } from "@wasm/WasmModuleLoader.ts";
import {
  wasmCalculateScore,
  wasmMagnitudeCost,
  wasmMagnitudePenalty,
  wasmMeanMagnitudePenalty,
  wasmSumMagnitudePenalties,
  wasmValuePenalty,
} from "@wasm/WasmStandaloneFunctions.ts";

interface CorpusCase {
  magnitude: number;
  penalty: number;
}

interface Corpus {
  tolerance: number;
  maxSafeMagnitude: number;
  cases: CorpusCase[];
}

const corpus: Corpus = JSON.parse(
  await Deno.readTextFile(
    new URL(
      "../fixtures/scoring/magnitude-penalty-corpus.json",
      import.meta.url,
    ),
  ),
);

assert(
  await initWasmActivation(),
  "the WASM bundle must load for the score formula tests",
);

Deno.test("score formula: wasmMagnitudePenalty matches every corpus case", () => {
  assert(corpus.cases.length > 0, "the corpus must not be empty");
  for (const entry of corpus.cases) {
    assertAlmostEquals(
      wasmMagnitudePenalty(entry.magnitude),
      entry.penalty,
      corpus.tolerance,
      `magnitude ${entry.magnitude}`,
    );
  }
});

Deno.test("score formula: wasmMagnitudePenalty ignores the sign", () => {
  for (const entry of corpus.cases) {
    assertAlmostEquals(
      wasmMagnitudePenalty(-entry.magnitude),
      entry.penalty,
      corpus.tolerance,
      `magnitude -${entry.magnitude}`,
    );
  }
});

Deno.test("score formula: wasmValuePenalty matches the corpus up to maxSafeMagnitude", () => {
  // value_penalty is the unclamped curve; the clamp to maxSafeMagnitude is
  // magnitude_penalty's contract, so only cases inside it are compared here.
  const inRange = corpus.cases.filter((entry) =>
    entry.magnitude <= corpus.maxSafeMagnitude
  );
  assert(inRange.length > 0, "the corpus must have in-range cases");
  for (const entry of inRange) {
    assertAlmostEquals(
      wasmValuePenalty(entry.magnitude),
      entry.penalty,
      corpus.tolerance,
      `value ${entry.magnitude}`,
    );
  }
});

Deno.test("score formula: wasmMeanMagnitudePenalty averages the finite values", () => {
  // Corpus: penalty(10) = 0.08325, penalty(1000) = 0.24975, penalty(0.5) = 0.
  // NaN and Infinity are skipped, so the mean is over three values.
  const mean = wasmMeanMagnitudePenalty(
    new Float64Array([10, -1000, 0.5, Number.NaN, Number.POSITIVE_INFINITY]),
  );
  assertAlmostEquals(mean, (0.08325 + 0.24975 + 0) / 3, 1e-12);
  assertEquals(wasmMeanMagnitudePenalty(new Float64Array([])), 0);
  assertEquals(wasmMeanMagnitudePenalty(new Float64Array([Number.NaN])), 0);
});

Deno.test("score formula: wasmSumMagnitudePenalties sums weights then biases", () => {
  // Corpus: penalty(10) = 0.08325, penalty(100) = 0.1665, penalty(1000) = 0.24975.
  const sum = wasmSumMagnitudePenalties(
    new Float64Array([10, -100]),
    new Float64Array([1000]),
  );
  assertAlmostEquals(sum, 0.08325 + 0.1665 + 0.24975, 1e-12);
});

Deno.test("score formula: wasmMagnitudeCost is core's multiplier", () => {
  assertEquals(wasmMagnitudeCost(), 100);
});

/**
 * One fixed input set, worked out by hand from literal numbers:
 *
 *   hidden neurons   3 * 1e-4         = 0.0003
 *   synapses        20 * 1e-4 / 10    = 0.0002
 *   squash           5 * 1e-4 / 100   = 0.000005
 *   magnitude     0.25 * 1e-4 * 100   = 0.0025
 *   complexityPenalty                 = 0.003005
 *
 *   score = 1 - error - complexityPenalty - versionPenalty
 *         = 1 - 0.1   - 0.003005          - versionPenalty
 */
const FIXED_INPUT = {
  error: 0.1,
  hiddenNeuronCount: 3,
  synapseCount: 20,
  squashComplexityPenalty: 5,
  meanValuePenalty: 0.25,
  growthCost: 1e-4,
};

Deno.test("score formula: wasmCalculateScore with a 4.x semantic version has no version penalty", () => {
  const score = wasmCalculateScore({
    ...FIXED_INPUT,
    semanticVersion: "4.2.1",
  });
  assertAlmostEquals(score, 0.896995, 1e-12);
});

Deno.test("score formula: wasmCalculateScore without a semantic version pays the 1e-6 version penalty", () => {
  const score = wasmCalculateScore({ ...FIXED_INPUT });
  assertAlmostEquals(score, 0.896994, 1e-12);
  const explicitNull = wasmCalculateScore({
    ...FIXED_INPUT,
    semanticVersion: null,
  });
  assertAlmostEquals(explicitNull, 0.896994, 1e-12);
});

Deno.test("score formula: wasmCalculateScore with another major version pays the version penalty", () => {
  const score = wasmCalculateScore({
    ...FIXED_INPUT,
    semanticVersion: "3.9.0",
  });
  assertAlmostEquals(score, 0.896994, 1e-12);
});

Deno.test("score formula: wasmMagnitudePenalty(NaN) throws core's refusal", () => {
  assertThrows(() => wasmMagnitudePenalty(Number.NaN), Error);
});

Deno.test("score formula: wasmValuePenalty refuses a negative or non-finite value", () => {
  assertThrows(() => wasmValuePenalty(-1), Error);
  assertThrows(() => wasmValuePenalty(Number.POSITIVE_INFINITY), Error);
  assertThrows(() => wasmValuePenalty(Number.NaN), Error);
});

Deno.test("score formula: wasmSumMagnitudePenalties refuses NaN", () => {
  assertThrows(
    () =>
      wasmSumMagnitudePenalties(
        new Float64Array([1, Number.NaN]),
        new Float64Array([]),
      ),
    Error,
  );
});

Deno.test("score formula: wasmCalculateScore with a negative error throws core's refusal", () => {
  assertThrows(
    () =>
      wasmCalculateScore({
        ...FIXED_INPUT,
        error: -0.1,
        semanticVersion: "4.2.1",
      }),
    Error,
  );
});

Deno.test("score formula: wasmCalculateScore refuses a non-whole count", () => {
  assertThrows(
    () =>
      wasmCalculateScore({
        ...FIXED_INPUT,
        hiddenNeuronCount: 1.5,
        semanticVersion: "4.2.1",
      }),
    Error,
  );
});
