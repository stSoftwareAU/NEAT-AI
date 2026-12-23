/**
 * Issue #4268: an accepted fine-tune candidate may not carry an untouched
 * alignment probe as an exact-zero edge.
 *
 * `addMissingSynapses` copies the previous fittest's synapses into the tuned
 * copy at weight zero so the quantum diff lines up. The optimiser sees those
 * probes exactly as before (they stay trainable), but when a candidate is
 * accepted the probes still at zero are temporary scaffolding and are handed
 * to core's exact-zero finalisation. The last-inbound guard, which `fix()`
 * applies without knowing the edges are temporary, must not keep them. The
 * candidate's `memetic` generation and ancestry are kept.
 */

import { assert, assertEquals, assertFalse } from "@std/assert";
import { Creature } from "@creature";
import { fineTuneImprovementCooperatively } from "@blackbox/FineTune.ts";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import { initWasmForTests } from "../_initWasm.ts";

/**
 * The previous fittest holds an alignment edge into the output that the
 * fittest does not. `addMissingSynapses` copies it into the tuned copy at
 * weight zero; the output has no other inbound, so only a caller-marked probe
 * may remove it.
 */
function previousFittest(): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 0 },
    ],
  });
}

/** The fittest: no inbound edge to the output, and a moving output bias. */
function fittest(): Creature {
  const creature = Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.25 },
    ],
    synapses: [],
  });
  creature.memetic = {
    generation: 2,
    score: 0.1,
    biases: {},
    weights: {},
  } satisfies MemeticInterface;
  return creature;
}

Deno.test("Issue #4268: an accepted fine-tune candidate keeps no exact-zero alignment probe", async () => {
  await initWasmForTests();
  const previous = previousFittest();
  const fittestCreature = fittest();
  previous.score = 0.1;
  fittestCreature.score = 0.2;

  const fineTuned = await fineTuneImprovementCooperatively(
    undefined,
    fittestCreature,
    previous,
    false,
    4,
  );

  assert(fineTuned.length > 0, "expected at least one accepted candidate");
  for (const candidate of fineTuned) {
    assertFalse(
      candidate.synapses.some((synapse) =>
        Object.is(synapse.weight, -0) ||
        synapse.weight === 0
      ),
      "an untouched alignment probe must not survive acceptance",
    );
  }
});

Deno.test("Issue #4268: fine-tune acceptance keeps the memetic generation and ancestry", async () => {
  await initWasmForTests();
  const previous = previousFittest();
  const fittestCreature = fittest();
  previous.score = 0.1;
  fittestCreature.score = 0.2;

  const fineTuned = await fineTuneImprovementCooperatively(
    undefined,
    fittestCreature,
    previous,
    false,
    4,
  );

  assert(fineTuned.length > 0, "expected at least one accepted candidate");
  for (const candidate of fineTuned) {
    const memetic = candidate.memetic;
    assert(memetic !== undefined, "the memetic record is kept");
    assertEquals(
      memetic.generation,
      3,
      "fine-tuning advances the generation once",
    );
    assertEquals(
      memetic.ancestry?.length ?? 0,
      1,
      "the previous memetic state stays in the ancestry",
    );
    assertEquals(
      memetic.ancestry?.[0].generation,
      2,
      "the ancestry snapshot is the pre-tune generation",
    );
  }
});
