/**
 * Issue #4316: the fine-tune sub-steps that stalled the fleet's main thread,
 * timed on an `IF`-heavy fleet-sized creature with and without a memetic
 * record.
 *
 * Fine-tuned fleet creatures carry a memetic record: one weight row per synapse
 * and up to `DEFAULT_ANCESTRY_DEPTH` ancestry snapshots of the same size. Every
 * `fix()` ends in core's `exactZero` compaction and `compactVariants()` calls
 * core's `variants` mode, and both send that record across the WASM boundary.
 * Measured on core `8650112` (NEAT-AI 9.1.43), the record makes
 * `finaliseExactZero` and `fix()` about 4x slower and `compactVariants()` about
 * 2.5x slower; core spends the time cloning and dropping the record
 * (stSoftwareAU/NEAT-AI-core#1065). This bench lets that core fix be measured
 * here.
 *
 * Timings are indicative only: the host is shared, so compare runs taken
 * back to back, not absolute numbers.
 *
 * Run with: `deno bench -A bench/FineTuneSubStepsLargeCreature.ts`
 */
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  DEFAULT_ANCESTRY_DEPTH,
  type MemeticInterface,
  type MemeticWeightInterface,
  type MemeticWeightsInterface,
} from "@blackbox/MemeticInterface.ts";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";
import {
  buildIfHeavyCreatureJSON,
  IF_HEAVY_SHAPE,
} from "../test/fixtures/IfHeavyCreatureFixture.ts";

const ifJson = buildIfHeavyCreatureJSON(
  buildLargeCreatureJSON(IF_HEAVY_SHAPE),
);

/**
 * A memetic record shaped like a fine-tuned fleet creature's: a weight row for
 * every synapse, a bias for every neuron, and `DEFAULT_ANCESTRY_DEPTH`
 * ancestry snapshots of the same size with slightly different values.
 */
function fleetMemetic(json: CreatureExport): MemeticInterface {
  const weights: MemeticWeightsInterface = {};
  for (const s of json.synapses) {
    (weights[s.fromId!] ??= []).push({ toId: s.toId!, weight: s.weight });
  }
  const biases: Record<number, number> = {};
  for (const n of json.neurons) biases[n.id!] = n.bias;
  const shifted = (k: number): MemeticWeightsInterface => {
    const out: MemeticWeightsInterface = {};
    for (const [from, rows] of Object.entries(weights)) {
      out[Number(from)] = rows.map((r: MemeticWeightInterface) => ({
        toId: r.toId,
        weight: r.weight + k * 1e-3,
      }));
    }
    return out;
  };
  return {
    generation: DEFAULT_ANCESTRY_DEPTH + 1,
    weights: shifted(DEFAULT_ANCESTRY_DEPTH + 1),
    biases,
    score: -0.15,
    ancestry: Array.from({ length: DEFAULT_ANCESTRY_DEPTH }, (_, i) => {
      const generation = DEFAULT_ANCESTRY_DEPTH - i;
      return {
        generation,
        weights: shifted(generation),
        biases: { ...biases },
        score: -0.3 + generation * 0.01,
      };
    }),
  };
}

// Fail loud: an invalid creature would time a refusal, not the sub-step.
const probe = Creature.fromJSON(structuredClone(ifJson), true);
const memetic = fleetMemetic(new CreatureExportBuilder(probe).build(true));
const rows = Object.values(memetic.weights).reduce((n, r) => n + r.length, 0);
console.log(
  `IF-heavy creature: ${probe.neurons.length} neurons, ${probe.synapses.length} synapses; memetic ${rows} weight rows, ${memetic.ancestry?.length} ancestry snapshots`,
);

function creature(withMemetic: boolean): Creature {
  const c = Creature.fromJSON(structuredClone(ifJson), false);
  if (withMemetic) c.memetic = structuredClone(memetic);
  return c;
}

const options = { n: 3, warmup: 0, group: "fine-tune-sub-steps" };

for (const withMemetic of [false, true]) {
  const label = withMemetic ? "with memetic" : "no memetic";

  Deno.bench(`fine-tune-compact: compactVariants (${label})`, options, (b) => {
    const c = creature(withMemetic);
    b.start();
    c.compactVariants(false);
    b.end();
  });

  Deno.bench(`fine-tune-fix: fix (${label})`, options, (b) => {
    const c = creature(withMemetic);
    b.start();
    c.fix({ forwardOnly: true });
    b.end();
  });

  Deno.bench(`finaliseExactZero (${label})`, options, (b) => {
    const c = creature(withMemetic);
    b.start();
    finaliseExactZero(c);
    b.end();
  });
}
