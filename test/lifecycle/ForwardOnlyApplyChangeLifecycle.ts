/**
 * A plan of discovery's keeps a forward-only creature forward-only (Issue
 * #2515), also when one of its steps would lead backward. That combining changes
 * does so too is tested with the Rust that combines them.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CoordinatedStructuralCandidate } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { coordinate } from "../discovery/_oneChange.ts";

/** Build a small forward-only creature: 2 input → 1 hidden → 1 output. */
async function makeForwardOnlyBase(): Promise<Creature> {
  await initWasmForTests();
  const c = new Creature(2, 1, { layers: [{ count: 1 }] });
  assertEquals(c.forwardOnly, true);
  c.validate({ forwardOnly: true });
  CreatureUtil.makeUUID(c);
  return c;
}

/** Assert every synapse is forward (from < to) on a runtime creature. */
function assertForwardOnly(creature: Creature, context: string): void {
  assertEquals(
    creature.forwardOnly,
    true,
    `${context}: forwardOnly flag should remain true`,
  );
  for (let i = 0; i < creature.synapses.length; i++) {
    const s = creature.synapses[i];
    assert(
      s.from < s.to,
      `${context}: synapse[${i}] violates forward-only ` +
        `(from=${s.from}, to=${s.to})`,
    );
  }
}

Deno.test("Lifecycle apply: coordinated-structural preserves forward-only", async () => {
  const base = await makeForwardOnlyBase();
  const hiddenUuid = base.neurons.find((n) => n.type === "hidden")!.uuid!;
  const outputUuid = base.neurons.find((n) => n.type === "output")!.uuid!;

  // Coordinated op: change the squash of the hidden neuron only.
  const result = coordinate(
    base,
    {
      operations: [
        { type: "changeSquash", neuronUuid: hiddenUuid, squash: "TANH" },
      ],
    } as CoordinatedStructuralCandidate,
  );
  assertForwardOnly(result, "coordinated-structural changeSquash");
  // Sanity: hidden squash actually changed.
  const newHidden = result.neurons.find((n) => n.uuid === hiddenUuid)!;
  assertEquals(newHidden.squash, "TANH");
  // Output still present.
  assert(
    result.neurons.find((n) => n.uuid === outputUuid),
    "output neuron should still be present",
  );
});

Deno.test("Lifecycle apply: coordinated-structural filters back-edge addSynapse", async () => {
  const base = await makeForwardOnlyBase();
  const hiddenUuid = base.neurons.find((n) => n.type === "hidden")!.uuid!;
  const outputUuid = base.neurons.find((n) => n.type === "output")!.uuid!;

  // Attempt to add a backward synapse output → hidden. The combiner
  // must reject this rather than corrupt the forward-only invariant.
  const result = coordinate(
    base,
    {
      operations: [
        {
          type: "addSynapse",
          fromNeuronUuid: outputUuid,
          toNeuronUuid: hiddenUuid,
          weight: 0.1,
        },
      ],
    } as CoordinatedStructuralCandidate,
  );
  assertForwardOnly(result, "coordinated-structural backward filter");
});
