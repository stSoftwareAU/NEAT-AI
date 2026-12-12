import { assert, assertEquals, assertRejects } from "@std/assert";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { evolveDir } from "@creature/CreatureTraining.ts";
import { initWasmForTests } from "../../_initWasm.ts";

if (import.meta.main) {
  await initWasmForTests();
  const failureUrl = new URL("./RejectWorkerInit.ts", import.meta.url).href;
  const silentUrl = new URL("./SilentHeartbeatWorker.ts", import.meta.url).href;
  // GRQ #5815: with `--silent-slot` the first pool worker heartbeats and never
  // answers init; every other pool worker runs for real.
  const silentSlot = Deno.args.includes("--silent-slot");
  let silentSpawned = false;
  globalThis.Worker = new Proxy(Worker, {
    construct(Target, args) {
      if (!silentSlot) {
        return new Target(failureUrl, args[1]);
      }
      if (String(args[0]).endsWith("/deno/worker.ts") && !silentSpawned) {
        silentSpawned = true;
        return new Target(silentUrl, args[1]);
      }
      return new Target(args[0], args[1]);
    },
  });
  const dir = makeDataDir([
    { input: new Float32Array([0]), output: new Float32Array([1]) },
  ], 1);
  try {
    const evolve = () =>
      evolveDir(new Creature(1, 1), dir, {
        threads: Deno.args.includes("--parallel") ? 2 : 1,
        populationSize: 4,
        iterations: 1,
        trainPerGen: 0,
        discoverySampleRate: 0,
        rustScorer: { enabled: false },
      });
    if (silentSlot) {
      const result = await evolve();
      assert(silentSpawned, "the silent heartbeat slot was never spawned");
      assert(Number.isFinite(result.score));
      assertEquals(result.generation, 1);
      console.log("SILENT_SLOT_RUN_COMPLETE");
    } else {
      // Issue #4241: training is native only, so a refused init is never
      // rebuilt as a direct (main-isolate) worker, single slot or parallel.
      await assertRejects(evolve, Error, "fixture worker init rejected");
      console.log("NATIVE_INIT_REFUSED");
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
