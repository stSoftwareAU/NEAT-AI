import { assertEquals } from "@std/assert";
import { createNeatConfig, usualConfig } from "@config/NeatConfig.ts";

Deno.test("BiasRegularisationConfig - defaults are applied", () => {
  const config = createNeatConfig({});
  assertEquals(
    config.biasRegularisation.enabled,
    usualConfig().biasRegularisation.enabled,
  );
  assertEquals(
    config.biasRegularisation.maxAbsoluteBias,
    usualConfig().biasRegularisation.maxAbsoluteBias,
  );
  assertEquals(
    config.biasRegularisation.maxBiasChange,
    usualConfig().biasRegularisation.maxBiasChange,
  );
  assertEquals(
    config.biasRegularisation.l2Strength,
    usualConfig().biasRegularisation.l2Strength,
  );
  assertEquals(
    config.biasRegularisation.preferSmallChanges,
    usualConfig().biasRegularisation.preferSmallChanges,
  );
  assertEquals(
    config.biasRegularisation.smallChangeScale,
    usualConfig().biasRegularisation.smallChangeScale,
  );
});

Deno.test("BiasRegularisationConfig - custom values override defaults", () => {
  const config = createNeatConfig({
    biasRegularisation: {
      enabled: false,
      maxAbsoluteBias: 50,
      maxBiasChange: 5,
      l2Strength: 0.5,
    },
  });
  assertEquals(config.biasRegularisation.enabled, false);
  assertEquals(config.biasRegularisation.maxAbsoluteBias, 50);
  assertEquals(config.biasRegularisation.maxBiasChange, 5);
  assertEquals(config.biasRegularisation.l2Strength, 0.5);
  // Non-overridden fields keep defaults
  assertEquals(
    config.biasRegularisation.preferSmallChanges,
    usualConfig().biasRegularisation.preferSmallChanges,
  );
});

Deno.test("BiasRegularisationConfig - partial overrides keep other defaults", () => {
  const config = createNeatConfig({
    biasRegularisation: {
      l2Strength: 0.3,
    },
  });
  assertEquals(config.biasRegularisation.l2Strength, 0.3);
  assertEquals(
    config.biasRegularisation.enabled,
    usualConfig().biasRegularisation.enabled,
  );
  assertEquals(
    config.biasRegularisation.maxAbsoluteBias,
    usualConfig().biasRegularisation.maxAbsoluteBias,
  );
  assertEquals(
    config.biasRegularisation.maxBiasChange,
    usualConfig().biasRegularisation.maxBiasChange,
  );
});

Deno.test("BiasRegularisationConfig - boolean fields accept boolean values", () => {
  const config = createNeatConfig({
    biasRegularisation: {
      enabled: false,
      preferSmallChanges: false,
    },
  });
  assertEquals(config.biasRegularisation.enabled, false);
  assertEquals(config.biasRegularisation.preferSmallChanges, false);
});

Deno.test("BiasRegularisationConfig - string values are parsed from CLI", () => {
  const config = createNeatConfig({
    biasRegularisation: {
      maxAbsoluteBias: "200" as unknown as number,
      maxBiasChange: "20" as unknown as number,
      l2Strength: "0.05" as unknown as number,
      smallChangeScale: "0.8" as unknown as number,
    },
  });
  assertEquals(config.biasRegularisation.maxAbsoluteBias, 200);
  assertEquals(config.biasRegularisation.maxBiasChange, 20);
  assertEquals(config.biasRegularisation.l2Strength, 0.05);
  assertEquals(config.biasRegularisation.smallChangeScale, 0.8);
});

Deno.test("BiasRegularisationConfig - zero l2Strength disables regularisation penalty", () => {
  const config = createNeatConfig({
    biasRegularisation: {
      l2Strength: 0,
    },
  });
  assertEquals(config.biasRegularisation.l2Strength, 0);
});
