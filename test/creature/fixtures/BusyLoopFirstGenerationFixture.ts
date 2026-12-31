/**
 * The process that `test/creature/EvolveFirstGenerationBusyLoop_test.ts` starts
 * (Issue #4067). Run it with `rl`, for a caller that never comes back, or with
 * `dir-return` or `rl-return`, for a run that ends.
 *
 * With `rl` the run began in 2001, so its last deadline is long over, and this thread
 * never gets to score the first generation. Only the run's watchdog, which has a
 * thread of its own in the library, can end the process then.
 */

import { Creature } from "@creature";
import { evolveDir } from "@creature/EvolveDir.ts";
import { evolveRL } from "@creature/EvolveRL.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** In 2001. */
const PAST_START_MS = 1_000_000_000_000;

function tinyDataSet(): DataRecordInterface[] {
  return [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
  ];
}

class UnreachableAdapter extends EpisodeAdapter<null, number> {
  override reset(_seed: number): { observation: Float32Array; state: null } {
    return { observation: new Float32Array([1.0]), state: null };
  }
  override step(
    _state: null,
    action: number,
  ): StepResult<Float32Array> & { state: null } {
    return {
      observation: new Float32Array([0]),
      reward: -Math.abs(action - 99),
      terminated: true,
      truncated: false,
      state: null,
    };
  }
  override get observationLength(): number {
    return 1;
  }
  override decodeAction(creatureOutput: Float32Array): number {
    return creatureOutput[0];
  }
  override maxSteps(): number {
    return 1;
  }
}

/** Keeps the thread that asks it to listen. */
class BusySignal extends EventTarget {
  readonly aborted = false;
  override addEventListener(): void {
    console.log("fixture-busy");
    while (true);
  }
}

if (import.meta.main) {
  const mode = Deno.args[0];
  await initWasmForTests();
  const options = {
    populationSize: 6,
    iterations: 1,
    timeoutMinutes: 5,
    threads: 1,
    creatureStore: await Deno.makeTempDir({ prefix: "busy-loop-4067-" }),
  };
  if (mode === "dir-return") {
    await evolveDir(
      new Creature(2, 1, { layers: [{ count: 3 }] }),
      makeDataDir(tinyDataSet(), 2000),
      options,
    );
  } else if (mode === "rl-return") {
    await evolveRL(new Creature(1, 1), new UnreachableAdapter(), options);
  } else if (mode === "rl") {
    const signal = new BusySignal() as unknown as AbortSignal;
    await evolveRL(
      new Creature(1, 1),
      new UnreachableAdapter(),
      { ...options, signal },
      { startTimeMS: PAST_START_MS },
    );
  } else {
    throw new Error(`unknown mode: ${mode}`);
  }
  console.log("fixture-returned");
}
