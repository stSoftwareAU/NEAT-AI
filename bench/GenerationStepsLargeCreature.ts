/**
 * Issue #4281: per-step cost of generation construction on a creature the size
 * of the one reported (13,192 neurons / 63,857 synapses). Each entry times one
 * step that `Neat.populatePopulation` runs for every seed clone, so the table
 * shows where the main thread blocks. The `populatePopulation` entry times the
 * whole seed-clone loop, so per-clone repair cost can be compared before and
 * after Issue #4281.
 *
 * Run with: `deno bench -A bench/GenerationStepsLargeCreature.ts`
 */
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { exportJSONUnchecked } from "@creature/CreatureSerialization.ts";
import { runProducerCompileProbe } from "@wasm/ProducerCompileGuard.ts";
import { AddNeuron } from "@mutate/AddNeuron.ts";
import { AddConnection } from "@mutate/AddConnection.ts";
import { SubConnection } from "@mutate/SubConnection.ts";
import { ModWeight } from "@mutate/ModWeight.ts";
import { Offspring } from "@architecture/Offspring.ts";
import { Mutator } from "@neat/Mutator.ts";
import { Neat } from "@neat/Neat.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";

const json = buildLargeCreatureJSON({
  inputs: 2511,
  outputs: 5,
  hidden: 10676,
  synapses: 63857,
  seed: 4281,
});
const seed = Creature.fromJSON(structuredClone(json), false);
seed.fix({ forwardOnly: true });

const options = { n: 3, warmup: 1 };

Deno.bench("shallowClone", { ...options, group: "shallowClone" }, () => {
  seed.shallowClone();
});

Deno.bench(
  "CreatureUtil.makeUUID",
  { ...options, group: "CreatureUtil.makeUUID" },
  (b) => {
    const c = seed.shallowClone();
    delete c.uuid;
    b.start();
    CreatureUtil.makeUUID(c);
    b.end();
  },
);

Deno.bench(
  "exportJSONUnchecked",
  { ...options, group: "exportJSONUnchecked" },
  () => {
    exportJSONUnchecked(seed);
  },
);

Deno.bench(
  "fix({ forwardOnly: true })",
  { ...options, group: "fix" },
  (b) => {
    const c = seed.shallowClone();
    b.start();
    c.fix({ forwardOnly: true });
    b.end();
  },
);

Deno.bench(
  "runProducerCompileProbe",
  { ...options, group: "runProducerCompileProbe" },
  (b) => {
    const c = seed.shallowClone();
    b.start();
    runProducerCompileProbe(c);
    b.end();
  },
);

const operators = {
  AddNeuron,
  AddConnection,
  SubConnection,
  ModWeight,
};
for (const [name, Op] of Object.entries(operators)) {
  Deno.bench(name, { ...options, group: name }, (b) => {
    const c = seed.shallowClone();
    b.start();
    new Op(c).mutate();
    b.end();
  });
}

Deno.bench(
  "Offspring.breed",
  { ...options, group: "Offspring.breed" },
  (b) => {
    const c = seed.shallowClone();
    const other = seed.shallowClone();
    b.start();
    Offspring.breed(c, other, { forwardOnly: true });
    b.end();
  },
);

const mutator = new Mutator(createNeatConfig({}));
Deno.bench(
  "Mutator.repairAfterMutation",
  { ...options, group: "Mutator.repairAfterMutation" },
  (b) => {
    const c = seed.shallowClone();
    new AddNeuron(c).mutate();
    b.start();
    mutator.repairAfterMutation(c);
    b.end();
  },
);

Deno.bench(
  "populatePopulation (4 members, mutationRate 1) at 13,192 neurons",
  { n: 2, warmup: 0, group: "populatePopulation" },
  async (b) => {
    const dir = await Deno.makeTempDir();
    try {
      const neat = new Neat(2511, 5, {
        seed: 4281,
        populationSize: 4,
        mutationRate: 1,
        mutationAmount: 1,
        experimentStore: dir,
      } as NeatOptions, []);
      const s = seed.shallowClone();
      b.start();
      await neat.populatePopulation(s);
      b.end();
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
);
