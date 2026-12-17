/**
 * Benchmark for Math.pow() vs inline multiplication optimisations
 * in activation functions (GAUSSIAN, ISRU, GELU).
 *
 * Measures squash, unSquash, and derivative performance for each
 * affected activation function.
 */
import { derivative, squash, unSquash } from "@wasm/ActivationMethods.ts";

// Pre-generate test data to avoid measuring random number generation
const testValues: number[] = [];
for (let i = 0; i < 1000; i++) {
  testValues.push((Math.random() * 20) - 10);
}

Deno.bench("GAUSSIAN squash (1000 values)", () => {
  for (const x of testValues) {
    squash("GAUSSIAN", x);
  }
});

Deno.bench("GAUSSIAN derivative (1000 values)", () => {
  for (const x of testValues) {
    derivative("GAUSSIAN", x);
  }
});

Deno.bench("ISRU squash (1000 values)", () => {
  for (const x of testValues) {
    squash("ISRU", x);
  }
});

Deno.bench("ISRU unSquash (1000 values)", () => {
  for (const x of testValues) {
    const activation = squash("ISRU", x);
    unSquash("ISRU", activation, x);
  }
});

Deno.bench("ISRU derivative (1000 values)", () => {
  for (const x of testValues) {
    derivative("ISRU", x);
  }
});

Deno.bench("GELU squash (1000 values)", () => {
  for (const x of testValues) {
    squash("GELU", x);
  }
});

Deno.bench("GELU derivative (1000 values)", () => {
  for (const x of testValues) {
    derivative("GELU", x);
  }
});
