/**
 * Issue #4281: exact-zero finalisation and `fix` on an `IF`-heavy creature the
 * size of the fleet creatures reported (~13,284 neurons, 64,300 synapses, 9,110
 * of them `IF` neurons).
 *
 * On those creatures `finaliseExactZero` takes ~18-20 s and
 * `fix({ forwardOnly: true })` ~17 s, while the all-`TANH` creature from
 * `buildLargeCreatureJSON` of the same size takes ~0.2 s / ~1.4 s. The cost is
 * NEAT-AI-core's cleanup scanning every synapse once per `IF` neuron. This
 * bench builds an `IF`-heavy creature (about 70% of hidden neurons from index 5
 * become valid `IF` neurons with `condition`, `positive` and `negative` inward
 * roles) so a core fix can be measured, and times the all-`TANH` creature as a
 * control.
 *
 * Since core `8650112` (NEAT-AI 9.1.43), which carries NEAT-AI-core #1058, the
 * IF-heavy creature takes about 0.6 s / 0.9 s here.
 *
 * Timings are indicative only: the host is shared, so compare runs taken
 * back to back, not absolute numbers.
 *
 * Run with: `deno bench -A bench/IfHeavyFinaliseLargeCreature.ts`
 */
import { Creature } from "@creature";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";
import {
  buildIfHeavyCreatureJSON,
  IF_HEAVY_SHAPE,
} from "../test/fixtures/IfHeavyCreatureFixture.ts";

const tanhJson = buildLargeCreatureJSON(IF_HEAVY_SHAPE);
const ifJson = buildIfHeavyCreatureJSON(tanhJson);
// Fail loud: an invalid creature would time a refusal, not the cleanup.
const probe = Creature.fromJSON(structuredClone(ifJson), true);
const ifCount = probe.neurons.filter((n) => n.squash === "IF").length;
if (ifCount === 0) throw new Error("no IF neurons were built");
console.log(
  `IF-heavy creature: ${probe.neurons.length} neurons, ${probe.synapses.length} synapses, ${ifCount} IF neurons`,
);
Creature.fromJSON(structuredClone(tanhJson), true);

const options = { n: 3, warmup: 0, group: "if-heavy-finalise" };

Deno.bench("finaliseExactZero (IF-heavy)", options, (b) => {
  const c = Creature.fromJSON(structuredClone(ifJson), false);
  b.start();
  finaliseExactZero(c);
  b.end();
});

Deno.bench("fix({ forwardOnly: true }) (IF-heavy)", options, (b) => {
  const c = Creature.fromJSON(structuredClone(ifJson), false);
  b.start();
  c.fix({ forwardOnly: true });
  b.end();
});

Deno.bench("finaliseExactZero (all-TANH control)", options, (b) => {
  const c = Creature.fromJSON(structuredClone(tanhJson), false);
  b.start();
  finaliseExactZero(c);
  b.end();
});
