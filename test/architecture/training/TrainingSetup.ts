/**
 * Tests for the pre-training setup phase (Issue #2399).
 *
 * These tests exercise the setup module directly without driving the
 * whole training pipeline.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { stub } from "@std/testing/mock";
import { Creature } from "@creature";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { dataFiles } from "@architecture/DatasetIO.ts";
import { prepareTraining } from "@architecture/training/TrainingSetup.ts";

/** The settings `prepareTraining` resolves from partial options. */
function resolved(options: Partial<TrainOptions>) {
  return prepareTraining(
    new Creature(2, 1),
    options as TrainOptions,
    "resolved",
  );
}

Deno.test("TrainingSetup - targetError clamps tiny/absent values", () => {
  assertEquals(resolved({}).targetError, 0.05);
  assertEquals(resolved({ targetError: 0.001 }).targetError, 0.001);
  // Clamped to a tiny positive floor
  assertEquals(resolved({ targetError: 0 }).targetError, 0.000_000_1);
  // Non-finite falls back to default
  assertEquals(resolved({ targetError: NaN }).targetError, 0.05);
});

Deno.test("TrainingSetup - iterations guarantees at least one pass", () => {
  // Default (undefined) uses 2 passes.
  assertEquals(resolved({}).iterations, 2);
  assertEquals(resolved({ iterations: 10 }).iterations, 10);
  // Falsy iterations (0) trigger the default branch → 2.
  assertEquals(resolved({ iterations: 0 }).iterations, 2);
  // Negative values are clamped up to 1.
  assertEquals(resolved({ iterations: -5 }).iterations, 1);
});

Deno.test("TrainingSetup - an infinite iterations is refused", () => {
  for (const iterations of [Infinity, -Infinity]) {
    const error = assertThrows(
      () => resolved({ iterations }),
      ConfigurationError,
      "iterations",
    );
    assertEquals(error.reason, "NOT_FINITE");
  }
  // Allowed controls: a large finite count passes through, and NaN takes the
  // default.
  assertEquals(
    resolved({ iterations: Number.MAX_SAFE_INTEGER }).iterations,
    Number.MAX_SAFE_INTEGER,
  );
  assertEquals(resolved({ iterations: NaN }).iterations, 2);
});

Deno.test("TrainingSetup - trainingSampleRate clamps to (0,1]", () => {
  assertEquals(resolved({}).trainingSampleRate, 1);
  assertEquals(resolved({ trainingSampleRate: 0.5 }).trainingSampleRate, 0.5);
  assertEquals(resolved({ trainingSampleRate: 5 }).trainingSampleRate, 1);
  assertEquals(
    resolved({ trainingSampleRate: 0 }).trainingSampleRate,
    0.0001,
  );
});

Deno.test("TrainingSetup - dataFiles returns an empty list for empty dir", () => {
  const dir = Deno.makeTempDirSync({ prefix: "training-setup-" });
  try {
    const result = dataFiles(dir);
    assertEquals(result.files.length, 0);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("TrainingSetup - dataFiles finds .bin files only", () => {
  const dir = Deno.makeTempDirSync({ prefix: "training-setup-" });
  try {
    Deno.writeFileSync(`${dir}/a.bin`, new Uint8Array([1, 2, 3, 4]));
    Deno.writeFileSync(`${dir}/b.bin`, new Uint8Array([5, 6, 7, 8]));
    Deno.writeFileSync(`${dir}/ignore.txt`, new Uint8Array([0]));

    const result = dataFiles(dir, { disableRandomSamples: true });
    assertEquals(result.files.length, 2);
    // With disableRandomSamples we expect stable order.
    assert(result.files[0].endsWith("a.bin"));
    assert(result.files[1].endsWith("b.bin"));
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("TrainingSetup - prepareTraining applies options", () => {
  const creature = new Creature(3, 2, { layers: [{ count: 2 }] });
  let setup: ReturnType<typeof prepareTraining>;
  {
    // Fix the clock for the call only: the timeout is now + 3 minutes.
    using _now = stub(Date, "now", () => 1_000);
    setup = prepareTraining(
      creature,
      {
        iterations: 7,
        targetError: 0.01,
        trainingSampleRate: 0.5,
        feedbackLoop: true,
        trainingTimeOutMinutes: 3,
      },
      "abcd1234",
    );
  }

  assertEquals(setup.ID, "abcd1234");
  assertEquals(setup.iterations, 7);
  assertEquals(setup.targetError, 0.01);
  assertEquals(setup.trainingSampleRate, 0.5);
  assertEquals(setup.feedbackLoop, true);
  assertEquals(setup.timeoutTS, 181_000);
  assertEquals(setup.syntheticKeys, undefined);
});

Deno.test("TrainingSetup - prepareTraining carries hardDeadlineTS through (Issue #2899)", () => {
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  const hardDeadlineTS = 1_000_000_000_000;
  const setup = prepareTraining(
    creature,
    {
      iterations: 1,
      trainingTimeOutMinutes: 15,
      hardDeadlineTS,
    },
    "deadln01",
  );

  // The hard deadline is the earlier limit.
  assertEquals(setup.timeoutTS, hardDeadlineTS);
});
