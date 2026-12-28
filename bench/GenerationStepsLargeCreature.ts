/**
 * Issue #4281: per-step cost of generation construction on a creature the size
 * of the one reported (13,192 neurons / 63,857 synapses). Each entry times one
 * step that `Neat.populatePopulation` runs for every seed clone, so the table
 * shows where the main thread blocks. The `populatePopulation` entry times the
 * whole seed-clone loop, so per-clone repair cost can be compared before and
 * after Issue #4281.
 *
 * Also times each synchronous stage `Offspring.breed` reports through `onStage`
 * (`Offspring.breed stage <label>`), and `fix` on a creature whose 20 hidden
 * neurons have had their outgoing synapses dropped (dangling neurons).
 *
 * Run with: `deno bench -A bench/GenerationStepsLargeCreature.ts`
 */
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { exportJSONUnchecked } from "@creature/CreatureSerialization.ts";
import { runProducerCompileProbe } from "@wasm/ProducerCompileGuard.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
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
  "fix({ forwardOnly: true }) with 20 dangling hidden neurons",
  { ...options, group: "fix" },
  (b) => {
    const c = seed.shallowClone();
    const dangling = new Set<number>();
    for (
      let i = c.input + 100;
      dangling.size < 20 && i < c.neurons.length;
      i += 97
    ) {
      if (c.neurons[i].type === "hidden") dangling.add(i);
    }
    if (dangling.size < 20) {
      throw new Error(`expected 20 hidden neurons, found ${dangling.size}`);
    }
    c.synapses = c.synapses.filter((s) => !dangling.has(s.from));
    delete c.uuid;
    c.clearCache();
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
  AddNeuron: "ADD_NODE",
  AddConnection: "ADD_CONN",
  SubConnection: "SUB_CONN",
  ModWeight: "MOD_WEIGHT",
} as const;
for (const [name, operator] of Object.entries(operators)) {
  Deno.bench(name, { ...options, group: name }, (b) => {
    const c = seed.shallowClone();
    b.start();
    takeMutationTurn(c, [{ operator }]);
    b.end();
  });
}

// Issue #4281: a father that differs from the mother, so `breed` does not take
// its "No point returning clones" early exit. One mutation each was not enough:
// about half the breeds still returned undefined, so the father carries many.
// Built once, outside the timer.
const dad = seed.shallowClone();
for (let k = 0; k < 20; k++) {
  takeMutationTurn(dad, [{ operator: "ADD_CONN" }]);
}
for (let k = 0; k < 500; k++) {
  takeMutationTurn(dad, [{ operator: "MOD_WEIGHT" }]);
}
dad.fix({ forwardOnly: true });

Deno.bench(
  "Offspring.breed",
  { ...options, group: "Offspring.breed" },
  (b) => {
    const c = seed.shallowClone();
    b.start();
    const child = Offspring.breed(c, dad, { forwardOnly: true });
    b.end();
    if (child === undefined) {
      throw new Error(
        "Offspring.breed returned undefined (early exit, not a breed)",
      );
    }
  },
);

/** Issue #4281: every stage `Offspring.breed` reports, in call order. */
const BREED_STAGES = [
  "crossover-start",
  "crossover-prepare",
  "crossover-compatibility",
  "crossover-alignment",
  "crossover-sort",
  "crossover-connections",
  "crossover-repair",
] as const;

for (const [index, stage] of BREED_STAGES.entries()) {
  const next: string | undefined = BREED_STAGES[index + 1];
  Deno.bench(
    `Offspring.breed stage ${stage}`,
    { ...options, group: "Offspring.breed stages" },
    (b) => {
      const c = seed.shallowClone();
      let started = false;
      let ended = false;
      const child = Offspring.breed(c, dad, {
        forwardOnly: true,
        onStage: (label) => {
          if (label === stage) {
            if (started) {
              throw new Error(`Offspring.breed reported stage ${stage} twice`);
            }
            started = true;
            b.start();
          } else if (label === next && started && !ended) {
            ended = true;
            b.end();
          }
        },
      });
      if (!started) {
        throw new Error(`Offspring.breed never reached stage ${stage}`);
      }
      if (child === undefined) {
        throw new Error(
          `Offspring.breed returned undefined during stage ${stage} (early exit, not a breed)`,
        );
      }
      if (!ended) {
        if (next !== undefined) {
          throw new Error(
            `Offspring.breed never reached stage ${next} after ${stage}`,
          );
        }
        ended = true;
        b.end();
      }
    },
  );
}

const mutator = new Mutator(createNeatConfig({}));
Deno.bench(
  "Mutator.repairAfterMutation",
  { ...options, group: "Mutator.repairAfterMutation" },
  (b) => {
    const c = seed.shallowClone();
    takeMutationTurn(c, [{ operator: "ADD_NODE" }]);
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
