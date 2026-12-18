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
 * Timings are indicative only: the host is shared, so compare runs taken
 * back to back, not absolute numbers.
 *
 * Run with: `deno bench -A bench/IfHeavyFinaliseLargeCreature.ts`
 */
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";

const SHAPE = {
  inputs: 2511,
  outputs: 3,
  hidden: 10770,
  synapses: 64300,
  seed: 4281,
} as const;

const tanhJson = buildLargeCreatureJSON(SHAPE);

function buildIfHeavyJSON(): CreatureExport {
  const json = structuredClone(tanhJson);
  let state = 4281;
  const rnd = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const weight = (): number => (rnd() * 0.6 - 0.3) || 0.1;

  const inward = new Map<string, number[]>();
  json.synapses.forEach((s, k) => {
    const to = s.toUUID as string;
    const list = inward.get(to);
    if (list) list.push(k);
    else inward.set(to, [k]);
  });

  const added: CreatureExport["synapses"] = [];
  for (let i = 5; i < SHAPE.hidden; i++) {
    if (rnd() >= 0.7) continue;
    const uuid = `h-${i}`;
    const rows = inward.get(uuid) ?? [];
    const feeding = new Set(
      rows.map((k) => json.synapses[k].fromUUID as string),
    );
    const pick = (): string => {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const from = rnd() < 0.3
          ? `input-${Math.floor(rnd() * SHAPE.inputs)}`
          : `h-${Math.floor(rnd() * i)}`;
        if (!feeding.has(from)) {
          feeding.add(from);
          return from;
        }
      }
      throw new Error(`no free source for ${uuid}`);
    };
    json.neurons[i].squash = "IF";
    for (const k of rows) json.synapses[k].type = "positive";
    added.push(
      { fromUUID: pick(), toUUID: uuid, weight: weight(), type: "condition" },
      { fromUUID: pick(), toUUID: uuid, weight: weight(), type: "negative" },
    );
  }
  // Each IF neuron already carries a `positive` row (every hidden neuron has an
  // inward synapse), so the roles are complete.
  json.synapses.push(...added);
  return json;
}

const ifJson = buildIfHeavyJSON();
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
