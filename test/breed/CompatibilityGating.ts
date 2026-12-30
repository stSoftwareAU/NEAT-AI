/**
 * The settings of the soft compatibility gate (Issue #2455). The gate is tested in
 * NEAT-AI-core (`neat-core/tests/parent_choice.rs`), and that the settings reach it
 * in `test/breed/ParentPairs.ts`.
 */
import { assertEquals } from "@std/assert";
import { createNeatConfig, usualConfig } from "@config/NeatConfig.ts";

Deno.test(
  "compatibilityGating - default config has gate enabled with power 1.5 and maxDraws 3",
  () => {
    const config = createNeatConfig({ seed: 1 });
    assertEquals(config.compatibilityGating.enabled, true);
    assertEquals(config.compatibilityGating.power, 1.5);
    assertEquals(config.compatibilityGating.maxDraws, 3);
  },
);

Deno.test(
  "compatibilityGating - exported defaults match NeatConfig defaults",
  () => {
    const config = createNeatConfig({ seed: 1 });
    assertEquals(
      config.compatibilityGating,
      usualConfig().compatibilityGating,
    );
  },
);
