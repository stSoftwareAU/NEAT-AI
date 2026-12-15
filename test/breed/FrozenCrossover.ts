/**
 * Issue #4260: crossover must carry a frozen neuron, its inward synapses and
 * every frozen synapse into the child unchanged, with the `frozen` flag intact.
 *
 * The expectation is computed here from `exportJSON()`, independently of the
 * production fingerprint function.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { Offspring } from "@architecture/Offspring.ts";
import {
  createSeededRng,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

const RUNS = 120;

function baseJSON(): CreatureExport {
  return {
    input: 3,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "LOGISTIC", bias: 0.1 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0.2 },
      { type: "hidden", uuid: "h3", squash: "LOGISTIC", bias: 0.3 },
      { type: "hidden", uuid: "h4", squash: "TANH", bias: 0.4 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h2", weight: 0.4 },
      { fromUUID: "input-2", toUUID: "h3", weight: 0.3 },
      { fromUUID: "input-0", toUUID: "h4", weight: 0.2 },
      { fromUUID: "h1", toUUID: "h3", weight: 0.6 },
      { fromUUID: "h2", toUUID: "h3", weight: 0.7 },
      { fromUUID: "h3", toUUID: "output-0", weight: 0.8 },
      { fromUUID: "h4", toUUID: "output-1", weight: 0.9 },
      { fromUUID: "h1", toUUID: "output-1", weight: 0.1 },
    ],
  };
}

/** The frozen base: h1, h2, h3 and the synapses among and into them. */
function frozenJSON(): CreatureExport {
  const json = baseJSON();
  for (const n of json.neurons) {
    if (["h1", "h2", "h3"].includes(n.uuid as string)) n.frozen = true;
  }
  for (const s of json.synapses) {
    if (
      ["h1>h3", "h2>h3", "input-0>h1"].includes(`${s.fromUUID}>${s.toUUID}`)
    ) {
      s.frozen = true;
    }
  }
  return json;
}

/** The same genome with different non-frozen content and extra structure. */
function unfrozenVariantJSON(): CreatureExport {
  const json = baseJSON();
  json.neurons.splice(4, 0, {
    type: "hidden",
    uuid: "h5",
    squash: "TANH",
    bias: -0.2,
  });
  json.synapses.push(
    { fromUUID: "input-1", toUUID: "h5", weight: 0.35 },
    { fromUUID: "h5", toUUID: "output-0", weight: -0.45 },
    { fromUUID: "input-1", toUUID: "h4", weight: 0.15 },
    { fromUUID: "h3", toUUID: "h4", weight: 0.25 },
  );
  for (const n of json.neurons) {
    if (n.uuid === "h1") {
      n.bias = 0.9;
      n.squash = "TANH";
    }
    if (n.uuid === "h3") n.bias = -0.7;
  }
  return json;
}

interface Fingerprint {
  neurons: Map<string, string>;
  inward: Map<string, string[]>;
  synapses: Map<string, number>;
}

function fingerprint(creature: Creature): Fingerprint {
  const json = creature.exportJSON();
  const neurons = new Map<string, string>();
  const inward = new Map<string, string[]>();
  for (const n of json.neurons) {
    if (n.frozen) {
      neurons.set(
        n.uuid as string,
        JSON.stringify([n.type, n.bias, n.squash]),
      );
      inward.set(n.uuid as string, []);
    }
  }
  const synapses = new Map<string, number>();
  for (const s of json.synapses) {
    const list = inward.get(s.toUUID ?? "");
    if (list) list.push(`${s.fromUUID}|${s.type ?? "none"}`);
    if (s.frozen) {
      synapses.set(`${s.fromUUID}|${s.toUUID}|${s.type ?? "none"}`, s.weight);
    }
  }
  for (const list of inward.values()) list.sort();
  return { neurons, inward, synapses };
}

function assertCarries(
  expected: Fingerprint,
  child: Creature,
  context: string,
): void {
  const after = fingerprint(child);
  for (const [uuid, shape] of expected.neurons) {
    assertEquals(after.neurons.get(uuid), shape, `${context}: neuron ${uuid}`);
    assertEquals(
      after.inward.get(uuid),
      expected.inward.get(uuid),
      `${context}: inward synapses of ${uuid}`,
    );
  }
  for (const [key, weight] of expected.synapses) {
    assertEquals(after.synapses.get(key), weight, `${context}: synapse ${key}`);
  }
}

Deno.test("every child carries the mother's frozen neurons and synapses in place", () => {
  setRandomNumberGenerator(createSeededRng(4270));
  const mother = Creature.fromJSON(frozenJSON());
  const father = Creature.fromJSON(unfrozenVariantJSON());
  const expected = fingerprint(mother);
  assertEquals(expected.neurons.size, 3);

  let children = 0;
  for (let run = 0; run < RUNS; run++) {
    const child = Offspring.breed(mother, father);
    if (!child) continue;
    children++;
    assertCarries(expected, child, `run ${run}`);
  }
  assert(children > 0, "positive control: some children were returned");
});

Deno.test("no child carries the father's value at a neuron the mother froze", () => {
  setRandomNumberGenerator(createSeededRng(4271));
  const mother = Creature.fromJSON(frozenJSON());
  const father = Creature.fromJSON(unfrozenVariantJSON());

  let children = 0;
  for (let run = 0; run < RUNS; run++) {
    const child = Offspring.breed(mother, father);
    if (!child) continue;
    children++;
    const json = child.exportJSON();
    const h1 = json.neurons.find((n) => n.uuid === "h1");
    const h3 = json.neurons.find((n) => n.uuid === "h3");
    assertEquals(h1?.bias, 0.1);
    assertEquals(h1?.squash, "LOGISTIC");
    assertEquals(h3?.bias, 0.3);
    assertNotEquals(h3?.bias, -0.7);
  }
  assert(children > 0, "positive control: some children were returned");
});

Deno.test("a father's frozen neuron wins over the mother's unfrozen version", () => {
  setRandomNumberGenerator(createSeededRng(4272));
  const mother = Creature.fromJSON(unfrozenVariantJSON());
  const father = Creature.fromJSON(frozenJSON());
  const expected = fingerprint(father);

  let children = 0;
  for (let run = 0; run < RUNS; run++) {
    const child = Offspring.breed(mother, father);
    if (!child) continue;
    children++;
    assertCarries(expected, child, `run ${run}`);
  }
  assert(children > 0, "positive control: some children were returned");
});

Deno.test("children still mix the parents' non-frozen structure", () => {
  setRandomNumberGenerator(createSeededRng(4273));
  const mother = Creature.fromJSON(frozenJSON());
  const father = Creature.fromJSON(unfrozenVariantJSON());

  const seenHidden = new Set<string>();
  for (let run = 0; run < RUNS; run++) {
    const child = Offspring.breed(mother, father);
    if (!child) continue;
    for (const n of child.exportJSON().neurons) {
      if (n.type === "hidden") seenHidden.add(n.uuid as string);
    }
  }
  assert(seenHidden.has("h5"), "the father's extra neuron is still inherited");
});

/**
 * Frozen synapses into neurons that are not frozen: `input-0 -> h4` and
 * `h4 -> output-1`. No neuron is frozen, so the "frozen version wins" neuron
 * selection does not carry them; only the final crossover check does.
 */
function frozenSynapsesOnlyJSON(): CreatureExport {
  const json = baseJSON();
  for (const s of json.synapses) {
    if (["input-0>h4", "h4>output-1"].includes(`${s.fromUUID}>${s.toUUID}`)) {
      s.frozen = true;
    }
  }
  return json;
}

/**
 * The same genome with another weight on `input-0 -> h4`, extra synapses and
 * other hidden biases, so its children are not clones. `h4 -> output-1` is
 * left out, or kept with another weight when `keepH4Output` is set.
 */
function otherSynapsesJSON(keepH4Output = false): CreatureExport {
  const json = baseJSON();
  if (!keepH4Output) {
    json.synapses = json.synapses.filter(
      (s) => `${s.fromUUID}>${s.toUUID}` !== "h4>output-1",
    );
  }
  for (const s of json.synapses) {
    if (`${s.fromUUID}>${s.toUUID}` === "input-0>h4") s.weight = -0.65;
    if (`${s.fromUUID}>${s.toUUID}` === "h4>output-1") s.weight = -0.55;
  }
  json.synapses.push(
    { fromUUID: "input-1", toUUID: "h4", weight: 0.15 },
    { fromUUID: "h2", toUUID: "output-1", weight: -0.35 },
  );
  for (const n of json.neurons) {
    if (n.type === "hidden") n.bias = -(n.bias as number);
  }
  return json;
}

function synapseKeyOf(
  s: { fromUUID?: string; toUUID?: string; type?: string },
) {
  return `${s.fromUUID}|${s.toUUID}|${s.type ?? "none"}`;
}

Deno.test("every child carries the mother's frozen synapses into non-frozen neurons", () => {
  setRandomNumberGenerator(createSeededRng(4274));
  const mother = Creature.fromJSON(frozenSynapsesOnlyJSON());
  const father = Creature.fromJSON(otherSynapsesJSON());
  const expected = fingerprint(mother);
  assertEquals(expected.neurons.size, 0, "fixture: no neuron is frozen");
  assertEquals(expected.synapses.size, 2, "fixture: two frozen synapses");

  let children = 0;
  for (let run = 0; run < 300; run++) {
    const child = Offspring.breed(mother, father);
    if (!child) continue;
    children++;
    const synapses = child.exportJSON().synapses;
    for (const [key, weight] of expected.synapses) {
      const s = synapses.find((x) => synapseKeyOf(x) === key);
      assert(s, `run ${run}: frozen synapse ${key} lost`);
      assertEquals(s.weight, weight, `run ${run}: weight of ${key}`);
      assert(s.frozen, `run ${run}: ${key} no longer frozen`);
    }
  }
  assert(children > 0, "positive control: some children were returned");
});

Deno.test("a child that takes the father's frozen synapse into a non-frozen neuron keeps it in place", () => {
  setRandomNumberGenerator(createSeededRng(4275));
  const mother = Creature.fromJSON(otherSynapsesJSON(true));
  const father = Creature.fromJSON(frozenSynapsesOnlyJSON());
  const expected = fingerprint(father);
  assertEquals(expected.synapses.size, 2, "fixture: two frozen synapses");

  let children = 0;
  let carried = 0;
  for (let run = 0; run < 300; run++) {
    const child = Offspring.breed(mother, father);
    if (!child) continue;
    children++;
    // A father's frozen part must be intact wherever the child took it. The
    // mother carries both synapses unfrozen with other weights, so a child
    // that mixed her h4 or output-1 in would show them here.
    for (const s of child.exportJSON().synapses) {
      const weight = expected.synapses.get(synapseKeyOf(s));
      if (weight === undefined) continue;
      carried++;
      assertEquals(
        s.weight,
        weight,
        `run ${run}: weight of ${synapseKeyOf(s)}`,
      );
      assert(s.frozen, `run ${run}: ${synapseKeyOf(s)} no longer frozen`);
    }
  }
  assert(children > 0, "positive control: some children were returned");
  assert(carried > 0, "positive control: some child took a frozen synapse");
});

/**
 * A frozen hidden neuron that feeds only a non-frozen consumer: input-0 -> h2
 * (frozen) -> h3 -> output-0. The father has no h2 and feeds h3 from input-0
 * directly, with other biases and weights so a mixed child is not a parent
 * clone.
 */
function strandableMotherJSON(): CreatureExport {
  return {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0.2, frozen: true },
      { type: "hidden", uuid: "h3", squash: "LOGISTIC", bias: 0.3 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h2", weight: 0.4 },
      { fromUUID: "h2", toUUID: "h3", weight: 0.7 },
      { fromUUID: "h3", toUUID: "output-0", weight: 0.8 },
    ],
  };
}

function strandableFatherJSON(): CreatureExport {
  return {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h3", squash: "LOGISTIC", bias: -0.6 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h3", weight: 0.9 },
      { fromUUID: "h3", toUUID: "output-0", weight: -0.5 },
    ],
  };
}

Deno.test("a child that would strand the mother's frozen neuron is dropped, not thrown", () => {
  setRandomNumberGenerator(createSeededRng(4276));
  const mother = Creature.fromJSON(strandableMotherJSON());
  const father = Creature.fromJSON(strandableFatherJSON());
  const motherBefore = JSON.stringify(mother.exportJSON());
  const fatherBefore = JSON.stringify(father.exportJSON());
  const expected = fingerprint(mother);
  assertEquals(expected.neurons.size, 1, "fixture: h2 is frozen");

  let children = 0;
  let dropped = 0;
  for (let run = 0; run < 300; run++) {
    // A child that cannot keep h2 fed and consumed must come back as
    // undefined; breed must not throw a TopologyError for it.
    const child = Offspring.breed(mother, father);
    if (!child) {
      dropped++;
      continue;
    }
    children++;
    assertCarries(expected, child, `run ${run}`);
  }
  assert(children > 0, "positive control: a compatible child is returned");
  assert(dropped > 0, "some incompatible child is dropped");
  assertEquals(JSON.stringify(mother.exportJSON()), motherBefore);
  assertEquals(JSON.stringify(father.exportJSON()), fatherBefore);
});
