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
  type?: SynapseTrace["type"],
): SynapseTrace {
  return { fromUUID, toUUID, weight: 0.5, type, trace: new SynapseState() };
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

/** The trace synapses `alignTrace` keeps. */
function alignedSynapses(
  synapses: SynapseTrace[],
  creature: CreatureExport,
): SynapseTrace[] {
  const trace: CreatureTrace = {
    input: 0,
    output: 0,
    neurons: [],
    synapses,
  };
  return alignTrace(creature, trace).synapses;
}

Deno.test("TrainingTeardown - alignTrace keeps a role the cleaned creature still carries", () => {
  const kept = alignedSynapses(
    [traceSynapse("a", "gate", "positive")],
    cleaned(["a->gate", "positive"], ["a->gate", "negative"]),
  );

  assertEquals(kept.length, 1);
  assertEquals(kept[0].type, "positive");
});

Deno.test("TrainingTeardown - alignTrace syncs a role that changed rather than dropping it", () => {
  // An `IF` downgraded to `IDENTITY` strips the branch roles from the
  // creature, but the trace was captured before that and still names them.
  // Dropping the row would leave its source neuron with no outward synapse.
  const kept = alignedSynapses(
    [traceSynapse("a", "gate", "positive")],
    cleaned(["a->gate"]),
  );

  assertEquals(kept.length, 1);
  assertEquals(kept[0].type, undefined);
  assert(!("type" in kept[0]), "the untyped role must not carry a type key");
});

Deno.test("TrainingTeardown - alignTrace coalesces rows the role strip merged", () => {
  // Both roles fed one `IF`; the downgrade sums them into a single synapse,
  // so the trace must not end up with a duplicate pair.
  const kept = alignedSynapses(
    [
      traceSynapse("a", "gate", "positive"),
      traceSynapse("a", "gate", "negative"),
    ],
    cleaned(["a->gate"]),
  );

  assertEquals(kept.length, 1);
  assertEquals(kept[0].type, undefined);
});

Deno.test("TrainingTeardown - alignTrace drops synapses the clean-up removed", () => {
  const kept = alignedSynapses(
    [
      // The pair is gone entirely.
      traceSynapse("a", "gate", "positive"),
      // The pair survives with several roles, but not this one.
      traceSynapse("b", "gate", "condition"),
      // No wire endpoints — nothing to match on.
      { weight: 0.5, trace: new SynapseState() },
    ],
    cleaned(["b->gate", "positive"], ["b->gate", "negative"]),
  );

  assertEquals(kept.length, 0);
});
