import { assert, assertEquals } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/**
 * Integration tests for Issue #1400: Reproducible random number generation.
 *
 * These tests verify that supplying a `seed` (or custom `rng`) in NeatOptions
 * makes the NEAT algorithm's stochastic operations deterministic and
 * reproducible.
 */

Deno.test("NeatConfig: seed option creates a seeded RNG", () => {
  const config = createNeatConfig({ seed: 42 });
  assertEquals(config.rng.seeded, true);
});

Deno.test("NeatConfig: seed option from string (CLI)", () => {
  const config = createNeatConfig({ seed: "42" });
  assertEquals(config.rng.seeded, true);
});

Deno.test("NeatConfig: no seed creates an unseeded RNG", () => {
  const config = createNeatConfig({});
  assertEquals(config.rng.seeded, false);
});

Deno.test("NeatConfig: custom rng takes precedence over seed", () => {
  const custom = createSeededRng(99);
  const config = createNeatConfig({ seed: 42, rng: custom });
  assertEquals(config.rng, custom);
});

Deno.test("NeatConfig: seed sets the global RNG", () => {
  createNeatConfig({ seed: 42 });
  const globalRng = getRandomNumberGenerator();
  assertEquals(globalRng.seeded, true);
});

Deno.test("NeatConfig: same seed produces identical config defaults", () => {
  // globalBreedingRate uses the RNG when not explicitly set
  const config1 = createNeatConfig({ seed: 12345 });
  const config2 = createNeatConfig({ seed: 12345 });

  assertEquals(config1.globalBreedingRate, config2.globalBreedingRate);
  assertEquals(config1.selection, config2.selection);
});

Deno.test("NeatConfig: different seeds produce different config defaults", () => {
  // Run multiple pairs to increase confidence (randomised defaults differ)
  let breedingRateDiffers = false;

  for (let seedA = 1; seedA <= 20; seedA++) {
    const configA = createNeatConfig({ seed: seedA });
    const configB = createNeatConfig({ seed: seedA + 1000 });

    if (configA.globalBreedingRate !== configB.globalBreedingRate) {
      breedingRateDiffers = true;
    }
    if (breedingRateDiffers) break;
  }

  assert(
    breedingRateDiffers,
    "Expected globalBreedingRate to differ for some seeds",
  );
});
