// Child process for the worker relay wiring test (Issue #4146).
//
// Runs one real training task through a real `WorkerHandler` (the production
// `deno/worker.ts` isolate) and prints, as JSON on stdout, every line the
// PARENT's logger received. The parent test points `NEAT_AI_BACKPROP_LIB_PATH`
// at the C stand-in library (`_nativeProcessFixture.ts`): `trainDir` runs only
// on the native trainer (Issue #4241); the worker inherits that environment.
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { type Logger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../../_initWasm.ts";

if (import.meta.main) {
  await initWasmForTests();
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  };
  const capture: Logger = {
    debug: () => {},
    info: record,
    warn: record,
    error: record,
  };
  setLogger(capture);

  // The creature the stand-in's captured response was trained from.
  const capture = JSON.parse(
    await Deno.readTextFile(
      new URL(
        "../../fixtures/native-backprop/ffi-response-new-timed-out-expired.json",
        import.meta.url,
      ),
    ),
  );
  const creature = Creature.fromJSON(JSON.parse(capture.bestCreatureJson));
  const dir = makeDataDir([
    { input: new Float32Array([0.5]), output: new Float32Array([1]) },
  ], 1);
  let handler: WorkerHandler | undefined;
  try {
    // `direct = false`: the real `deno/worker.ts` isolate, not the in-process
    // mock, so the relay install in the worker entry is what is exercised.
    handler = new WorkerHandler(dir, "MSE", false);
    await handler.train(creature, {
      iterations: 2,
      targetError: 0.01,
      disableRandomSamples: true,
    });
  } finally {
    handler?.terminate();
    Deno.removeSync(dir, { recursive: true });
  }
  console.log(`PARENT_LOG_LINES=${JSON.stringify(lines)}`);
  Deno.exit(0);
}
