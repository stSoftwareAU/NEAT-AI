import { assert } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import type { NeuronTrace } from "@architecture/NeuronInterfaces.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("traceNode", async () => {
  const json: CreatureInternal = {
    neurons: [
      { type: "hidden", index: 3, squash: "IDENTITY" },
      { type: "hidden", index: 4, squash: "IDENTITY" },
      { type: "hidden", index: 5, squash: "IDENTITY" },
      {
        type: "output",
        squash: "IDENTITY",
        index: 6,
        bias: 0,
      },
    ],
    synapses: [
      { from: 0, to: 3, weight: 0.9 },
      { from: 3, to: 4, weight: 1.1 },
      { from: 4, to: 5, weight: 0.95 },
      { from: 5, to: 6, weight: 0.85 },
    ],
    input: 3,
    output: 1,
  };
  const network = Creature.fromJSON(json);
  // Issue #4241: trainDir runs only on the Rust trainer, which refuses a
  // recurrent creature, and the traces come from training.
  network.forwardOnly = true;
  network.validate();

  const ts = [];
  for (let i = 100; i--;) {
    const a = Math.random() * 2 - 1;
    const b = Math.random();
    const c = Math.random();
    const item = {
      input: new Float32Array([a, b, c]),
      output: new Float32Array([a * b * c + 0.1]),
    };

    ts.push(item);
  }

  // Private directories, so tests running in parallel cannot share them.
  const traceDir = await Deno.makeTempDir({ prefix: "neat-trace-" });
  const creaturesDir = await Deno.makeTempDir({ prefix: "neat-creatures-" });

  const options: NeatOptions = {
    // Training runs beside the generations, and one that ends with the weights it
    // started with has no trace of its neurons. So leave time for many of them.
    iterations: 50,
    traceStore: traceDir,
    creatureStore: creaturesDir,
    threads: 1,
    targetError: 0,
  };
  await network.evolveDataSet(ts, options);

  let totalBiasCount = 0;

  // deno-lint-ignore no-sync-fn-in-async-fn
  for (const dirEntry of Deno.readDirSync(traceDir)) {
    if (dirEntry.name.endsWith(".json")) {
      const json = JSON.parse(
        // deno-lint-ignore no-await-in-loop
        await Deno.readTextFile(`${traceDir}/${dirEntry.name}`),
      );
      if (!json.neurons) continue;
      json.neurons.forEach((n: NeuronTrace) => {
        if (n.trace) {
          if (
            Number.isFinite(n.trace.totalBias) &&
            n.trace.totalBias !== 0
          ) {
            totalBiasCount++;
          }
        }
      });
    }
  }

  await Deno.remove(traceDir, { recursive: true });
  await Deno.remove(creaturesDir, { recursive: true });

  assert(
    totalBiasCount > 0,
    "Should have totalBiasValueCount",
  );
});
