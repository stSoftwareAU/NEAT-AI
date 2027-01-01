/**
 * Child process for `BackpropPreflight.ts`. The parent points `NEAT_AI_LIB_PATH`
 * at a file that is not a library. With a second argument, `Deno.dlopen` is
 * replaced for that file only: it opens as a `libneat_ai` of interface version 1
 * that answers every call as the real one answers a name it does not know
 * (`neat-ai/src/calls.rs`, status 1 in `neat-ai/src/ffi.rs`).
 *
 * Prints the name, reason and message of the error, or `TRAINED`.
 */
import { Creature } from "@creature";
import { Costs } from "@costs";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import { evolveDir } from "@creature/EvolveDir.ts";
import { setLogger, SILENT_LOGGER } from "@utils/Logger.ts";

/** Answers of the double, kept as long as their pointers may be read. */
const kept: Uint8Array[] = [];

const OLD_LIBRARY = {
  symbols: {
    neat_ai_abi_version: () => 1,
    neat_ai_call: (
      request: Uint8Array,
      length: bigint,
      out: BigUint64Array,
    ) => {
      const text = new TextDecoder().decode(
        request.subarray(0, Number(length)),
      );
      const { call } = JSON.parse(text.split("\n")[0]);
      const answer = new TextEncoder().encode(JSON.stringify({
        kind: "invalid",
        message: `there is no call named '${call}'`,
      }));
      kept.push(answer);
      const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
      const pointer = Deno.UnsafePointer.value(Deno.UnsafePointer.of(answer));
      view.setBigUint64(0, pointer, true);
      view.setBigUint64(8, BigInt(answer.byteLength), true);
      view.setBigUint64(16, BigInt(answer.byteLength), true);
      return 1;
    },
    neat_ai_buffer_free: () => {},
  },
  close: () => {},
};

function replaceLibrary(): void {
  const path = Deno.env.get("NEAT_AI_LIB_PATH");
  const open = Deno.dlopen as (path: unknown, symbols: unknown) => unknown;
  Object.defineProperty(Deno, "dlopen", {
    value: (file: unknown, symbols: unknown) =>
      file === path ? OLD_LIBRARY : open(file, symbols),
  });
}

/** Read and not made, because making one needs the library too. */
const CREATURE = Creature.fromJSON({
  input: 2,
  output: 1,
  neurons: [{ type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" }],
  synapses: [0, 1].map((i) => ({
    fromUUID: `input-${i}`,
    toUUID: "output-0",
    weight: 1,
  })),
});

async function start(entry: string): Promise<void> {
  const dir = makeDataDir(
    [0, 1].map((x) => ({
      input: new Float32Array([x, x]),
      output: new Float32Array([x]),
    })),
    2,
  );
  try {
    if (entry === "evolveDir") {
      await evolveDir(CREATURE, dir, { iterations: 1 });
      return;
    }
    await (entry === "trainDir" ? trainDir : trainDirAsync)(
      CREATURE,
      dir,
      { iterations: 1, disableRandomSamples: true },
      Costs.find("MSE"),
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

if (import.meta.main) {
  const [entry, old] = Deno.args;
  setLogger(SILENT_LOGGER);
  if (old) replaceLibrary();
  try {
    await start(entry);
    console.log("TRAINED");
  } catch (error) {
    const { name, reason, message } = error as Error & { reason?: string };
    console.log(`${name} ${reason}: ${message}`);
  }
}
