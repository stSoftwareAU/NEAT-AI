import { assertAlmostEquals } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";

Deno.test("Creature with constant output achieves perfect score on matching dataset", async () => {
  const json: CreatureExport = {
    neurons: [
      {
        bias: 0.42,
        type: "output",
        squash: IDENTITY.NAME,
        uuid: "output-0",
      },
      {
        bias: -0.42,
        type: "output",
        squash: IDENTITY.NAME,
        uuid: "output-1",
      },
    ],
    synapses: [],
    input: 3,
    output: 2,
  };
  const complex = Creature.fromJSON(json);
  complex.validate();
  const dataSet: DataRecordInterface[] = [];

  for (let i = 999; i--;) {
    const input = [
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
    ];
    dataSet.push({
      input: new Float32Array(input),
      output: new Float32Array([0.42, -0.42]),
    });
  }

  const dataSetDir = makeDataDir(dataSet, 2_000);
  try {
    const { score } = await complex.scoreDir(dataSetDir, {});
    assertAlmostEquals(score, 1, 0.000_002, "Score was not 1");
  } finally {
    await Deno.remove(dataSetDir, { recursive: true });
  }
});
