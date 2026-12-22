/**
 * An `IF`-heavy creature the size of the fleet's (Issue #4281, Issue #4316).
 *
 * Fleet creatures carry about 9,000 `IF` neurons, and the all-`TANH` creature
 * from `buildLargeCreatureJSON` has none, so it cannot show the cost of
 * core's `IF` repair. This builder takes that creature and turns about 70% of
 * the hidden neurons from index 5 into valid `IF` neurons, each with
 * `condition`, `positive` and `negative` inward roles.
 *
 * Shared by `bench/IfHeavyFinaliseLargeCreature.ts` and
 * `bench/FineTuneSubStepsLargeCreature.ts`.
 *
 * @module
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { LargeCreatureShape } from "./LargeCreatureFixture.ts";

/** The fleet-sized shape used by the Issue #4281 bench. */
export const IF_HEAVY_SHAPE: LargeCreatureShape = {
  inputs: 2511,
  outputs: 3,
  hidden: 10770,
  synapses: 64300,
  seed: 4281,
};

/**
 * Build the `IF`-heavy creature JSON from the all-`TANH` creature `tanhJson`,
 * which must have been built from `shape`.
 */
export function buildIfHeavyCreatureJSON(
  tanhJson: CreatureExport,
  shape: LargeCreatureShape = IF_HEAVY_SHAPE,
): CreatureExport {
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
  for (let i = 5; i < shape.hidden; i++) {
    if (rnd() >= 0.7) continue;
    const uuid = `h-${i}`;
    const rows = inward.get(uuid) ?? [];
    const feeding = new Set(
      rows.map((k) => json.synapses[k].fromUUID as string),
    );
    const pick = (): string => {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const from = rnd() < 0.3
          ? `input-${Math.floor(rnd() * shape.inputs)}`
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
