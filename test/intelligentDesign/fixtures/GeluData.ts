import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { Creature } from "@creature";

/** Two hidden neurons, of which `hidden-0` has `squash`. */
export function twoHidden(squash: string) {
  const json: CreatureInternal = {
    neurons: [
      { type: "hidden", squash, index: 2, bias: 0.1, uuid: "hidden-0" },
      { type: "hidden", squash: "GELU", index: 3, bias: 0, uuid: "hidden-1" },
      { type: "output", squash: "IDENTITY", index: 4, bias: 0 },
    ],
    synapses: [
      { from: 0, to: 2, weight: 1.5 },
      { from: 0, to: 3, weight: -0.5 },
      { from: 1, to: 2, weight: -0.8 },
      { from: 1, to: 3, weight: 0.7 },
      { from: 2, to: 4, weight: 0.9 },
      { from: 3, to: 4, weight: 0.6 },
    ],
    input: 2,
    output: 1,
  };
  return Creature.fromJSON(json).exportJSON();
}

/**
 * Runs `work` in a folder of its own, with training data that `twoHidden("GELU")`
 * gets right.
 */
export async function withGeluData(
  work: (dataDir: string, folder: string) => Promise<void>,
) {
  const teacher = Creature.fromJSON(twoHidden("GELU"));
  const records = Array.from({ length: 50 }, (_, i) => {
    const input = new Float32Array([(i % 10) / 5 - 1, Math.floor(i / 10) / 2]);
    return { input, output: new Float32Array(teacher.activate(input)) };
  });
  const dataDir = makeDataDir(records, records.length);
  const folder = await Deno.makeTempDir({ prefix: "squash-" });
  try {
    await work(dataDir, folder);
  } finally {
    await Deno.remove(folder, { recursive: true });
    await Deno.remove(dataDir, { recursive: true });
  }
}
