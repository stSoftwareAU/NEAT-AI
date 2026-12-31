/**
 * Issue #2669: a creature whose network WASM refuses to load is of no use, and the
 * run goes on without it. An error that isn't about the creature reaches the caller.
 */

import { assertEquals, assertRejects } from "@std/assert";
import { Creature } from "@creature";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import { EpisodeScorer } from "@creature/EpisodeScorer.ts";
import { WasmError } from "@errors/WasmError.ts";
import { ActivationError } from "@errors/ActivationError.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

// ---------------------------------------------------------------------------
// Minimal adapter — single input, single output, one step then terminate.
// The body never runs because the creature traps on the very first activate.
// ---------------------------------------------------------------------------

class TrivialAdapter extends EpisodeAdapter<{ step: number }, number> {
  override reset(
    _rngSeed: number,
  ): { observation: Float32Array; state: { step: number } } {
    return { observation: new Float32Array([0]), state: { step: 0 } };
  }

  override step(
    state: { step: number },
    _action: number,
  ): StepResult<Float32Array> & { state: { step: number } } {
    const next = { step: state.step + 1 };
    return {
      observation: new Float32Array([next.step]),
      reward: 1,
      terminated: next.step >= 3,
      truncated: false,
      state: next,
    };
  }

  override get observationLength(): number {
    return 1;
  }

  override decodeAction(_creatureOutput: Float32Array): number {
    return 0;
  }
}

/** The error of a creature whose activation throws `error`. */
async function scoreOf(error: Error): Promise<number | null> {
  const creature = new Creature(1, 1, { layers: [{ count: 2 }] });
  creature.activate = () => {
    throw error;
  };
  const scorer = new EpisodeScorer({ adapter: new TrivialAdapter() });
  const scores = await scorer.score(1, [1, 2, 3], [creature]);
  assertEquals(scores?.length, 1);
  assertEquals(scores![0].episodes, 3);
  return scores![0].error;
}

Deno.test("a creature that WASM cannot load is of no use", async () => {
  const error = new WasmError("cannot compile", "ACTIVATION_FAILED");
  assertEquals(await scoreOf(error), null);
});

Deno.test("a creature whose answers are not finite is of no use", async () => {
  const error = new ActivationError(
    "non-finite result from RELU",
    "NON_FINITE_RESULT",
    "RELU",
    Number.NaN,
  );
  assertEquals(await scoreOf(error), null);
});

Deno.test("any other error reaches the caller", async () => {
  await assertRejects(
    () => scoreOf(new TypeError("unexpected bug")),
    TypeError,
    "unexpected bug",
  );
});
