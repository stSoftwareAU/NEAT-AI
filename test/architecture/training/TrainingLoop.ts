/**
 * Tests for the training loop phase (Issue #2399).
 *
 * Exercises the loop by writing a tiny binary training file to a temp
 * directory and running it directly. Issue #4241: `trainDir` runs only on the
 * Rust trainer and no longer reaches this loop, which stays until the
 * TypeScript backpropagation is deleted (Issue #4240).
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { dataFiles } from "@architecture/Training.ts";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { prepareTraining } from "@architecture/training/TrainingSetup.ts";
import {
  runTrainingLoop,
  type TrainingLoopResult,
} from "@architecture/training/TrainingLoop.ts";

/** Run the TypeScript loop over every binary file in `dir`. */
function runLoop(
  creature: Creature,
  dir: string,
  options: TrainOptions,
): TrainingLoopResult {
  const setup = prepareTraining(creature, options, "loop0001");
  return runTrainingLoop(
    creature,
    dataFiles(dir, options).files,
    options,
    Costs.find("MSE"),
    setup,
  );
}

/** Write a sequence of XOR-shaped records to a binary file. */
function writeXorDataset(path: string, samples: number): void {
  const bytesPerRecord = (2 + 1) * 4; // 2 inputs + 1 output, Float32
  const buffer = new Uint8Array(bytesPerRecord * samples);
  const view = new Float32Array(buffer.buffer);

  for (let i = 0; i < samples; i++) {
    const a = i & 1;
    const b = (i >> 1) & 1;
    const y = a ^ b;
    view[i * 3 + 0] = a;
    view[i * 3 + 1] = b;
    view[i * 3 + 2] = y;
  }

  Deno.writeFileSync(path, buffer);
}

Deno.test("TrainingLoop - returns a well-formed result for a tiny dataset", () => {
  const dir = Deno.makeTempDirSync({ prefix: "training-loop-" });
  try {
    writeXorDataset(`${dir}/xor.bin`, 8);

    const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
    const result = runLoop(creature, dir, {
      iterations: 2,
      targetError: 0.01,
      disableRandomSamples: true,
    });

    assert(result.iteration >= 1);
    assert(Number.isFinite(result.bestError));
    assert(result.bestTraceJSON !== undefined);
    assertEquals(result.timedOut, false);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("TrainingLoop - stops when it reaches the target error", () => {
  const dir = Deno.makeTempDirSync({ prefix: "training-loop-" });
  try {
    writeXorDataset(`${dir}/xor.bin`, 4);

    const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
    const result = runLoop(creature, dir, {
      iterations: 50,
      targetError: 10,
      disableRandomSamples: true,
    });

    // With such a loose target, the loop must exit within the first
    // pass rather than running all 50 iterations.
    assert(result.iteration < 50);
    assert(result.bestError <= 10);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
