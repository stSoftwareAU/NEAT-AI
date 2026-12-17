/**
 * Unit tests for activation function edge-case behaviour.
 *
 * Tests behaviour at:
 * - x = 0 (often a special point)
 * - Large positive and large negative values
 * - Non-finite inputs (NaN, ±Infinity)
 * - Boundary values specific to each activation
 *
 * The x = 0, large-positive and large-negative families are table-driven
 * (Issue #3677): each former one-off test is now a row in a case table, run by
 * a single shared body and still reported as its own named test.
 *
 * @module
 */

import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertThrows,
} from "@std/assert";
import { ActivationError } from "@errors/ActivationError.ts";
import { squash } from "@wasm/ActivationMethods.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { hasScalarSquash } from "@methods/activations/TypeGuards.ts";

/** Inclusive/exclusive range expectation for cases without an exact value. */
type SquashBounds = {
  /** Result must be strictly greater than this. */
  readonly gt?: number;
  /** Result must be greater than or equal to this. */
  readonly gte?: number;
  /** Result must be strictly less than this. */
  readonly lt?: number;
  /** Result must be less than or equal to this. */
  readonly lte?: number;
};

/**
 * One `squash(input)` expectation.
 *
 * Supply `expected` (with an optional `tolerance` — omit it for an exact
 * match) or `bounds` for the asymptotic cases where only a range is defined.
 */
type SquashCase = {
  readonly name: string;
  readonly input: number;
  readonly expected?: number;
  readonly tolerance?: number;
  readonly bounds?: SquashBounds;
};

function describeBounds(bounds: SquashBounds): string {
  const parts: string[] = [];
  if (bounds.gt !== undefined) parts.push(`> ${bounds.gt}`);
  if (bounds.gte !== undefined) parts.push(`>= ${bounds.gte}`);
  if (bounds.lt !== undefined) parts.push(`< ${bounds.lt}`);
  if (bounds.lte !== undefined) parts.push(`<= ${bounds.lte}`);
  return parts.join(" and ");
}

function describeCase(testCase: SquashCase): string {
  const call = `${testCase.name}: squash(${testCase.input})`;
  if (testCase.expected !== undefined) {
    const operator = testCase.tolerance === undefined ? "=" : "≈";
    return `${call} ${operator} ${testCase.expected}`;
  }
  return `${call} ${describeBounds(testCase.bounds ?? {})}`;
}

function assertSquashCase(testCase: SquashCase): void {
  const result = squash(testCase.name, testCase.input);
  const label = `${testCase.name}(${testCase.input}) = ${result}`;

  if (testCase.expected !== undefined) {
    if (testCase.tolerance === undefined) {
      assertEquals(result, testCase.expected, label);
    } else {
      assertAlmostEquals(
        result,
        testCase.expected,
        testCase.tolerance,
        label,
      );
    }
  }

  const bounds = testCase.bounds;
  if (bounds) {
    if (bounds.gt !== undefined) {
      assert(result > bounds.gt, `${label}, expected > ${bounds.gt}`);
    }
    if (bounds.gte !== undefined) {
      assert(result >= bounds.gte, `${label}, expected >= ${bounds.gte}`);
    }
    if (bounds.lt !== undefined) {
      assert(result < bounds.lt, `${label}, expected < ${bounds.lt}`);
    }
    if (bounds.lte !== undefined) {
      assert(result <= bounds.lte, `${label}, expected <= ${bounds.lte}`);
    }
  }
}

/** Register one named test per case, so failures still name the activation. */
function registerSquashCases(cases: readonly SquashCase[]): void {
  for (const testCase of cases) {
    Deno.test(describeCase(testCase), () => assertSquashCase(testCase));
  }
}

// --- Behaviour at x = 0 ---

/** Every activation with a defined value at x = 0. */
const ZERO_CASES: readonly SquashCase[] = [
  { name: "ArcTan", input: 0, expected: 0, tolerance: 1e-10 },
  // (sqrt(0 + 1) - 1) / 2 + 0 = 0
  { name: "BENT_IDENTITY", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "COMPLEMENT", input: 0, expected: 1, tolerance: 1e-10 },
  { name: "Cosine", input: 0, expected: 1, tolerance: 1e-10 },
  { name: "Cube", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "ELU", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "Exponential", input: 0, expected: 1, tolerance: 1e-10 },
  { name: "GAUSSIAN", input: 0, expected: 1, tolerance: 1e-10 },
  { name: "HARD_TANH", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "IDENTITY", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "LOGISTIC", input: 0, expected: 0.5, tolerance: 1e-10 },
  { name: "ReLU", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "ReLU6", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "SINE", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "TANH", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "STEP", input: 0, expected: 0 },
  { name: "BIPOLAR", input: 0, expected: -1 },
  { name: "ABSOLUTE", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "SQUARE", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "SQRT", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "Softplus", input: 0, expected: Math.log(2), tolerance: 1e-6 },
  { name: "SOFTSIGN", input: 0, expected: 0, tolerance: 1e-10 },
  // Swish(0) = 0 * sigmoid(0) = 0 * 0.5 = 0
  { name: "Swish", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "GELU", input: 0, expected: 0, tolerance: 1e-6 },
  // Mish(0) = 0 * tanh(ln(2)) ≈ 0
  { name: "Mish", input: 0, expected: 0, tolerance: 1e-6 },
  { name: "LeakyReLU", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "ISRU", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "SELU", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "TAN", input: 0, expected: 0, tolerance: 1e-10 },
  // 2 * sigmoid(0) - 1 = 2 * 0.5 - 1 = 0
  { name: "BIPOLAR_SIGMOID", input: 0, expected: 0, tolerance: 1e-10 },
  { name: "LogSigmoid", input: 0, expected: -Math.log(2), tolerance: 1e-6 },
];

registerSquashCases(ZERO_CASES);

Deno.test("StdInverse: squash(0) produces large magnitude (1/x near zero)", () => {
  const a = "StdInverse";
  // StdInverse is 1/x; near 0 it produces very large magnitude values
  const result = squash(a, 0);
  assert(
    Number.isFinite(result),
    `StdInverse: squash(0) should be finite, got ${result}`,
  );
  assert(
    Math.abs(result) > 1e10,
    `StdInverse: squash(0) should be very large magnitude, got ${result}`,
  );
});

// --- Non-finite input handling ---

/** Activations that should produce a finite result for non-finite inputs. */
const ACTIVATIONS_HANDLING_NON_FINITE: string[] = [
  "LOGISTIC",
  "ReLU",
  "ReLU6",
  "TANH",
  "STEP",
  "GAUSSIAN",
  "Exponential",
  "SQUARE",
];

for (const name of ACTIVATIONS_HANDLING_NON_FINITE) {
  Deno.test(`${name}: squash handles non-finite inputs gracefully`, () => {
    for (const x of [NaN, Infinity, -Infinity]) {
      const result = squash(name, x);
      assert(
        Number.isFinite(result),
        `${name}: squash(${x}) = ${result}, expected finite`,
      );
    }
  });
}

/** squash(name, x) for a non-finite x equals squash(name, 0) (Issue #4295). */
const NON_FINITE_SQUASH_VALUES: ReadonlyArray<readonly [string, number]> = [
  ["LOGISTIC", 0.5],
  ["ReLU", 0],
  ["ReLU6", 0],
  ["TANH", 0],
  ["STEP", 0],
  ["GAUSSIAN", 1],
  ["Exponential", 1],
  ["SQUARE", 0],
];

for (const [name, expected] of NON_FINITE_SQUASH_VALUES) {
  Deno.test(`${name}: a non-finite input squashes as 0`, () => {
    for (const x of [NaN, Infinity, -Infinity]) {
      assertEquals(squash(name, x), expected, `${name}: squash(${x})`);
    }
  });
}

Deno.test("every scalar squash but StdInverse squashes a non-finite input as 0", () => {
  const names = Activations.list()
    .filter(hasScalarSquash)
    .map((a) => a.getName())
    .filter((n) => n !== "StdInverse");
  assert(
    names.length > 30,
    `expected every scalar squash, got ${names.length}`,
  );
  for (const name of names) {
    const atZero = squash(name, 0);
    for (const x of [NaN, Infinity, -Infinity]) {
      assertEquals(squash(name, x), atZero, `${name}: squash(${x})`);
    }
  }
});

Deno.test("StdInverse: +/-Infinity squashes as 0, not as the 1/0 pole", () => {
  // squash(0) is the 1/0 pole (about -1e15); 1/x tends to 0 at +/-Infinity.
  for (const x of [Infinity, -Infinity]) {
    assertEquals(squash("StdInverse", x), 0, `StdInverse: squash(${x})`);
  }
});

Deno.test("StdInverse: NaN throws ActivationError (NON_FINITE_RESULT)", () => {
  const error = assertThrows(
    () => squash("StdInverse", NaN),
    ActivationError,
  );
  assertEquals(error.reason, "NON_FINITE_RESULT");
  assertEquals(
    error.message,
    "StdInverse: Activation NaN is not finite, rawInput: NaN",
  );
});

// --- Large positive inputs ---

const LARGE_POSITIVE_CASES: readonly SquashCase[] = [
  { name: "LOGISTIC", input: 100, bounds: { gt: 0.99, lte: 1 } },
  { name: "TANH", input: 100, bounds: { gt: 0.99, lte: 1 } },
  { name: "ArcTan", input: 1000, expected: Math.PI / 2, tolerance: 0.01 },
  { name: "ReLU", input: 1000, expected: 1000 },
  { name: "HARD_TANH", input: 100, expected: 1 },
  { name: "GAUSSIAN", input: 100, expected: 0, tolerance: 1e-6 },
];

registerSquashCases(LARGE_POSITIVE_CASES);

// --- Large negative inputs ---

const LARGE_NEGATIVE_CASES: readonly SquashCase[] = [
  { name: "LOGISTIC", input: -100, bounds: { gte: 0, lt: 0.01 } },
  { name: "TANH", input: -100, bounds: { gte: -1, lt: -0.99 } },
  { name: "ArcTan", input: -1000, expected: -Math.PI / 2, tolerance: 0.01 },
  { name: "ReLU", input: -100, expected: 0 },
  { name: "HARD_TANH", input: -100, expected: -1 },
];

registerSquashCases(LARGE_NEGATIVE_CASES);

// --- Specific boundary values ---

Deno.test("HARD_TANH: boundary at ±1", () => {
  const a = "HARD_TANH";
  assertEquals(squash(a, 1), 1);
  assertEquals(squash(a, -1), -1);
  // Just inside linear range
  assertAlmostEquals(squash(a, 0.99), Math.fround(0.99), 1e-10);
  assertAlmostEquals(squash(a, -0.99), Math.fround(-0.99), 1e-10);
});

Deno.test("ReLU6: boundary at 0 and 6", () => {
  const a = "ReLU6";
  assertEquals(squash(a, 0), 0);
  assertEquals(squash(a, 6), 6);
  assertEquals(squash(a, -1), 0);
  assertEquals(squash(a, 7), 6);
});

Deno.test("BIPOLAR: boundary at 0", () => {
  const a = "BIPOLAR";
  assertEquals(squash(a, 0), -1);
  assertEquals(squash(a, 0.001), 1);
  assertEquals(squash(a, -0.001), -1);
});

Deno.test("STEP: boundary at 0", () => {
  const a = "STEP";
  assertEquals(squash(a, 0), 0);
  assertEquals(squash(a, 0.001), 1);
  assertEquals(squash(a, -0.001), 0);
});

Deno.test("SOFTSIGN: asymptotic approach to ±0.99 (clamped range)", () => {
  const a = "SOFTSIGN";
  const large = squash(a, 1000);
  const smallNeg = squash(a, -1000);
  // SOFTSIGN range is clamped at ±0.99
  assertAlmostEquals(large, 0.99, 0.01);
  assertAlmostEquals(smallNeg, -0.99, 0.01);
});
