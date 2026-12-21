/**
 * Issue #4260: `frozen` stops bias and weight mutation, and structural
 * mutation must also leave a frozen neuron, and every frozen synapse, in place.
 *
 * The expected fingerprint is computed here from `exportJSON()` and never by
 * the production fingerprint function, so the two cannot agree by sharing a
 * bug.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { AddConnection } from "@mutate/AddConnection.ts";
import { AddNeuron } from "@mutate/AddNeuron.ts";
import { ModActivation } from "@mutate/ModSquash.ts";
import { SubConnection } from "@mutate/SubConnection.ts";
import { SubNeuron } from "@mutate/SubNeuron.ts";
import type { RadioactiveInterface } from "@mutate/RadioactiveInterface.ts";
import {
  createSeededRng,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

const RUNS = 150;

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

/** h1, h2, h3 frozen, and some (not all) of the synapses between them. */
function partlyFrozenJSON(): CreatureExport {
  const json = baseJSON();
  for (const n of json.neurons) {
    if (["h1", "h2", "h3"].includes(n.uuid as string)) n.frozen = true;
  }
  for (const s of json.synapses) {
    const key = `${s.fromUUID}>${s.toUUID}`;
    if (["input-0>h1", "input-1>h2", "h1>h3", "h2>h3"].includes(key)) {
      s.frozen = true;
    }
  }
  return json;
}

interface Fingerprint {
  neurons: Map<string, string>;
  inward: Map<string, string[]>;
  synapses: Map<string, number>;
}

/** Independent expectation: built only from the exported JSON. */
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

function assertIntact(
  before: Fingerprint,
  creature: Creature,
  context: string,
): void {
  const after = fingerprint(creature);
  for (const [uuid, shape] of before.neurons) {
    assertEquals(after.neurons.get(uuid), shape, `${context}: neuron ${uuid}`);
    assertEquals(
      after.inward.get(uuid),
      before.inward.get(uuid),
      `${context}: inward synapses of ${uuid}`,
    );
  }
  for (const [key, weight] of before.synapses) {
    assertEquals(after.synapses.get(key), weight, `${context}: synapse ${key}`);
  }
}

interface Outcome {
  changed: number;
  newTargets: Set<string>;
  squashChanged: number;
}

function sweep(
  json: () => CreatureExport,
  make: (c: Creature) => RadioactiveInterface,
  seed: number,
): Outcome {
  setRandomNumberGenerator(createSeededRng(seed));
  const outcome: Outcome = {
    changed: 0,
    newTargets: new Set(),
    squashChanged: 0,
  };
  for (let run = 0; run < RUNS; run++) {
    const creature = Creature.fromJSON(json());
    const before = fingerprint(creature);
    const startJSON = creature.exportJSON();
    const startKeys = new Set(
      startJSON.synapses.map((s) => `${s.fromUUID}|${s.toUUID}`),
    );
    const startSquash = new Map(
      startJSON.neurons.map((n) => [n.uuid, n.squash]),
    );
    make(creature).mutate();
    assertIntact(before, creature, `run ${run}`);

    const endJSON = creature.exportJSON();
    if (JSON.stringify(startJSON) !== JSON.stringify(endJSON)) {
      outcome.changed++;
    }
    for (const s of endJSON.synapses) {
      if (!startKeys.has(`${s.fromUUID}|${s.toUUID}`)) {
        outcome.newTargets.add(s.toUUID ?? "");
      }
    }
    for (const n of endJSON.neurons) {
      if (startSquash.has(n.uuid) && startSquash.get(n.uuid) !== n.squash) {
        outcome.squashChanged++;
      }
    }
  }
  return outcome;
}

Deno.test("AddConnection leaves frozen neurons and synapses in place", () => {
  const out = sweep(partlyFrozenJSON, (c) => new AddConnection(c), 4260);
  assert(out.changed > 0, "positive control: some synapse was still added");
});

Deno.test("AddConnection still lands on a non-frozen output when every hidden neuron is frozen", () => {
  const out = sweep(
    () => {
      const c = Creature.fromJSON(baseJSON());
      c.freezeHiddenLayers();
      return c.exportJSON();
    },
    (c) => new AddConnection(c),
    4261,
  );
  assert(
    out.newTargets.has("output-0") || out.newTargets.has("output-1"),
    `a new synapse should reach an output, saw ${[...out.newTargets]}`,
  );
});

Deno.test("AddConnection never lands a synapse on a frozen output neuron", () => {
  const out = sweep(
    () => {
      const json = baseJSON();
      for (const n of json.neurons) if (n.uuid === "output-0") n.frozen = true;
      return json;
    },
    (c) => new AddConnection(c),
    4262,
  );
  assert(!out.newTargets.has("output-0"));
  assert(out.changed > 0, "positive control: output-1 / hidden still grow");
});

Deno.test("SubConnection leaves frozen neurons and synapses in place", () => {
  const out = sweep(partlyFrozenJSON, (c) => new SubConnection(c), 4263);
  assert(out.changed > 0, "positive control: a non-frozen synapse was removed");
});

Deno.test("SubNeuron leaves frozen neurons and synapses in place", () => {
  const out = sweep(partlyFrozenJSON, (c) => new SubNeuron(c), 4264);
  assert(
    out.changed > 0,
    "positive control: the non-frozen neuron was removed",
  );
});

Deno.test("SubNeuron leaves the creature unchanged when every hidden neuron is frozen", () => {
  const out = sweep(
    () => {
      const json = baseJSON();
      for (const n of json.neurons) if (n.type === "hidden") n.frozen = true;
      return json;
    },
    (c) => new SubNeuron(c),
    4296,
  );
  assertEquals(out.changed, 0, "no frozen neuron may be removed");
});

Deno.test("ModSquash leaves frozen neurons in place", () => {
  const out = sweep(partlyFrozenJSON, (c) => new ModActivation(c), 4265);
  assert(out.squashChanged > 0, "positive control: a squash still changed");
});

Deno.test("ModSquash leaves a frozen output neuron's squash alone", () => {
  const out = sweep(
    () => {
      const json = baseJSON();
      for (const n of json.neurons) if (n.type === "output") n.frozen = true;
      return json;
    },
    (c) => new ModActivation(c),
    4266,
  );
  assert(out.squashChanged > 0, "positive control: a hidden squash changed");
});

Deno.test("AddNeuron leaves frozen neurons and synapses in place", () => {
  const out = sweep(partlyFrozenJSON, (c) => new AddNeuron(c), 4267);
  assert(out.changed > 0, "positive control: a neuron was still added");
});

Deno.test("AddNeuron leaves a fully frozen hidden layer in place", () => {
  const out = sweep(
    () => {
      const c = Creature.fromJSON(baseJSON());
      c.freezeHiddenLayers();
      return c.exportJSON();
    },
    (c) => new AddNeuron(c),
    4268,
  );
  assert(out.changed > 0, "positive control: an unfrozen edge was split");
});
