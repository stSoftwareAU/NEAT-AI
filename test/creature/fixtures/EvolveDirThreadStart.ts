// Child process: evolveDir where the system refuses all of its threads.
import { assertRejects, assertStringIncludes } from "@std/assert";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { evolveDir } from "@creature/EvolveDir.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { initWasmForTests } from "../../_initWasm.ts";

if (import.meta.main) {
  await initWasmForTests();
  const dir = makeDataDir([
    { input: new Float32Array([0]), output: new Float32Array([1]) },
  ], 1);
  // The library reads this once, at its first thread. 2^60 bytes are more than a
  // process can address, so also a system that promises more memory than it has
  // refuses them. Deno has its threads by now.
  Deno.env.set("RUST_MIN_STACK", String(2 ** 60));
  try {
    const error = await assertRejects(
      () =>
        evolveDir(new Creature(1, 1), dir, {
          threads: 2,
          populationSize: 4,
          iterations: 1,
          trainPerGen: 0,
          discoverySampleRate: 0,
          rustScorer: { enabled: false },
        }),
      DiscoveryError,
    );
    assertStringIncludes(error.message, "thread");
    console.log("NONE_STARTED", error.message);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
