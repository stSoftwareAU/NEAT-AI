/**
 * The fine-tuned candidates of a whole generation.
 *
 * NEAT-AI's Rust library chooses which creatures to tune the fittest one beside,
 * and makes the candidates (Issue #4491). `FindTunePopulation` tells it who there
 * is, hands over each creature it asks for, and adds the candidates to the genus.
 *
 * The work is on another thread, so the event loop goes on turning. Each creature is
 * reported before it is tuned, so that a stall names it (Issue #4316). Once its work
 * controller is abandoned, no other creature is handed over, and the candidates that
 * are finished are kept (Issue #4231).
 *
 * @module
 */
import { type Creature, CreatureUtil } from "../../mod.ts";
import type { Genus } from "@neat/Genus.ts";
import {
  scoreText,
  toTuning,
  Tuning,
  tuningFields,
} from "@blackbox/FineTune.ts";
import { Species } from "@neat/Species.ts";
import type { Neat } from "@neat/Neat.ts";
import { logApproach } from "@neat/LogApproach.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { appendAll } from "@utils/ArrayAppend.ts";
import { getLogger } from "@utils/Logger.ts";

/**
 * Admission for the fine-tune step (Issue #4231). Fine-tune admits candidates
 * until the generation is abandoned or the run's end time passes, so a
 * generation started before the end time can finish and bank instead of
 * running into the hard deadline. The fine-tune of a training result uses the
 * same rule, passing its own `phase` (Issue #4316).
 */
export function fineTuneWork(
  neat: Neat,
  epoch: number,
  now: () => number = neat.runNow,
  phase: Parameters<Neat["evolutionWork"]>[0] = "fine-tune",
): EvolutionWork {
  const base = neat.evolutionWork(phase, epoch);
  return {
    ...base,
    abandoned: () =>
      neat.isRunAbandonedSince(epoch) ||
      (neat.endTimeTS > 0 && now() >= neat.endTimeTS),
  };
}

/** The creature that Rust wants to tune beside. */
interface Partner {
  /** A "retry" tunes that creature beside itself as it was before. */
  operation: "fineTuneImprovement" | "retry";
  /** None stands for the fittest creature as it was before, which Rust has. */
  uuid: string | null;
}

interface Started {
  /** How many candidates to make. None when there is nothing to tune beside. */
  size?: number;
  /** The creature that the fittest one most likely came from. */
  source: Partner | null;
  restoredTags: Creature["tags"] | null;
  wants: Partner | null;
}

/** `creatures` by identity, the first one where two are the same. */
function byUUID(creatures: Iterable<Creature>): Map<string, Creature> {
  const found = new Map<string, Creature>();
  for (const creature of creatures) {
    const uuid = CreatureUtil.makeUUID(creature);
    if (!found.has(uuid)) found.set(uuid, creature);
  }
  return found;
}

export class FindTunePopulation {
  constructor(private readonly neat: Neat) {}

  async make(
    fittest: Creature,
    previousFittest: Creature | undefined,
    genus: Genus,
    work?: EvolutionWork,
  ): Promise<Creature[]> {
    if (!(await continueEvolution(work))) return [];

    work?.report("fine-tune-start", fittest);
    const { config, population } = this.neat;
    CreatureUtil.makeUUID(fittest);
    const previous = previousFittest ? [previousFittest] : [];
    const species = genus.speciesMap.get(Species.calculateKey(fittest))
      ?.creatures;
    const closest = genus.findClosestMatchingSpecies(fittest)?.creatures ?? [];
    const members = byUUID([
      ...previous,
      ...population,
      ...species ?? [],
      ...closest,
    ]);
    const remembering = byUUID(genus.population.filter((c) => c.memetic));

    const member = (creature: Creature) => ({
      uuid: creature.uuid,
      score: scoreText(creature.score),
    });
    const tuning = new Tuning(work);
    const source = toTuning(fittest);
    const tuned: Creature[] = [];
    try {
      const started = await tuning.start<Started>({
        fittest: source.wire,
        score: scoreText(fittest.score),
        previous: previous.map(member)[0],
        population: population.map(member),
        species: species?.map(({ uuid }) => uuid) ?? null,
        closestSpecies: closest.map(({ uuid }) => uuid),
        remembering: [...remembering.values()].map((creature) => ({
          ...member(creature),
          scoreBefore: scoreText(creature.memetic!.score),
        })),
        share: config.fineTunePopulation,
        outcomes: this.neat.fineTuneOutcomes,
        populationSize: config.populationSize,
        filled: population.length + config.elitism +
          this.neat.trainingComplete.length,
        ...tuningFields(config),
      });
      if (started.size === undefined) {
        getLogger().warn(
          "Failed to find previous fittest creature, all the same score as fittest. Skipping fine tuning.",
        );
        return tuned;
      }
      if (started.source) {
        const { uuid } = started.source;
        logApproach(
          fittest,
          uuid ? members.get(uuid)! : { tags: started.restoredTags! },
        );
      }

      let { wants } = started;
      while (wants && !work?.abandoned()) {
        const { operation, uuid } = wants;
        const retry = operation === "retry";
        const partner = uuid
          ? (retry ? remembering : members).get(uuid)
          : undefined;
        work?.report(operation, partner, `${tuned.length}/${started.size}`);
        const beside = partner && toTuning(partner);
        // deno-lint-ignore no-await-in-loop -- What is next depends on this one.
        const { found, wants: next } = await tuning.make<
          { found: number; wants: Partner | null }
        >("tuning.tune", {
          creature: beside?.wire,
          score: scoreText(partner?.score),
        });
        appendAll(
          tuned,
          // deno-lint-ignore no-await-in-loop
          await tuning.take(found, retry && beside ? beside : source),
        );
        wants = next;
      }
    } finally {
      tuning.end();
    }

    for (const creature of tuned) genus.addCreature(creature);
    return tuned;
  }
}
