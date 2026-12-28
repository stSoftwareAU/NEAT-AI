/**
 * Issue #4260: AddConnection must choose a legal non-frozen target rather than
 * draw a frozen neuron and give up, so `randomConnectMissing` still connects
 * every missing input on a creature whose hidden layer is frozen.
 *
 * The frozen expectation is built here from `exportJSON()`, independently of
 * the production checker.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { randomConnectMissing } from "@reconstruct/ConnectMissing.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import {
  createSeededRng,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

const RUNS = 100;

/** Four inputs; `input-2` and `input-3` have no outward synapse. */
function frozenHiddenJSON(): CreatureExport {
  const creature = Creature.fromJSON({
    input: 4,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "LOGISTIC", bias: 0.1 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0.2 },
      { type: "hidden", uuid: "h3", squash: "LOGISTIC", bias: 0.3 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h2", weight: 0.4 },
      { fromUUID: "h1", toUUID: "h3", weight: 0.6 },
      { fromUUID: "h2", toUUID: "h3", weight: 0.7 },
      { fromUUID: "h3", toUUID: "output-0", weight: 0.8 },
      { fromUUID: "h1", toUUID: "output-1", weight: 0.1 },
    ],
  });
  creature.freezeHiddenLayers();
  return creature.exportJSON();
}

/** Each frozen neuron's shape and sorted inward sources, and frozen weights. */
function frozenFingerprint(json: CreatureExport): string {
  const frozen = new Set(
    json.neurons.filter((n) => n.frozen).map((n) => n.uuid as string),
  );
  const inward = new Map<string, string[]>();
  for (const uuid of frozen) inward.set(uuid, []);
  const synapses: string[] = [];
  for (const s of json.synapses) {
    inward.get(s.toUUID ?? "")?.push(`${s.fromUUID}|${s.type ?? "none"}`);
    if (s.frozen) synapses.push(`${s.fromUUID}>${s.toUUID}=${s.weight}`);
  }
  const neurons = json.neurons
    .filter((n) => n.frozen)
    .map((n) =>
      JSON.stringify([
        n.uuid,
        n.type,
        n.bias,
        n.squash,
        inward.get(n.uuid as string)!.sort(),
      ])
    );
  return JSON.stringify([neurons.sort(), synapses.sort()]);
}

Deno.test("randomConnectMissing connects every missing input to a non-frozen neuron when the hidden layer is frozen", () => {
  setRandomNumberGenerator(createSeededRng(42600));
  const json = frozenHiddenJSON();
  const frozen = new Set(
    json.neurons.filter((n) => n.frozen).map((n) => n.uuid as string),
  );
  assertEquals(frozen.size, 3, "fixture: h1, h2 and h3 are frozen");
  const expected = frozenFingerprint(json);

  for (let run = 0; run < RUNS; run++) {
    const result = randomConnectMissing(Creature.fromJSON(json)).exportJSON();
    for (const input of ["input-2", "input-3"]) {
      const outward = result.synapses.filter((s) => s.fromUUID === input);
      assert(outward.length > 0, `run ${run}: ${input} is still unconnected`);
      for (const s of outward) {
        assert(
          !frozen.has(s.toUUID as string),
          `run ${run}: ${input} landed on frozen ${s.toUUID}`,
        );
      }
    }
    assertEquals(
      frozenFingerprint(result),
      expected,
      `run ${run}: frozen parts moved`,
    );
  }
});

Deno.test("AddConnection reports a change whenever a non-frozen target is open", () => {
  setRandomNumberGenerator(createSeededRng(42601));
  const json = frozenHiddenJSON();
  const expected = frozenFingerprint(json);

  for (let run = 0; run < RUNS; run++) {
    const creature = Creature.fromJSON(json);
    assert(
      takeMutationTurn(creature, [{ operator: "ADD_CONN" }]).changed,
      `run ${run}: no change`,
    );
    assertEquals(frozenFingerprint(creature.exportJSON()), expected);
  }
});
