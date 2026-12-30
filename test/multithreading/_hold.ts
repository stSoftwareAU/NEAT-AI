import { assertEquals } from "@std/assert";
import type { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/**
 * A call that runs until `letGo`: what it reads comes from a pipe, and nobody has
 * written to that yet. It has begun by the time this gives it back, and it goes on
 * until the test ends at the latest.
 */
export async function hold(threads: EvolutionThreads, long = false) {
  const cacheDir = await Deno.makeTempDir();
  await Deno.mkdir(`${cacheDir}/remove-synapse`);
  const candidate = {
    creature: {},
    change: {
      type: "remove-synapse",
      synapseDetails: { fromNeuronUuid: "from", toNeuronUuid: "to" },
    },
  };
  const { key } = callNeatAi<{ key: string }>("discovery.cacheKey", candidate);
  const pipe = `${cacheDir}/remove-synapse/${key}.json`;
  const made = await new Deno.Command("mkfifo", { args: [pipe] }).output();
  assertEquals(made.code, 0);
  const call = "discovery.isFailureCached";
  const job = threads.submit(call, [{ call, cacheDir, ...candidate }], long);
  // This waits for someone to read.
  const file = await Deno.open(pipe, { write: true });
  let isHeld = true;
  const letGo = async () => {
    if (!isHeld) return;
    isHeld = false;
    await file.write(new TextEncoder().encode('{"wireSchemaVersion":2}'));
    file.close();
  };
  // Whoever wants its answer awaits that.
  job.answer.catch(() => {});
  return {
    job,
    letGo,
    [Symbol.asyncDispose]: async () => {
      await letGo();
      await Deno.remove(cacheDir, { recursive: true });
    },
  };
}
