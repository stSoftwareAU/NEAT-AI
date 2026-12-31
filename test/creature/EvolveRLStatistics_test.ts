/**
 * Tests for the opt-in evolveRL milestone statistics surface
 * (Issue #2629, part of #2624).
 *
 * Covers:
 *
 * 1. Statistics off (default): no `evolverl_milestone` events fire over
 *    50 generations.
 * 2. Statistics on: events fire exactly at the milestone generations within
 *    50 generations (`1, 2, 5, 10, 20, 50`) and at no other generation.
 * 3. Payload shape: every field is present with the expected type and is
 *    consistent with the run.
 * 4. The returned `milestones` array length matches the count of emitted
 *    `evolverl_milestone` events.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { EpisodeAdapter, type StepResult } from "@creature/EpisodeAdapter.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

// ---------------------------------------------------------------------------
// Adapter — minimal single-tick environment
// ---------------------------------------------------------------------------

/**
 * Trivial single-tick adapter. Reward is the constant `-1` so episodes always
 * terminate after one `step()` and the run produces a stable,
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
