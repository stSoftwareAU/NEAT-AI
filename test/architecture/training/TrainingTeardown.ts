/**
 * Tests for the post-training teardown phase (Issue #2399).
 *
 * Exercises the pure helpers in isolation without running a full
 * training pipeline.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import {
  alignTrace,
  pruneSyntheticSynapses,
} from "@architecture/training/TrainingTeardown.ts";
import type { SynapseTrace } from "@architecture/SynapseInterfaces.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import { SynapseState } from "@propagate/SynapseState.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";

Deno.test("TrainingTeardown - pruneSyntheticSynapses is a no-op when there are no synthetic keys", () => {
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  const exportJson = exportJSONWithRuntimeIds(creature);
  const trace = creature.traceJSON();

  const result = pruneSyntheticSynapses(
    creature,
    trace,
    undefined,
    1e-7,
  );

  assertEquals(exportJSONWithRuntimeIds(creature), exportJson);
  assertEquals(result, trace);

  // Empty synthetic key set is also a no-op.
  const empty = pruneSyntheticSynapses(
    creature,
    trace,
    new Set<string>(),
    1e-7,
  );
  assertEquals(exportJSONWithRuntimeIds(creature), exportJson);
  assertEquals(empty, trace);
});

/**
 * Issue #3873: build a trace synapse; the trace state itself is irrelevant to
 * role alignment, so a fresh `SynapseState` stands in for the recorded one.
 */
function traceSynapse(
  fromUUID: string,
  toUUID: string,
  type: SynapseTrace["type"],
  weight: number,
): SynapseTrace {
  return { fromUUID, toUUID, weight, type, trace: new SynapseState() };
}

/** A cleaned creature holding the given synapses, for `alignTrace`. */
function cleaned(
  ...synapses: [string, SynapseTrace["type"]?][]
): CreatureExport {
  return {
    input: 0,
    output: 0,
    neurons: [],
    synapses: synapses.map(([pair, type]) => {
      const [fromUUID, toUUID] = pair.split("->");
      return { fromUUID, toUUID, weight: 0.5, type };
    }),
  };
}

Deno.test("TrainingTeardown - alignTrace applies the rows Rust keeps", () => {
  const dropped = traceSynapse("b", "gate", "condition", 0.1);
  const kept = traceSynapse("b", "gate", "positive", 0.2);
  const untyped = traceSynapse("a", "gate", "positive", 0.3);
  const trace: CreatureTrace = {
    input: 0,
    output: 0,
    neurons: [],
    synapses: [dropped, kept, untyped],
  };

  const { synapses } = alignTrace(
    cleaned(["a->gate"], ["b->gate", "positive"], ["b->gate", "negative"]),
    trace,
  );

  assertEquals(synapses.length, 2);
  assertEquals(synapses[0], {
    fromUUID: "b",
    toUUID: "gate",
    weight: 0.2,
    type: "positive",
    trace: new SynapseState(),
  });
  assert(
    !("type" in synapses[1]),
    "the untyped role must not carry a type key",
  );
  assertEquals(synapses[1].weight, 0.3);
  assertEquals(synapses[1].trace, new SynapseState());
  assertEquals(untyped.type, "positive");
});
