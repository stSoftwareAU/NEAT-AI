/**
 * The episodes and the run in `test/fixtures/evolution/episodes/walk.json`, played with
 * a simulator in TypeScript. `neat-ai/tests/episodes.rs` plays them with one in Rust.
 */

import { assertAlmostEquals, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import { runEpisode } from "@creature/EpisodeRunner.ts";
import type { EpisodeTrialsEvent } from "@creature/EpisodeTrials.ts";
import walk from "../fixtures/evolution/episodes/walk.json" with {
  type: "json",
};
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

interface Place {
  readonly x: number;
  readonly drift: number;
}

/** A walker on a line has to reach 0, and something pushes it away. */
class Walk extends EpisodeAdapter<Place, number> {
  override get observationLength(): number {
    return 2;
  }

  override maxSteps(): number {
    return 40;
  }

  override reset(seed: number) {
    const mixed = Math.imul(seed, 2654435761) >>> 0;
    const state = {
      x: (mixed >>> 16) / 32768 - 1,
      drift: ((mixed & 0xffff) / 65536 - 0.5) * 0.1,
    };
    return { observation: this.#see(state), state };
  }

  override decodeAction([push]: Float32Array): number {
    return Math.max(-1, Math.min(1, push));
  }

  override step(
    { x, drift }: Place,
    push: number,
  ): StepResult<Float32Array> & { state: Place } {
    const state = { x: x + (push * 0.2 + drift), drift };
    return {
      observation: this.#see(state),
      reward: -Math.abs(state.x),
      terminated: Math.abs(state.x) < 0.02,
      truncated: false,
      state,
    };
  }

  #see({ x, drift }: Place): Float32Array {
    return new Float32Array([x, drift * 10]);
  }
}

for (const { name, creature, episodes } of walk.episodes) {
  Deno.test(`a creature that ${name} plays the recorded episodes`, async () => {
    // It plays one after the other, and takes nothing along that it remembers.
    const player = Creature.fromJSON(creature as CreatureExport);
    const played = [];
    for (const { seed } of episodes) {
      // deno-lint-ignore no-await-in-loop
      const episode = await runEpisode(new Walk(), player, seed);
      const { returnValue: reward, steps, terminated } = episode;
      played.push({ seed, reward, steps, terminated });
    }
    assertEquals(played, episodes);
  });
}

Deno.test("a run of episodes goes as it was recorded", async () => {
  const { options, creature, trials, milestones, outcome } = walk.run;
  const best = Creature.fromJSON(creature as CreatureExport);
  const told: EpisodeTrialsEvent[] = [];
  const result = await best.evolveRL(new Walk(), {
    ...options as NeatOptions,
    onEpisodeTrials: (event) => told.push(event),
  });

  const generations = new Set(trials.map(({ generation }) => generation));
  assertEquals(
    told.filter(({ generation }) => generations.has(generation)),
    trials,
  );
  assertEquals(
    result.milestones!.map(({ generationWallClockMs: _ms, ...rest }) => rest),
    milestones,
  );
  assertEquals(result.generation, outcome.generation);
  assertEquals(result.error, outcome.error);
  assertAlmostEquals(result.score, outcome.score, 1e-9);
});
