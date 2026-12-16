/**
 * Tests that unbounded activation functions clamp their output to prevent
 * numerical overflow. Fixes #2151.
 *
 * Each test exercises real squash() calls with extreme inputs and asserts
 * the result is finite and within the declared range.
 */

import { assert } from "@std/assert";
import { Activations } from "@methods/activations/Activations.ts";
import { squash } from "@wasm/ActivationMethods.ts";

// --- TAN clamping ---

Deno.test("TAN: output clamped for input near π/2 asymptote", () => {
  const x = Math.PI / 2 - 1e-15;
  const result = squash("TAN", x);
  assert(
    Number.isFinite(result),
    `TAN squash(${x}) = ${result}, expected finite`,
  );
  assert(
    Math.abs(result) <= 1000,
    `TAN squash(${x}) = ${result}, expected |result| <= 1000`,
  );
});

Deno.test("TAN: output clamped for input near -π/2 asymptote", () => {
  const x = -Math.PI / 2 + 1e-15;
  const result = squash("TAN", x);
  assert(
    Number.isFinite(result),
    `TAN squash(${x}) = ${result}, expected finite`,
  );
  assert(
    Math.abs(result) <= 1000,
    `TAN squash(${x}) = ${result}, expected |result| <= 1000`,
  );
});

Deno.test("TAN: output clamped for large positive input", () => {
  const result = squash("TAN", 1e10);
  assert(
    Number.isFinite(result),
    `TAN squash(1e10) = ${result}, expected finite`,
  );
  assert(
    Math.abs(result) <= 1000,
    `TAN squash(1e10) = ${result}, expected |result| <= 1000`,
  );
});

Deno.test("TAN: range reflects clamped bounds", () => {
  const tan = Activations.find("TAN");
  assert(
    tan.range.low >= -1000,
    `TAN range.low = ${tan.range.low}, expected >= -1000`,
  );
  assert(
    tan.range.high <= 1000,
    `TAN range.high = ${tan.range.high}, expected <= 1000`,
  );
});

// --- SQUARE clamping ---

Deno.test("SQUARE: output clamped for very large input", () => {
  const result = squash("SQUARE", 1e30);
  assert(
    Number.isFinite(result),
    `SQUARE squash(1e30) = ${result}, expected finite`,
  );
  assert(
    result <= 1e6,
    `SQUARE squash(1e30) = ${result}, expected <= 1e6`,
  );
});

Deno.test("SQUARE: output clamped for large negative input", () => {
  const result = squash("SQUARE", -1e30);
  assert(
    Number.isFinite(result),
    `SQUARE squash(-1e30) = ${result}, expected finite`,
  );
  assert(
    result <= 1e6,
    `SQUARE squash(-1e30) = ${result}, expected <= 1e6`,
  );
});

Deno.test("SQUARE: range reflects clamped bounds", () => {
  const square = Activations.find("SQUARE");
  assert(
    square.range.high <= 1e6,
    `SQUARE range.high = ${square.range.high}, expected <= 1e6`,
  );
});

// --- CUBE clamping ---

Deno.test("CUBE: output clamped for very large positive input", () => {
  const result = squash("Cube", 1e30);
  assert(
    Number.isFinite(result),
    `CUBE squash(1e30) = ${result}, expected finite`,
  );
  assert(
    result <= 1e6,
    `CUBE squash(1e30) = ${result}, expected <= 1e6`,
  );
});

Deno.test("CUBE: output clamped for very large negative input", () => {
  const result = squash("Cube", -1e30);
  assert(
    Number.isFinite(result),
    `CUBE squash(-1e30) = ${result}, expected finite`,
  );
  assert(
    result >= -1e6,
    `CUBE squash(-1e30) = ${result}, expected >= -1e6`,
  );
});

Deno.test("CUBE: range reflects clamped bounds", () => {
  const cube = Activations.find("Cube");
  assert(
    cube.range.high <= 1e6,
    `CUBE range.high = ${cube.range.high}, expected <= 1e6`,
  );
  assert(
    cube.range.low >= -1e6,
    `CUBE range.low = ${cube.range.low}, expected >= -1e6`,
  );
});

// --- Cross-cutting: no output can reach extreme magnitudes ---

Deno.test("No activation produces magnitudes like 1e63", () => {
  const activations = [
    { name: "TAN" },
    { name: "SQUARE" },
    { name: "CUBE" },
  ];

  const extremeInputs = [1e30, -1e30, 1e15, -1e15, 1e6, -1e6];

  for (const { name } of activations) {
    for (const x of extremeInputs) {
      const result = squash(name === "CUBE" ? "Cube" : name, x);
      assert(
        Number.isFinite(result),
        `${name} squash(${x}) = ${result}, expected finite`,
      );
      assert(
        Math.abs(result) < 1e7,
        `${name} squash(${x}) = ${result}, magnitude too large (>= 1e7)`,
      );
    }
  }
});
