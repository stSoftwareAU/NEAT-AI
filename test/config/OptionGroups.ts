/**
 * Each group of options through `createNeatConfig`: its defaults, what an
 * override does, and one value it refuses.
 *
 * One table for what `test/config/parsers/` asked of the TypeScript parsers
 * before the options moved to Rust (Issue #4494). The recorded cases in
 * `test/evolution/EvolveOptions.ts` go through every option and edge.
 */
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import {
  assert,
  assertEquals,
  assertObjectMatch,
  assertThrows,
} from "@std/assert";

interface Group {
  defaults: Record<string, unknown>;
  overrides: Record<string, unknown>;
  refused?: Record<string, unknown>;
}

const regularisation = (max: string, change: string): Group => ({
  defaults: { enabled: true, [max]: 100 },
  overrides: {
    enabled: false,
    [max]: 5,
    [change]: 1,
    l2Strength: 0.001,
    preferSmallChanges: false,
    smallChangeScale: 0.25,
  },
  refused: { [max]: 0 },
});

const GROUPS: Partial<Record<keyof NeatOptions, Group>> = {
  adaptiveMutationThresholds: {
    defaults: { medium: 100, large: 300 },
    overrides: { medium: 25, large: 100, largeTopologyWeight: 0.4 },
    refused: { largeTopologyWeight: 1.5 },
  },
  biasRegularisation: regularisation("maxAbsoluteBias", "maxBiasChange"),
  discoveryCache: {
    defaults: { successMaxEntries: 10_000, failureMaxEntries: 50_000 },
    overrides: { successMaxEntries: 5000, ttlDays: 14 },
    refused: { ttlDays: 0 },
  },
  discoveryDiskSpace: {
    defaults: { enabled: true, minFreeDiskMB: 500, criticalFreeDiskMB: 100 },
    overrides: { enabled: false, minFreeDiskMB: 1024 },
    refused: { minFreeDiskMB: -1 },
  },
  discoveryMinCandidatesPerCategory: {
    defaults: {
      addNeurons: 1,
      addSynapses: 1,
      changeSquash: 1,
      removeLowImpact: 3,
    },
    overrides: { addNeurons: 7, addSynapses: 9 },
    refused: { addNeurons: -1 },
  },
  fineTunePopulation: {
    defaults: { minPopulationFraction: 0.1, successRateWindow: 10 },
    overrides: {
      minPopulationFraction: 0.15,
      maxPopulationFraction: 0.45,
      basePopulationFraction: 0.25,
      successRateWindow: 5,
    },
    refused: { successRateWindow: 0 },
  },
  mcmc: {
    defaults: { enabled: false, initialTemperature: 1 },
    overrides: { enabled: true, initialTemperature: 2.5, coolingRate: 0.95 },
    refused: { coolingRate: 1 },
  },
  memory: {
    defaults: {
      enabled: true,
      warningThreshold: 0.7,
      nativeBudgetBytes: 0,
      maxAnalysisMemoryMb: 0,
    },
    overrides: {
      enabled: false,
      warningThreshold: 0.6,
      criticalThreshold: 0.9,
      nativeBudgetBytes: 8_589_934_592,
    },
    refused: { warningThreshold: 1.5 },
  },
  parallelEvaluation: {
    defaults: { topologyGrouping: true },
    overrides: { topologyGrouping: false },
  },
  plateauDetection: {
    defaults: { enabled: false, windowSize: 10 },
    overrides: { enabled: true, windowSize: 50 },
    refused: { windowSize: 0 },
  },
  quantumStep: {
    defaults: { minStep: 0.0000001, maxStep: 0.001, errorScale: 10 },
    overrides: { minStep: 0.0001, maxStep: 0.5, errorScale: 1.5 },
    refused: { errorScale: -0.1 },
  },
  wasmCache: {
    defaults: { maxCachedActivations: 100, compilationCacheSize: 100 },
    overrides: { maxCachedActivations: 7 },
    refused: { maxCachedActivations: 3.5 },
  },
  weightRegularisation: regularisation("maxAbsoluteWeight", "maxWeightChange"),
  workerThreadCap: {
    defaults: { maxMemoryMB: 0, estimatedMemoryPerWorkerMB: 2048 },
    overrides: { maxMemoryMB: 8192, estimatedMemoryPerWorkerMB: 256 },
    refused: { estimatedMemoryPerWorkerMB: 0 },
  },
};

const resolve = (name: string, group: unknown) =>
  createNeatConfig({ [name]: group } as NeatOptions);

for (const [name, group] of Object.entries(GROUPS)) {
  Deno.test(`${name} - returns its defaults`, () => {
    assertObjectMatch(createNeatConfig({}), { [name]: group.defaults });
  });

  Deno.test(`${name} - applies overrides`, () => {
    assertObjectMatch(resolve(name, group.overrides), {
      [name]: group.overrides,
    });
  });

  if (group.refused === undefined) continue;
  Deno.test(`${name} - refuses ${JSON.stringify(group.refused)}`, () => {
    assertThrows(() => resolve(name, group.refused), ConfigurationError);
  });
}

Deno.test("discoveryCache - reads the text a command line gives", () => {
  const { discoveryCache } = resolve("discoveryCache", {
    successMaxEntries: "2000",
    failureMaxEntries: "10000",
    ttlDays: "7",
    obsoleteTTLDays: "3",
  });
  assertEquals(discoveryCache, {
    successMaxEntries: 2000,
    failureMaxEntries: 10_000,
    ttlDays: 7,
    obsoleteTTLDays: 3,
  });
});

Deno.test("biasRegularisation - refuses an l2Strength above 1", () => {
  assertThrows(
    () => createNeatConfig({ biasRegularisation: { l2Strength: 1.5 } }),
    ConfigurationError,
  );
});

Deno.test("memory - refuses a negative nativeBudgetBytes (#3025)", () => {
  assertThrows(
    () => createNeatConfig({ memory: { nativeBudgetBytes: -1 } }),
    ConfigurationError,
  );
});

Deno.test("parallelEvaluation - drops the removed maxConcurrentEvaluations (#3566)", () => {
  const { parallelEvaluation } = resolve("parallelEvaluation", {
    maxConcurrentEvaluations: 4,
  });
  assert(!("maxConcurrentEvaluations" in parallelEvaluation));
});
