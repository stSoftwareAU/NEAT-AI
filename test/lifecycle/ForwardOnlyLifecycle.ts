/**
 * Integration tests verifying forward-only validity through mutation and
 * serialisation round-trips: no creature ever gains a backward synapse or
 * triggers the "Stripping recurrent synapse" warning. The same for creatures
 * that also breed is tested in the `neat-ai` crate (`evolve::breed`).
 *
 * @see https://github.com/stSoftwareAU/NEAT-AI/issues/2192
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { creatureValidate } from "@architecture/CreatureValidate.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { mutate } from "../mutate/_turns.ts";
import { getLogger } from "@utils/Logger.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

/** Forward-only mutations (structural + weight/bias/squash). */
/**
 * Assert that every synapse in the creature goes strictly forward
 * (from < to) and that structural validation passes with forwardOnly.
 */
function assertForwardOnly(creature: Creature, context: string): void {
  for (let i = 0; i < creature.synapses.length; i++) {
    const s = creature.synapses[i];
    assert(
      s.from < s.to,
      `${context}: synapse ${i} violates forward-only (from=${s.from}, to=${s.to})`,
    );
  }
  creature.validate({ forwardOnly: true });
  creatureValidate(creature);
}

// ---------------------------------------------------------------------------
// 3. Serialisation round-trip test
// ---------------------------------------------------------------------------
Deno.test("Forward-only lifecycle: serialisation round-trip preserves topology", async () => {
  await initWasmForTests();

  const rngBefore = getRandomNumberGenerator();
  setRandomNumberGenerator(createSeededRng(20250409));
  try {
    const creature = new Creature(3, 2, {
      layers: [{ count: 5 }, { count: 3 }],
    });

    // Add structural complexity.
    for (let i = 0; i < 8; i++) {
      mutate(creature, "ADD_NODE", "ADD_CONN");
    }
    assertForwardOnly(creature, "before serialisation");

    // Intercept logger to detect stripping warnings.
    const logger = getLogger();
    const originalError = logger.error.bind(logger);
    const warnings: string[] = [];
    logger.error = (...args: unknown[]) => {
      const msg = args.map(String).join(" ");
      warnings.push(msg);
      originalError(...args);
    };

    try {
      const json = creature.exportJSON();
      assertEquals(json.forwardOnly, true);

      // Round-trip through JSON serialisation.
      const restored = Creature.fromJSON(json);

      // Check no stripping warnings were emitted.
      const strippingWarnings = warnings.filter((w) =>
        w.includes("Stripping recurrent synapse")
      );
      assertEquals(
        strippingWarnings.length,
        0,
        `Stripping warnings emitted during deserialisation: ${
          strippingWarnings.join("; ")
        }`,
      );

      // Validate restored creature.
      assertForwardOnly(restored, "after deserialisation");
      assertEquals(restored.forwardOnly, true);

      // Verify neuron and synapse counts match.
      assertEquals(
        restored.neurons.length,
        creature.neurons.length,
        "Neuron count changed after round-trip",
      );
      assertEquals(
        restored.synapses.length,
        creature.synapses.length,
        "Synapse count changed after round-trip (possible stripping)",
      );
    } finally {
      logger.error = originalError;
    }
  } finally {
    setRandomNumberGenerator(rngBefore);
  }
});
