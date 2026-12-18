// Issue #4310: an XOR run started on the one-synapse network (error 0.25) used
// to stay there, because a converged population bred only clones and so never
// reached the mutation step.
import { assert } from "@std/assert";
import { Creature } from "@creature";
import { resetGlobalRandomNumberGeneratorForTesting } from "@utils/RandomNumberGenerator.ts";

const XOR = [
  { input: Float32Array.from([0, 0]), output: Float32Array.from([0]) },
  { input: Float32Array.from([0, 1]), output: Float32Array.from([1]) },
  { input: Float32Array.from([1, 0]), output: Float32Array.from([1]) },
  { input: Float32Array.from([1, 1]), output: Float32Array.from([0]) },
];

Deno.test({
  name: "an XOR run started on the one-synapse plateau escapes it",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    try {
      const creature = Creature.fromJSON({
        semanticVersion: "4.0.0",
        forwardOnly: true,
        input: 2,
        output: 1,
        neurons: [{
          type: "output",
          uuid: "output-0",
          bias: 0.5,
          squash: "IDENTITY",
        }],
        synapses: [{ weight: 0, fromUUID: "input-0", toUUID: "output-0" }],
      });
      const result = await creature.evolveDataSet(XOR, {
        seed: 1,
        populationSize: 100,
        targetError: 0.2,
        iterations: 300,
        threads: 1,
        discoverySampleRate: -1,
        trainPerGen: 0,
      });
      console.log("XOR plateau generations:", result.generation, "error", result.error);
      assert(
        result.error < 0.25,
        `still on the one-synapse plateau: error ${result.error}`,
      );
    } finally {
      resetGlobalRandomNumberGeneratorForTesting();
    }
  },
});
