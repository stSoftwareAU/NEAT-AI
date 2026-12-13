/**
 * Issue #4267: CRISPR `cleaveDNA` finalises exact-zero edges.
 *
 * The base creature carries an exact-zero edge; the DNA appends an unrelated
 * synapse. `cleaveDNA` must finalise the cleaved creature after the DNA is
 * applied and before validation and the compile gate, so its result carries no
 * `0` / `-0` weight while still applying the DNA.
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { CRISPR } from "@reconstruct/CRISPR.ts";
import { makeExactZeroEdgeCreature } from "../fixtures/SimpleCreatures.ts";
import { initWasmForTests } from "../_initWasm.ts";

function neuronUuids(creature: CreatureExport): string[] {
  return creature.neurons
    .map((neuron) => neuron.uuid)
    .filter((uuid): uuid is string => typeof uuid === "string")
    .sort();
}

Deno.test(
  "CRISPR.cleaveDNA finalises the exact-zero edge carried by the base creature",
  async () => {
    await initWasmForTests();
    const base = makeExactZeroEdgeCreature();
    assert(
      base.synapses.some((synapse) => synapse.weight === 0),
      "fixture must carry an exact-zero edge",
    );
    const baseNeuronUuids = neuronUuids(base.exportJSON());

    const dna = {
      id: "issue-4267-crispr",
      mode: "append" as const,
      synapses: [
        { fromUUID: "input-1", toUUID: "output-0", weight: 0.3 },
      ],
    };

    const cleaved = new CRISPR(base).cleaveDNA(dna);
    cleaved.validate({ forwardOnly: true });

    const exported = cleaved.exportJSON();
    const added = exported.synapses.find((synapse) =>
      synapse.fromUUID === "input-1" && synapse.toUUID === "output-0"
    );
    assert(added, "the DNA synapse must be applied");
    assertEquals(added.weight, 0.3, "the DNA weight must survive finalisation");

    const survivorWeights = exported.synapses.map((synapse) => synapse.weight);
    assert(
      !survivorWeights.some((weight) => weight === 0),
      `no 0/-0 weight may survive cleaveDNA; got ${survivorWeights.join(", ")}`,
    );
    assertEquals(
      neuronUuids(exported),
      baseNeuronUuids,
      "finalisation must not change any neuron UUID",
    );
    CreatureUtil.makeUUID(cleaved);
  },
);
