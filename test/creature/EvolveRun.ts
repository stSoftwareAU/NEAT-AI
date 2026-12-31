/**
 * What a run leaves behind in the process that asked for it, when it ends well, when
 * it fails (Issue #4072) and when the caller stops it.
 */

import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertStrictEquals,
} from "@std/assert";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { Creature } from "@creature";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import { EpisodeWorkerPool } from "@creature/EpisodeWorkerPool.ts";
import { evolveDir } from "@creature/EvolveDir.ts";
import { evolveRL } from "@creature/EvolveRL.ts";
import { DatasetError } from "@errors/DatasetError.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import {
  getWasmCompilationCacheMaxSize,
  setWasmCompilationCacheSize,
} from "@wasm/WasmCompilationCache.ts";
import {
  getMaxCachedWasmCreatureActivations,
  setMaxCachedWasmCreatureActivations,
} from "@wasm/WasmCreatureActivationLRU.ts";
import { initWasmForTests } from "../_initWasm.ts";
import SeedRewardAdapterFixture from "./fixtures/SeedRewardAdapterFixture.ts";

await initWasmForTests();

const MINUTE = 60_000;

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** One step for each episode, and a reward that is never good enough. */
class OneStep extends EpisodeAdapter<null, number> {
  override reset(_seed: number): { observation: Float32Array; state: null } {
    return { observation: new Float32Array([1]), state: null };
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
  override decodeAction(output: Float32Array): number {
    return output[0];
  }
  override maxSteps(): number {
    return 1;
  }
}

/** Fails once it is told to. */
class Failing extends OneStep {
  readonly failure = new Error("boom");
  isBroken = false;
  override reset(seed: number) {
    if (this.isBroken) throw this.failure;
    return super.reset(seed);
  }
}

/** Runs `use` with a store of its own, and puts the process's logger back. */
async function withOptions(
  use: (options: NeatOptions) => Promise<void>,
): Promise<void> {
  const before = getLogger();
  const creatureStore = await Deno.makeTempDir({ prefix: "evolve-run-" });
  try {
    await use({
      populationSize: 6,
      iterations: 2,
      timeoutMinutes: 5,
      threads: 1,
      seed: 4072,
      creatureStore,
      logger,
    });
  } finally {
    setLogger(before);
    await Deno.remove(creatureStore, { recursive: true });
  }
}

/** The four answers of XOR. */
function xorData(): string {
  const record = (a: number, b: number): DataRecordInterface => ({
    input: new Float32Array([a, b]),
    output: new Float32Array([a === b ? 0 : 1]),
  });
  return makeDataDir(
    [record(0, 0), record(0, 1), record(1, 0), record(1, 1)],
    2000,
  );
}

function seen(creature: Creature): string {
  return JSON.stringify(creature.exportJSON());
}

/** Live SIGTERM listeners, as seen through `Deno.addSignalListener`. */
interface SigtermLedger {
  adds: number;
  live: Set<() => void>;
  restore(): void;
}

/** Wrap Deno's signal API so every SIGTERM add/remove is recorded. */
function watchSigterm(): SigtermLedger {
  const originalAdd = Deno.addSignalListener;
  const originalRemove = Deno.removeSignalListener;
  const ledger: SigtermLedger = {
    adds: 0,
    live: new Set<() => void>(),
    restore: () => {
      Deno.addSignalListener = originalAdd;
      Deno.removeSignalListener = originalRemove;
    },
  };
  Deno.addSignalListener = (signal, handler) => {
    if (signal === "SIGTERM") {
      ledger.adds++;
      ledger.live.add(handler);
    }
    originalAdd(signal, handler);
  };
  Deno.removeSignalListener = (signal, handler) => {
    if (signal === "SIGTERM") ledger.live.delete(handler);
    originalRemove(signal, handler);
  };
  return ledger;
}

/** Live 'abort' listeners registered on one AbortSignal instance. */
interface AbortLedger {
  adds: number;
  live: Set<EventListenerOrEventListenerObject>;
  restore(): void;
}

/** Wrap an AbortSignal's listener methods so 'abort' add/remove is recorded. */
function watchAbort(signal: AbortSignal): AbortLedger {
  type Add = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  type Remove = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => void;
  const originalAdd = signal.addEventListener.bind(signal) as Add;
  const originalRemove = signal.removeEventListener.bind(signal) as Remove;
  const ledger: AbortLedger = {
    adds: 0,
    live: new Set<EventListenerOrEventListenerObject>(),
    restore: () => {
      Reflect.deleteProperty(signal, "addEventListener");
      Reflect.deleteProperty(signal, "removeEventListener");
    },
  };
  signal.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (type === "abort" && listener) {
      ledger.adds++;
      ledger.live.add(listener);
    }
    if (listener) originalAdd(type, listener, options);
  }) as AbortSignal["addEventListener"];
  signal.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) => {
    if (type === "abort" && listener) ledger.live.delete(listener);
    if (listener) originalRemove(type, listener, options);
  }) as AbortSignal["removeEventListener"];
  return ledger;
}

/** Episode worker pools created and terminated, counted across every instance. */
interface PoolLedger {
  creations: number;
  terminations: number;
  restore(): void;
}

/**
 * Wrap the static `EpisodeWorkerPool.create` and the instance `terminate` so
 * every pool built and every pool stopped is counted.
 */
function watchEpisodeWorkerPool(): PoolLedger {
  const originalCreate = EpisodeWorkerPool.create;
  const originalTerminate = EpisodeWorkerPool.prototype.terminate;
  const ledger: PoolLedger = {
    creations: 0,
    terminations: 0,
    restore: () => {
      EpisodeWorkerPool.create = originalCreate;
      EpisodeWorkerPool.prototype.terminate = originalTerminate;
    },
  };
  EpisodeWorkerPool.create = (options) => {
    ledger.creations++;
    return originalCreate.call(EpisodeWorkerPool, options);
  };
  EpisodeWorkerPool.prototype.terminate = function (this: EpisodeWorkerPool) {
    ledger.terminations++;
    originalTerminate.call(this);
  };
  return ledger;
}

Deno.test("evolveRL: a failure in the first generation reaches the caller as it was", async () => {
  await withOptions(async (options) => {
    const adapter = new Failing();
    adapter.isBroken = true;
    const { signal } = new AbortController();
    const abort = watchAbort(signal);
    const sigterm = watchSigterm();
    const creature = new Creature(1, 1, { layers: [{ count: 3 }] });
    const before = seen(creature);
    try {
      const error = await assertRejects(() =>
        evolveRL(creature, adapter, { ...options, signal })
      );
      assertStrictEquals(error, adapter.failure);
      assertEquals([abort.adds, abort.live.size], [1, 0]);
      assertEquals([sigterm.adds, sigterm.live.size], [1, 0]);
      assertEquals(seen(creature), before, "nothing was complete");

      // The next run knows nothing of this one.
      const result = await evolveRL(creature, new OneStep(), options);
      assertEquals(result.generation, 2);
      assertEquals(sigterm.live.size, 0);
    } finally {
      abort.restore();
      sigterm.restore();
    }
  });
});

Deno.test("evolveRL: a later failure leaves the best creature so far", async () => {
  await withOptions(async (options) => {
    const adapter = new Failing();
    let best: number | undefined;
    const onTrainingEvent = (event: TrainingEvent) => {
      if (event.kind !== "generation_complete") return;
      best = event.bestFitness;
      adapter.isBroken = true;
    };
    const creature = new Creature(1, 1, { layers: [{ count: 3 }] });
    const error = await assertRejects(() =>
      evolveRL(creature, adapter, {
        ...options,
        iterations: 500,
        onTrainingEvent,
      })
    );
    assertStrictEquals(error, adapter.failure);
    assert(best !== undefined, "a generation was complete");
    assertEquals(creature.score, best);
    assertEquals(creature.activate(new Float32Array([1])).length, 1);
  });
});

for (const isBroken of [false, true]) {
  Deno.test(`evolveRL: the threads for episodes end with a run that ${isBroken ? "fails" : "ends well"}`, async () => {
    await withOptions(async (options) => {
      const pools = watchEpisodeWorkerPool();
      const failure = new Error("boom");
      const { runEpisodes } = EpisodeWorkerPool.prototype;
      if (isBroken) {
        EpisodeWorkerPool.prototype.runEpisodes = () => Promise.reject(failure);
      }
      const { href: url } = new URL(
        "./fixtures/SeedRewardAdapterFixture.ts",
        import.meta.url,
      );
      const run = () =>
        evolveRL(new Creature(1, 1), new SeedRewardAdapterFixture(), {
          ...options,
          threads: 2,
          adapterDescription: { url, direct: true },
        });
      try {
        if (isBroken) assertStrictEquals(await assertRejects(run), failure);
        else await run();
        assertEquals([pools.creations, pools.terminations], [1, 1]);
      } finally {
        EpisodeWorkerPool.prototype.runEpisodes = runEpisodes;
        pools.restore();
      }
    });
  });
}

Deno.test("evolveRL: a signal that was aborted before ends the run at once", async () => {
  await withOptions(async (options) => {
    const result = await evolveRL(new Creature(1, 1), new OneStep(), {
      ...options,
      iterations: 500,
      signal: AbortSignal.abort(),
    });
    assert(result.generation <= 1, `${result.generation} generations`);
  });
});

Deno.test("evolveRL: a run ends at its deadline though its episodes go on", async () => {
  /** Together the episodes of a generation take half a minute or more. */
  class Slow extends OneStep {
    override reset(seed: number) {
      const end = performance.now() + 50;
      while (performance.now() < end);
      return super.reset(seed);
    }
  }
  await withOptions(async (options) => {
    const creature = new Creature(1, 1, { layers: [{ count: 3 }] });
    const before = seen(creature);
    // The first generation of a run of one minute may take six.
    const startTimeMS = Date.now() - 6 * MINUTE + 1000;
    const result = await evolveRL(creature, new Slow(), {
      ...options,
      timeoutMinutes: 1,
      episodesPerCreature: 200,
    }, { startTimeMS });
    assertEquals(result.generation, 0);
    assertEquals(seen(creature), before);
  });
});

Deno.test("evolveDir: a run that ends well leaves its best creature", async () => {
  await withOptions(async (options) => {
    const data = xorData();
    const sigterm = watchSigterm();
    const caches = [
      getMaxCachedWasmCreatureActivations(),
      getWasmCompilationCacheMaxSize(),
    ];
    const creature = new Creature(2, 1, { layers: [{ count: 3 }] });
    try {
      const result = await evolveDir(creature, data, {
        ...options,
        wasmCache: { maxCachedActivations: 7, compilationCacheSize: 13 },
      });
      // A training that ended late joins in one generation more.
      assert(result.generation >= 2, `${result.generation} generations`);
      assertEquals(creature.score, result.score);
      assertEquals(creature.activate(new Float32Array([0, 1])).length, 1);
      assertEquals([sigterm.adds, sigterm.live.size], [1, 0]);
      assertNotEquals(caches, [7, 13]);
      assertEquals(getMaxCachedWasmCreatureActivations(), 7);
      assertEquals(getWasmCompilationCacheMaxSize(), 13);
    } finally {
      setMaxCachedWasmCreatureActivations(caches[0]);
      setWasmCompilationCacheSize(caches[1]);
      sigterm.restore();
      await Deno.remove(data, { recursive: true });
    }
  });
});

Deno.test("evolveDir: a run that fails leaves the creature as it was", async () => {
  await withOptions(async (options) => {
    const data = xorData();
    const sigterm = watchSigterm();
    const creature = new Creature(2, 1, { layers: [{ count: 3 }] });
    const before = seen(creature);
    try {
      for await (const { name } of Deno.readDir(data)) {
        await Deno.truncate(`${data}/${name}`, 5);
      }
      await assertRejects(
        () => evolveDir(creature, data, options),
        DatasetError,
      );
      assertEquals(sigterm.live.size, 0);
      assertEquals(seen(creature), before);
    } finally {
      sigterm.restore();
      await Deno.remove(data, { recursive: true });
    }
  });
});
