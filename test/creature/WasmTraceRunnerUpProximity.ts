/**
 * Issue #3640: `Creature.activateAndTrace()` applies the runner-up proximity
 * rule (Issue #1874): a connection whose value sits close to the winner's is
 * marked `used` too, so compaction does not disconnect it.
 *
 * These tests exercise the creature-level path and assert on the resulting
 * synapse state, so they keep passing through any rewrite of how the trace data
 * gets back from WASM.
 */

import { assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { SparseConfig } from "@propagate/sparse/SparseConfig.ts";
import type { SynapseState } from "@propagate/SynapseState.ts";

const WINNER_INDEX = 0;
const RUNNER_UP_INDEX = 1;
const OUTPUT_INDEX = 2;

function twoInputExtremum(squashName: string): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: squashName, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  return creature;
}

/**
 * Trace one sample through the production path — `creature.activateAndTrace()`,
 * which is WASM — and return both synapse states.
 */
function traceViaCreature(
  squashName: string,
  input: number[],
): { winner: SynapseState; runnerUp: SynapseState; creature: Creature } {
  const creature = twoInputExtremum(squashName);
  const config = createBackPropagationConfig({
    disableRandomSamples: true,
  });
  const sparseConfig = new SparseConfig(creature.exportJSON(), config);

  creature.activateAndTrace(new Float32Array(input), false, sparseConfig);

  return {
    winner: creature.state.connection(WINNER_INDEX, OUTPUT_INDEX),
    runnerUp: creature.state.connection(RUNNER_UP_INDEX, OUTPUT_INDEX),
    creature,
  };
}

Deno.test("MAXIMUM: WASM trace marks a close runner-up as used (#3640)", () => {
  // Winner 1e-9 floors to a 2e-8 window; the runner-up sits 1e-10 away.
  const { winner, runnerUp } = traceViaCreature("MAXIMUM", [1e-9, 9e-10]);

  assertEquals(winner.used, true, "winning synapse must be used");
  assertEquals(runnerUp.used, true, "close runner-up must be marked used");
});

Deno.test("MINIMUM: WASM trace marks a close runner-up as used (#3640)", () => {
  const { winner, runnerUp } = traceViaCreature("MINIMUM", [-1e-9, -9e-10]);

  assertEquals(winner.used, true, "winning synapse must be used");
  assertEquals(runnerUp.used, true, "close runner-up must be marked used");
});

Deno.test("MAXIMUM: WASM trace leaves a distant runner-up unused (#3640)", () => {
  // Winner 1.0 gives a 0.2-wide window; a runner-up 0.5 away sits outside it.
  const { winner, runnerUp } = traceViaCreature("MAXIMUM", [1, 0.5]);

  assertEquals(winner.used, true, "winning synapse must be used");
  assertEquals(
    runnerUp.used ?? false,
    false,
    "distant runner-up must not be marked used",
  );
});

Deno.test("MINIMUM: WASM trace leaves a distant runner-up unused (#3640)", () => {
  const { winner, runnerUp } = traceViaCreature("MINIMUM", [-1, -0.5]);

  assertEquals(winner.used, true, "winning synapse must be used");
  assertEquals(
    runnerUp.used ?? false,
    false,
    "distant runner-up must not be marked used",
  );
});
