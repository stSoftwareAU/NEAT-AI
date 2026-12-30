/**
 * Fine tuning, which NEAT-AI's Rust library does (Issue #4491).
 *
 * When a creature has become fitter than another one, its biases and weights are
 * taken a little further the way they went, or a little back. The candidates are
 * all made in Rust. What is here hands creatures over, takes the candidates one at
 * a time, so that the event loop can turn between two large ones, and passes on
 * that a run has been abandoned or is out of time.
 *
 * @module FineTune
 */
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { markLiveNeuronHandle } from "@architecture/NeuronId.ts";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import {
  type CoreWire,
  exportCoreGraph,
  toCoreWire,
} from "@compact/CoreGraphAdapter.ts";
import type { RequiredQuantumStepConfig } from "@config/QuantumStepConfig.ts";
import { convertMemeticToIntIds } from "@creature/CreatureSerialization.ts";
import { convertMemeticExportToWireJson } from "@creature/MemeticWireExport.ts";
import { longCall } from "@discovery/LongCall.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { callNeatAi, callNeatAiAsync } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** How a tuning adjusts a creature. */
export interface TuningOptions {
  feedbackLoop: boolean;
  /** How large a step to take. Without it, every step is the smallest. */
  quantumStep?: RequiredQuantumStepConfig;
}

/** The fields that every tuning starts with. */
export function tuningFields({ feedbackLoop, quantumStep }: TuningOptions) {
  return { feedbackLoop, quantumStep, seed: seedForElsewhere() };
}

/** `creature` as Rust reads it, with what it remembers of its past changes. */
export function toTuning(creature: Creature): CoreWire {
  const graph = exportCoreGraph(creature);
  // Its ids mean nothing in Rust. The record goes over with names in their place.
  delete graph.memetic;
  const core = toCoreWire(graph);
  if (creature.memetic) {
    core.wire.memetic = convertMemeticExportToWireJson(
      creature,
      creature.memetic,
      core.uuids,
    );
  }
  return core;
}

/** A score for Rust. JSON has no word for one that is not finite. */
export function scoreText(score: number | undefined): string | undefined {
  return score === undefined ? undefined : String(score);
}

/** A candidate that Rust made from the creature that `source` stands for. */
function fromTuning(candidate: CreatureExport, source: CoreWire): Creature {
  const { memetic, ...graph } = source.fromWire(candidate);
  graph.neurons.forEach(markLiveNeuronHandle);
  const creature = Creature.fromJSON(graph);
  // One that is only smaller than its source remembers nothing.
  if (memetic) {
    creature.memetic = convertMemeticToIntIds(
      memetic as MemeticWireData,
      source.ids,
    ).memetic as MemeticInterface;
  }
  CreatureUtil.makeUUID(creature);
  return creature;
}

/** The candidates of one creature or of one generation, while they are made. */
export class Tuning {
  private readonly tuning = crypto.randomUUID();

  constructor(private readonly work?: EvolutionWork) {}

  /** Makes one of the calls that come back at once. */
  start<Answer>(fields: Record<string, unknown>): Promise<Answer> {
    return callNeatAiAsync("tuning.start", { tuning: this.tuning, ...fields });
  }

  /** Makes candidates. An abandoned `work` ends it early, with those it has. */
  make<Answer>(
    call: "tuning.tune" | "tuning.result",
    fields: Record<string, unknown>,
  ): Promise<Answer> {
    const { tuning } = this;
    const make = (run: string) =>
      callNeatAiAsync<Answer>(call, { run, tuning, ...fields });
    return longCall(make, {
      stop: () => this.work?.abandoned() ? "the run is over" : undefined,
    });
  }

  /**
   * Takes `count` of the candidates, all made from `source`. It takes them also
   * when the work is abandoned, for they are finished.
   */
  async take(count: number, source: CoreWire): Promise<Creature[]> {
    const taken: Creature[] = [];
    while (taken.length < count) {
      // deno-lint-ignore no-await-in-loop -- One at a time is the point.
      await continueEvolution(this.work);
      const { creature } = callNeatAi<{ creature: CreatureExport }>(
        "tuning.take",
        { tuning: this.tuning },
      );
      taken.push(fromTuning(creature, source));
    }
    return taken;
  }

  /** Drops what is left of it in Rust. */
  end(): void {
    callNeatAi("tuning.end", { tuning: this.tuning });
  }
}

/**
 * Tunes `fittest` beside `previous`, which was less fit, or fitter.
 *
 * @param rounds How many candidates to make in each round. `backtrack` keeps them
 *   near the creature.
 * @returns What each round `found`, and `cutShort` when abandoned work left some
 *   out.
 */
export async function fineTuneBeside(
  fittest: Creature,
  previous: Creature,
  rounds: { count: number; backtrack?: boolean }[],
  options: TuningOptions,
  work?: EvolutionWork,
): Promise<{ found: Creature[][]; cutShort: boolean }> {
  if (work?.abandoned()) return { found: rounds.map(() => []), cutShort: true };
  work?.report("fine-tune", fittest);
  const tuning = new Tuning(work);
  const source = toTuning(fittest);
  try {
    const { found: counts, cutShort } = await tuning.make<
      { found: number[]; cutShort: boolean }
    >("tuning.result", {
      source: source.wire,
      score: scoreText(fittest.score),
      trained: toTuning(previous).wire,
      trainedScore: scoreText(previous.score),
      rounds,
      ...tuningFields(options),
    });
    const found: Creature[][] = [];
    for (const count of counts) {
      // deno-lint-ignore no-await-in-loop -- They come out in this order.
      found.push(await tuning.take(count, source));
    }
    return { found, cutShort };
  } finally {
    tuning.end();
  }
}
