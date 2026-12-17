import { squash, unSquash } from "@wasm/ActivationMethods.ts";

// Benchmark for GELU unSquash with random values (through the WASM bridge)
Deno.bench("GELU unSquash with random values", () => {
  const values: number[] = [];
  for (let i = 0; i < 1000; i++) {
    values.push((Math.random() * 20) - 10);
  }

  for (let i = 0; i < 10; i++) {
    // Test with random values
    for (const value of values) {
      const activation = squash("GELU", value);
      unSquash("GELU", activation, value);
    }
  }
});
