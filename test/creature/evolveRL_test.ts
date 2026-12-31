/**
 * What the TypeScript side of `Creature.evolveRL()` adds to a run in Rust (Issue
 * #2628): how a run is interrupted, what it passes on and which adapter it refuses.
 *
 * How creatures learn by playing is tested in `neat-ai/tests/episodes.rs`, and
 * `RecordedEpisodes_test.ts` plays a recorded run with a simulator in TypeScript.
 */

import { assert } from "@std/assert";
import { Creature } from "@creature";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

/**
 * Trivial single-tick adapter where the network must produce an output close
 * to `target`. Reward = `-|action - target|` so a perfect output gives
 * `reward = 0` (which the default mapping flattens to `error = 0`).
 */
class TargetAdapter extends EpisodeAdapter<null, number> {
  constructor(private readonly target: number) {
    super();
  }
  override reset(_seed: number): { observation: Float32Array; state: null } {
    return { observation: new Float32Array([1.0]), state: null };
  }
  override step(
    _state: null,
    action: number,
  ): StepResult<Float32Array> & { state: null } {
    return {
      observation: new Float32Array([0]),
      reward: -Math.abs(action - this.target),
      terminated: true,
      truncated: false,
      state: null,
    };
  }
  override get observationLength(): number {
    return 1;
  }
  override decodeAction(creatureOutput: Float32Array): number {
    return creatureOutput[0];
  }
  override maxSteps(): number {
    return 1;
  }
}

Deno.test("evolveRL: abort signal interrupts the run", async () => {
  const creature = new Creature(1, 1);
  const adapter = new TargetAdapter(99);
  const controller = new AbortController();

  // Schedule an abort after the first generation has had time to start.
  // Using AbortSignal instead of Deno.kill(Deno.pid, "SIGTERM") because
  // sending an actual OS signal from a worker thread propagates to the main
  // Deno process and aborts the entire test runner.
  const interrupt = setTimeout(() => controller.abort(), 50);

  try {
    const result = await creature.evolveRL(adapter, {
      iterations: 1_000_000,
      populationSize: 4,
      targetError: 0,
      seed: 9,
      threads: 1,
      episodesPerCreature: 1,
      signal: controller.signal,
    });
    assert(result.generation >= 1);
  } finally {
    clearTimeout(interrupt);
  }
});

Deno.test("evolveRL: passes on the events of the run, and no milestones unless asked", async () => {
  const creature = new Creature(1, 1);
  const adapter = new TargetAdapter(99);
  const kinds: string[] = [];
  const result = await creature.evolveRL(adapter, {
    iterations: 3,
    populationSize: 5,
    targetError: 0,
    seed: 3,
    threads: 1,
    episodesPerCreature: 1,
    onTrainingEvent: (event) => {
      kinds.push(event.kind);
    },
  });
  assert(
    kinds.includes("generation_complete"),
    `Expected generation_complete in ${JSON.stringify(kinds)}`,
  );
  assert(!kinds.includes("evolverl_milestone"));
  assert(!Object.hasOwn(result, "milestones"));
});

Deno.test("evolveRL: rejects creature whose input does not match adapter", async () => {
  const creature = new Creature(2, 1);
  const adapter = new TargetAdapter(0);
  let threw = false;
  try {
    await creature.evolveRL(adapter, {
      iterations: 1,
      populationSize: 4,
      threads: 1,
      episodesPerCreature: 1,
    });
  } catch (err) {
    threw = true;
    assert(err instanceof Error);
    assert(/observationLength/.test(err.message));
  }
  assert(threw, "Expected I/O mismatch error");
});
