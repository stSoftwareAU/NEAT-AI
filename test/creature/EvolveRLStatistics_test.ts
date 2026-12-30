/**
 * Tests for the opt-in evolveRL milestone statistics surface
 * (Issue #2629, part of #2624).
 *
 * Covers:
 *
 * 1. `isMilestoneGeneration` predicate matches the schedule
 *    `1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, …` (geometric continuation
 *    by powers of ten beyond `1000`).
 * 2. Statistics off (default): no `evolverl_milestone` events fire over
 *    50 generations.
 * 3. Statistics on: events fire exactly at the milestone generations within
 *    50 generations (`1, 2, 5, 10, 20, 50`) and at no other generation.
 * 4. Payload shape: every field is present with the expected type and is
 *    consistent with the run.
 * 5. The returned `milestones` array length matches the count of emitted
 *    `evolverl_milestone` events.
 * 6. Issue #4350: `generationWallClockMs` stays non-negative when the
 *    wall clock steps backwards mid-generation, for scheduled and synthetic
 *    final milestones alike.
 */

import { assert, assertEquals } from "@std/assert";
import { stub } from "@std/testing/mock";
import { Creature } from "@creature";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import {
  isMilestoneGeneration,
  MilestoneRecorder,
} from "@creature/EvolveRLStatistics.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

// ---------------------------------------------------------------------------
// Adapter — minimal single-tick environment
// ---------------------------------------------------------------------------

/**
 * Trivial single-tick adapter. Reward is the constant `-1` so episodes always
 * terminate after one `step()` and `defaultRewardToError` produces a stable,
 * strictly positive error — the iterations cap is the only stop condition we
 * need to worry about.
 */
class SingleTickAdapter extends EpisodeAdapter<null, number> {
  override reset(_seed: number): { observation: Float32Array; state: null } {
    return { observation: new Float32Array([0.5]), state: null };
  }
  override step(
    _state: null,
    _action: number,
  ): StepResult<Float32Array> & { state: null } {
    return {
      observation: new Float32Array([0]),
      reward: -1,
      terminated: true,
      truncated: false,
      state: null,
    };
  }
  override get observationLength(): number {
    return 1;
  }
  override decodeAction(_creatureOutput: Float32Array): number {
    return 0;
  }
  override maxSteps(): number {
    return 1;
  }
}

// ---------------------------------------------------------------------------
// 1. Predicate — milestone schedule
// ---------------------------------------------------------------------------

Deno.test("EvolveRLStatistics: isMilestoneGeneration matches the schedule", () => {
  // True — every value in the explicit schedule.
  assertEquals(isMilestoneGeneration(1), true);
  assertEquals(isMilestoneGeneration(2), true);
  assertEquals(isMilestoneGeneration(5), true);
  assertEquals(isMilestoneGeneration(10), true);
  assertEquals(isMilestoneGeneration(20), true);
  assertEquals(isMilestoneGeneration(50), true);
  assertEquals(isMilestoneGeneration(100), true);
  assertEquals(isMilestoneGeneration(200), true);
  assertEquals(isMilestoneGeneration(500), true);
  assertEquals(isMilestoneGeneration(1000), true);

  // False — non-milestone neighbours.
  assertEquals(isMilestoneGeneration(3), false);
  assertEquals(isMilestoneGeneration(4), false);
  assertEquals(isMilestoneGeneration(6), false);
  assertEquals(isMilestoneGeneration(11), false);
  assertEquals(isMilestoneGeneration(99), false);
  assertEquals(isMilestoneGeneration(150), false);

  // Beyond 1000 the schedule sparsifies to powers of ten — 2_000 / 5_000
  // are deliberately excluded so the cadence is one milestone per decade.
  assertEquals(isMilestoneGeneration(2000), false);
  assertEquals(isMilestoneGeneration(5000), false);
  assertEquals(isMilestoneGeneration(10_000), true);
  assertEquals(isMilestoneGeneration(100_000), true);
  assertEquals(isMilestoneGeneration(20_000), false);

  // Invalid inputs reject without throwing.
  assertEquals(isMilestoneGeneration(0), false);
  assertEquals(isMilestoneGeneration(-1), false);
  assertEquals(isMilestoneGeneration(1.5), false);
  assertEquals(isMilestoneGeneration(Number.NaN), false);
  assertEquals(isMilestoneGeneration(Number.POSITIVE_INFINITY), false);
});

// ---------------------------------------------------------------------------
// 2. Statistics off (default) — no milestone events fire
// ---------------------------------------------------------------------------

Deno.test("EvolveRLStatistics: default off — no milestone events over 50 generations", async () => {
  const creature = new Creature(1, 1);
  const adapter = new SingleTickAdapter();
  const events: TrainingEvent[] = [];

  const result = await creature.evolveRL(adapter, {
    iterations: 50,
    populationSize: 4,
    targetError: 0,
    seed: 1,
    threads: 1,
    episodesPerCreature: 1,
    onTrainingEvent: (event) => events.push(event),
  });

  // The run must complete the cap (reward = -1 means error never reaches 0).
  assertEquals(result.generation, 50);

  // Zero milestone events when statistics are off.
  const milestoneEvents = events.filter((e) => e.kind === "evolverl_milestone");
  assertEquals(milestoneEvents.length, 0);

  // The return payload must NOT carry the milestones field when stats off,
  // preserving the #2628 return shape.
  assertEquals(
    Object.prototype.hasOwnProperty.call(result, "milestones"),
    false,
  );
});

// ---------------------------------------------------------------------------
// 3 + 4 + 5. Statistics on — events fire only at milestones, payload is
// well-formed, and the returned `milestones` array matches the events.
// ---------------------------------------------------------------------------

Deno.test("EvolveRLStatistics: on — events at exactly 1, 2, 5, 10, 20, 50 over 50 generations", async () => {
  const creature = new Creature(1, 1);
  const adapter = new SingleTickAdapter();
  const milestoneEvents: Extract<
    TrainingEvent,
    { kind: "evolverl_milestone" }
  >[] = [];

  const result = await creature.evolveRL(adapter, {
    iterations: 50,
    populationSize: 4,
    targetError: 0,
    seed: 1,
    threads: 1,
    episodesPerCreature: 1,
    statistics: true,
    onTrainingEvent: (event) => {
      if (event.kind === "evolverl_milestone") milestoneEvents.push(event);
    },
  });

  // Run completes all 50 generations.
  assertEquals(result.generation, 50);

  // Events fire exactly at the schedule entries that fall inside [1, 50].
  assertEquals(
    milestoneEvents.map((e) => e.generation),
    [1, 2, 5, 10, 20, 50],
  );

  // ----- 4. Payload shape -----
  for (const event of milestoneEvents) {
    assertEquals(typeof event.generation, "number");
    assertEquals(Number.isInteger(event.generation), true);
    assertEquals(typeof event.bestScore, "number");
    assertEquals(typeof event.bestNeurons, "number");
    assertEquals(typeof event.bestSynapses, "number");
    assertEquals(typeof event.meanEpisodeSteps, "number");
    assertEquals(typeof event.generationWallClockMs, "number");

    // Topology counts are positive integers — the trivial network has at
    // least 1 input + 1 output neuron.
    assert(
      event.bestNeurons >= 2,
      `bestNeurons too small: ${event.bestNeurons}`,
    );
    assert(event.bestSynapses >= 0);

    // The single-tick adapter terminates after exactly 1 step, so the mean
    // steps across the generation must equal 1.
    assertEquals(event.meanEpisodeSteps, 1);

    // Wall-clock time is non-negative and finite.
    assert(Number.isFinite(event.generationWallClockMs));
    assert(event.generationWallClockMs >= 0);

    // bestScore is finite (the run never produced NaN/Infinity rewards).
    assert(Number.isFinite(event.bestScore));
  }

  // ----- 5. Returned `milestones` array matches emitted events -----
  assert(result.milestones !== undefined, "milestones must be present");
  assertEquals(result.milestones!.length, milestoneEvents.length);
  for (let i = 0; i < milestoneEvents.length; i++) {
    const ret = result.milestones![i];
    const evt = milestoneEvents[i];
    assertEquals(ret.generation, evt.generation);
    assertEquals(ret.bestScore, evt.bestScore);
    assertEquals(ret.bestNeurons, evt.bestNeurons);
    assertEquals(ret.bestSynapses, evt.bestSynapses);
    assertEquals(ret.meanEpisodeSteps, evt.meanEpisodeSteps);
    assertEquals(ret.generationWallClockMs, evt.generationWallClockMs);
  }
});

// ---------------------------------------------------------------------------
// 6. Issue #2647: synthetic final-generation milestone when the run terminates
// between two scheduled milestones.
// ---------------------------------------------------------------------------

Deno.test("EvolveRLStatistics: on — synthetic final milestone when termination falls between schedule entries", async () => {
  const creature = new Creature(1, 1);
  const adapter = new SingleTickAdapter();
  const milestoneEvents: Extract<
    TrainingEvent,
    { kind: "evolverl_milestone" }
  >[] = [];

  const result = await creature.evolveRL(adapter, {
    iterations: 7,
    populationSize: 4,
    targetError: 0,
    seed: 1,
    threads: 1,
    episodesPerCreature: 1,
    statistics: true,
    onTrainingEvent: (event) => {
      if (event.kind === "evolverl_milestone") milestoneEvents.push(event);
    },
  });

  // Run completes its iteration cap. Generation 7 is not on the geometric
  // schedule (1, 2, 5, 10, …) but must still appear as the terminal milestone.
  assertEquals(result.generation, 7);
  assertEquals(
    milestoneEvents.map((e) => e.generation),
    [1, 2, 5, 7],
  );

  // Invariant from Issue #2647: the last milestone tracks the terminal
  // generation for every run that produced at least one milestone.
  assert(result.milestones !== undefined, "milestones must be present");
  assertEquals(result.milestones!.length, milestoneEvents.length);
  const finalMilestone = result.milestones![result.milestones!.length - 1];
  assertEquals(finalMilestone.generation, result.generation);

  // Synthetic milestone carries the same payload shape as the scheduled ones —
  // no new fields, all values finite, topology counts sane.
  assertEquals(typeof finalMilestone.bestScore, "number");
  assert(Number.isFinite(finalMilestone.bestScore));
  assert(
    finalMilestone.bestNeurons >= 2,
    `bestNeurons too small: ${finalMilestone.bestNeurons}`,
  );
  assert(finalMilestone.bestSynapses >= 0);
  assertEquals(finalMilestone.meanEpisodeSteps, 1);
  assert(Number.isFinite(finalMilestone.generationWallClockMs));
  assert(finalMilestone.generationWallClockMs >= 0);

  // The synthetic milestone is also emitted as an `evolverl_milestone`
  // training event so chart-builders driven by the event stream see the
  // terminal generation too.
  const lastEvent = milestoneEvents[milestoneEvents.length - 1];
  assertEquals(lastEvent.generation, result.generation);
  assertEquals(lastEvent.bestScore, finalMilestone.bestScore);
  assertEquals(lastEvent.bestNeurons, finalMilestone.bestNeurons);
  assertEquals(lastEvent.bestSynapses, finalMilestone.bestSynapses);
  assertEquals(lastEvent.meanEpisodeSteps, finalMilestone.meanEpisodeSteps);
  assertEquals(
    lastEvent.generationWallClockMs,
    finalMilestone.generationWallClockMs,
  );
});

// ---------------------------------------------------------------------------
// 7. Issue #2647: when the terminal generation IS already a scheduled
// milestone (e.g. iterations = 10), no duplicate is appended.
// ---------------------------------------------------------------------------

Deno.test("EvolveRLStatistics: on — no duplicate milestone when termination lands on a schedule entry", async () => {
  const creature = new Creature(1, 1);
  const adapter = new SingleTickAdapter();
  const milestoneEvents: Extract<
    TrainingEvent,
    { kind: "evolverl_milestone" }
  >[] = [];

  const result = await creature.evolveRL(adapter, {
    iterations: 10,
    populationSize: 4,
    targetError: 0,
    seed: 1,
    threads: 1,
    episodesPerCreature: 1,
    statistics: true,
    onTrainingEvent: (event) => {
      if (event.kind === "evolverl_milestone") milestoneEvents.push(event);
    },
  });

  assertEquals(result.generation, 10);
  // Schedule entries in [1, 10] only — no duplicate 10 appended.
  assertEquals(
    milestoneEvents.map((e) => e.generation),
    [1, 2, 5, 10],
  );
  assert(result.milestones !== undefined);
  assertEquals(result.milestones!.length, 4);
  assertEquals(
    result.milestones![result.milestones!.length - 1].generation,
    result.generation,
  );
});

// ---------------------------------------------------------------------------
// 6. Issue #4350 — generation wall-clock never goes negative
// ---------------------------------------------------------------------------

/**
 * Runs seven generations (scheduled milestones 1, 2, 5 plus a synthetic final
 * one at 7) and asserts every milestone's elapsed time is non-negative.
 */
async function assertNonNegativeGenerationTimes(
  run: (
    creature: Creature,
    onEvent: (event: TrainingEvent) => void,
  ) => Promise<{ generation: number }>,
): Promise<void> {
  const creature = new Creature(1, 1);
  const milestoneEvents: Extract<
    TrainingEvent,
    { kind: "evolverl_milestone" }
  >[] = [];
  const result = await run(creature, (event) => {
    if (event.kind === "evolverl_milestone") milestoneEvents.push(event);
  });

  assertEquals(result.generation, 7);
  assertEquals(milestoneEvents.map((e) => e.generation), [1, 2, 5, 7]);
  for (const event of milestoneEvents) {
    assert(Number.isFinite(event.generationWallClockMs));
    assert(
      event.generationWallClockMs >= 0,
      `generation ${event.generation}: generationWallClockMs should be non-negative, got ${event.generationWallClockMs}`,
    );
  }
}

const SEVEN_GENERATIONS = {
  iterations: 7,
  populationSize: 4,
  targetError: 0,
  seed: 1,
  threads: 1,
  episodesPerCreature: 1,
  statistics: true,
} as const;

Deno.test("EvolveRLStatistics: generationWallClockMs is non-negative when the wall clock steps back mid-generation", async () => {
  // Step the wall clock back 705 ms on every episode step, as an NTP
  // correction landing while a generation is scored would.
  const realNow = Date.now.bind(Date);
  let offsetMs = 0;
  class SteppingBackAdapter extends SingleTickAdapter {
    override step(state: null, action: number) {
      offsetMs -= 705;
      return super.step(state, action);
    }
  }
  const nowStub = stub(Date, "now", () => realNow() + offsetMs);
  try {
    await assertNonNegativeGenerationTimes((creature, onTrainingEvent) =>
      creature.evolveRL(new SteppingBackAdapter(), {
        ...SEVEN_GENERATIONS,
        onTrainingEvent,
      })
    );
  } finally {
    nowStub.restore();
  }
  assert(offsetMs < 0, "The adapter should have stepped the clock back");
});

Deno.test("MilestoneRecorder: only a complete generation counts", () => {
  const creature = new Creature(1, 1);
  const candidates = [{ uuid: "a", creature: creature.exportJSON() }];
  const score = (meanReward: number) => [{
    error: 1,
    meanReward,
    episodes: 2,
    steps: 6,
    tags: { trialRewards: "", meanReward: "" },
  }];
  const complete = (generation: number) => ({
    generation,
    bestUuid: "a",
    bestFitness: 0.5,
    elapsedMs: 7,
  });
  const recorder = new MilestoneRecorder();
  recorder.scored(1, candidates, score(-3));
  const first = recorder.complete(complete(1));
  assertEquals(first, {
    generation: 1,
    bestScore: -3,
    bestNeurons: 2,
    bestSynapses: 1,
    meanEpisodeSteps: 3,
    generationWallClockMs: 7,
  });

  // The best creature was scored before, so only others play now.
  recorder.scored(2, [{ ...candidates[0], uuid: "b" }], score(-9));
  assertEquals(recorder.complete(complete(2))?.bestScore, -3);

  // The run gives this one up.
  recorder.scored(3, candidates, score(-1));
  assertEquals(recorder.finish(), undefined);
  assertEquals(recorder.milestones.map(({ generation }) => generation), [1, 2]);
});
