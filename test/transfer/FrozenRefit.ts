/**
 * Tests for `refitFrozenCandidates`.
 *
 * Issue #4260: an explicit refit replaces one frozen bias or weight with one
 * caller-supplied finite value, and each replacement is its own candidate.
 */

import {
  assert,
  assertEquals,
  assertNotStrictEquals,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { refitFrozenCandidates } from "../../mod.ts";
import { MAX_SAFE_WEIGHT_BIAS } from "@utils/WeightBiasClamp.ts";
import { initWasmForTests } from "../_initWasm.ts";

function makeFrozen(): Creature {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-a", bias: 0.1, squash: "LOGISTIC" },
      { type: "output", uuid: "output-0", bias: 0.2, squash: "IDENTITY" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 0.3 },
      { fromUUID: "input-1", toUUID: "hidden-a", weight: 0.4 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 0.6 },
    ],
  } as CreatureExport);
  const hidden = creature.neurons.findIndex((n) => n.type === "hidden");
  creature.setNeuronFrozen(hidden, true);
  creature.setSynapseFrozen(0, hidden, true);
  return creature;
}

function frozenWeightFrom(creature: Creature): string {
  const s = creature.exportJSON().synapses.find((x) => x.frozen);
  assert(s, "fixture has a frozen synapse");
  return s.fromUUID as string;
}

Deno.test("refitFrozenCandidates - bias: one candidate per value, only that bias changed", async () => {
  await initWasmForTests();
  const creature = makeFrozen();
  const before = JSON.stringify(creature.exportJSON());
  const out = refitFrozenCandidates(
    creature,
    { kind: "bias", neuron: "hidden-a" },
    [0.5, -1.25, 3],
  );
  assertEquals(out.length, 3);
  const values = [0.5, -1.25, 3];
  const seen = new Set<unknown>();
  out.forEach((c, i) => {
    assert(c.accepted);
    assertEquals(c.value, values[i]);
    seen.add(c.creature);
    const expected = JSON.parse(before) as CreatureExport;
    const n = expected.neurons.find((x) => x.uuid === "hidden-a")!;
    n.bias = values[i];
    assert(n.frozen, "still frozen");
    const got = JSON.parse(
      JSON.stringify(c.creature.exportJSON()),
    ) as CreatureExport;
    assertEquals(got.neurons, expected.neurons);
    assertEquals(got.synapses, expected.synapses);
    assertNotStrictEquals(c.creature, creature);
  });
  assertEquals(seen.size, 3);
  assertEquals(JSON.stringify(creature.exportJSON()), before);
});

Deno.test("refitFrozenCandidates - weight: only that weight changed", async () => {
  await initWasmForTests();
  const creature = makeFrozen();
  const from = frozenWeightFrom(creature);
  const before = JSON.stringify(creature.exportJSON());
  const out = refitFrozenCandidates(
    creature,
    { kind: "weight", from, to: "hidden-a" },
    [0.75, -2],
  );
  assertEquals(out.length, 2);
  [0.75, -2].forEach((v, i) => {
    const c = out[i];
    assert(c.accepted);
    const expected = JSON.parse(before) as CreatureExport;
    const s = expected.synapses.find((x) =>
      x.fromUUID === from && x.toUUID === "hidden-a"
    )!;
    s.weight = v;
    assert(s.frozen, "still frozen");
    const got = JSON.parse(
      JSON.stringify(c.creature.exportJSON()),
    ) as CreatureExport;
    assertEquals(got.synapses, expected.synapses);
    assertEquals(got.neurons, expected.neurons);
  });
  assertEquals(JSON.stringify(creature.exportJSON()), before);
});

Deno.test("refitFrozenCandidates - a non-finite value is rejected without dropping its neighbours", async () => {
  await initWasmForTests();
  const out = refitFrozenCandidates(
    makeFrozen(),
    { kind: "bias", neuron: "hidden-a" },
    [0.5, NaN, 0.7, Infinity, 0.9],
  );
  assertEquals(out.map((c) => c.accepted), [true, false, true, false, true]);
  const bad = out[1];
  assert(!bad.accepted);
  assert(Number.isNaN(bad.value));
  assertEquals(bad.reason, "value is not a finite number");
  const last = out[4];
  assert(last.accepted);
  assertEquals(
    last.creature.exportJSON().neurons.find((n) => n.uuid === "hidden-a")!.bias,
    0.9,
  );
});

Deno.test("refitFrozenCandidates - bias beyond the magnitude limit is rejected, the boundary is accepted", async () => {
  await initWasmForTests();
  const max = MAX_SAFE_WEIGHT_BIAS;
  const values = [0.5, 1e20, 0.7, -1e20, max, -max, 0.9];
  const out = refitFrozenCandidates(
    makeFrozen(),
    { kind: "bias", neuron: "hidden-a" },
    values,
  );
  assertEquals(
    out.map((c) => c.accepted),
    [true, false, true, false, true, true, true],
  );
  const bad = out[1];
  assert(!bad.accepted);
  assertEquals(bad.value, 1e20);
  assert(bad.reason.includes("magnitude"));
  out.forEach((c, i) => {
    if (!c.accepted) return;
    assertEquals(c.value, values[i]);
    assertEquals(
      c.creature.exportJSON().neurons.find((n) => n.uuid === "hidden-a")!.bias,
      values[i],
    );
  });
});

Deno.test("refitFrozenCandidates - weight beyond the magnitude limit is rejected, the boundary is accepted", async () => {
  await initWasmForTests();
  const creature = makeFrozen();
  const from = frozenWeightFrom(creature);
  const max = MAX_SAFE_WEIGHT_BIAS;
  const values = [0.25, 1e20, 0.75, -1e20, max, -max];
  const out = refitFrozenCandidates(
    creature,
    { kind: "weight", from, to: "hidden-a" },
    values,
  );
  assertEquals(
    out.map((c) => c.accepted),
    [true, false, true, false, true, true],
  );
  const bad = out[3];
  assert(!bad.accepted);
  assertEquals(bad.value, -1e20);
  assert(bad.reason.includes("magnitude"));
  out.forEach((c, i) => {
    if (!c.accepted) return;
    assertEquals(c.value, values[i]);
    assertEquals(
      c.creature.exportJSON().synapses.find((x) =>
        x.fromUUID === from && x.toUUID === "hidden-a"
      )!.weight,
      values[i],
    );
  });
});

Deno.test("refitFrozenCandidates - bad targets refuse the whole call", async () => {
  await initWasmForTests();
  const creature = makeFrozen();
  // non-frozen bias target
  const err = assertThrows(
    () =>
      refitFrozenCandidates(creature, { kind: "bias", neuron: "output-0" }, [
        1,
      ]),
    ValidationError,
    "output-0",
  );
  assertEquals(err.reason, "OTHER");
  assertThrows(
    () =>
      refitFrozenCandidates(creature, { kind: "bias", neuron: "nope" }, [1]),
    ValidationError,
    "nope",
  );
  assertThrows(
    () =>
      refitFrozenCandidates(
        creature,
        { kind: "weight", from: "hidden-a", to: "output-0" },
        [1],
      ),
    ValidationError,
    "not frozen",
  );
  assertThrows(
    () =>
      refitFrozenCandidates(
        creature,
        { kind: "weight", from: "input-9", to: "hidden-a" },
        [1],
      ),
    ValidationError,
    "input-9",
  );
  assertThrows(
    () =>
      refitFrozenCandidates(
        creature,
        { kind: "bias", neuron: "hidden-a" },
        5 as unknown as number[],
      ),
    ValidationError,
  );
  // control: the same target made legal is accepted
  creature.setNeuronFrozen(creature.neurons.length - 1, true);
  const ok = refitFrozenCandidates(
    creature,
    { kind: "bias", neuron: "output-0" },
    [1],
  );
  assert(ok[0].accepted);
});

Deno.test("refitFrozenCandidates - ambiguous weight target is refused", async () => {
  await initWasmForTests();
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "gate", bias: 0, squash: "IF" },
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "gate", weight: 1, type: "condition" },
      { fromUUID: "input-1", toUUID: "gate", weight: 0.5, type: "positive" },
      { fromUUID: "input-1", toUUID: "gate", weight: 0.25, type: "negative" },
      { fromUUID: "gate", toUUID: "output-0", weight: 1 },
    ],
  } as CreatureExport);
  const gate = creature.neurons.findIndex((n) => n.uuid === "gate");
  creature.setSynapseFrozen(1, gate, true);
  assertThrows(
    () =>
      refitFrozenCandidates(
        creature,
        { kind: "weight", from: "input-1", to: "gate" },
        [1],
      ),
    ValidationError,
    "ambiguous",
  );
  const ok = refitFrozenCandidates(
    creature,
    { kind: "weight", from: "input-1", to: "gate", type: "positive" },
    [2],
  );
  assert(ok[0].accepted);
});

Deno.test("refitFrozenCandidates - empty and rejected value lists still validate the target", async () => {
  await initWasmForTests();
  const creature = makeFrozen();
  const before = creature.exportJSON();
  const target = { kind: "bias", neuron: "hidden-a" } as const;
  assertEquals(refitFrozenCandidates(creature, target, []), []);
  const rejected = refitFrozenCandidates(creature, target, [NaN, Infinity]);
  assertEquals(rejected.map((c) => c.accepted), [false, false]);
  for (const result of rejected) {
    assert(!result.accepted);
    assertEquals(result.reason, "value is not a finite number");
  }
  for (const values of [[], [NaN, Infinity]]) {
    assertThrows(
      () =>
        refitFrozenCandidates(
          creature,
          { kind: "bias", neuron: "missing" },
          values,
        ),
      ValidationError,
      "no neuron carries that uuid",
    );
    assertThrows(
      () =>
        refitFrozenCandidates(
          creature,
          { kind: "bias", neuron: "output-0" },
          values,
        ),
      ValidationError,
      "not frozen",
    );
  }
  assertEquals(creature.exportJSON(), before);
});

Deno.test("refitFrozenCandidates - candidates retain metadata and are independent of each other and the source", async () => {
  await initWasmForTests();
  const json = JSON.parse(
    await Deno.readTextFile(
      new URL("../fixtures/golden/creature-metadata.json", import.meta.url),
    ),
  ) as CreatureExport;
  const creature = Creature.fromJSON(json);
  const hidden = creature.neurons.findIndex((n) => n.type === "hidden");
  const uuid = creature.neurons[hidden].uuid;
  assert(uuid, "the golden fixture has a hidden-neuron UUID");
  creature.setNeuronFrozen(hidden, true);
  creature.setSynapseFrozen(0, hidden, true);
  const before = structuredClone(creature.exportJSON());
  for (
    const target of [
      { kind: "bias", neuron: uuid } as const,
      { kind: "weight", from: "input-0", to: uuid } as const,
    ]
  ) {
    const candidates = refitFrozenCandidates(creature, target, [0.5, -0.75]);
    for (const [i, candidate] of candidates.entries()) {
      assert(candidate.accepted);
      const expected = structuredClone(before);
      if (target.kind === "bias") {
        expected.neurons.find((n) => n.uuid === uuid)!.bias = [0.5, -0.75][i];
      } else {
        expected.synapses.find((s) =>
          s.fromUUID === "input-0" && s.toUUID === uuid
        )!.weight = [0.5, -0.75][i];
      }
      assertEquals(candidate.creature.exportJSON(), expected);
    }
    const [first, second] = candidates;
    assert(first.accepted && second.accepted);
    const secondBefore = structuredClone(second.creature.exportJSON());
    first.creature.tags![0].value = "changed candidate";
    first.creature.memetic!.score = -1;
    assertEquals(second.creature.exportJSON(), secondBefore);
    assertEquals(creature.exportJSON(), before);
  }
});
