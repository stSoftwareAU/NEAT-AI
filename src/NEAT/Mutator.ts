/**
 * @module
 *
 * The random changes to the creatures of a run (Issue #4506).
 *
 * Rust draws them, makes them, lets chance take one back, and counts what they did
 * for the scores: see `neat-ai/src/mutation`. This gives it the creatures and puts
 * the changed ones back on the same objects.
 */
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { toMutationWire } from "@mutate/MutationTurn.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import type { Genus } from "@neat/Genus.ts";
import type { MutationOperatorReport } from "@neat/MutationOperatorReport.ts";
import { keepInRust, scoresOf } from "@neat/Species.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi, callNeatAiAbout } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** What holds for the changes of one generation. */
export interface MutationRound {
  /** How often a creature gets a turn, when it isn't as the options say. */
  rate?: number;
  /** Whether the run is still warming up, when a creature loses nothing. */
  growing?: boolean;
  /** Whether chance may take back a change that costs more. */
  byChance?: boolean;
  /** The score of the parent that a creature came from, if it has none itself. */
  parentScores?: WeakMap<Creature, number>;
}

/** A change that the caller chose. */
interface Change {
  operator: string;
  /** Places of the neurons to keep it to. */
  focus?: number[];
}

interface Lines {
  lines: { level: "info"; text: string }[];
}

interface Turn extends Lines {
  mutated: boolean;
  forwardOnly: boolean;
}

export class Mutator {
  /** What holds for the changes from now on. */
  round: MutationRound = {};

  private name?: string;
  private readonly ids = new WeakMap<Creature, number>();
  private lastId = 0;
  private readonly repaired = new WeakSet<Creature>();
  private evaluated = new Map<Creature, number>();

  constructor(private readonly config: NeatConfig) {}

  /** Gives some of `creatures`, the last one first, a turn to change. */
  mutate(creatures: readonly Creature[]): void {
    for (const creature of this.chosen(creatures)) this.turn(creature);
  }

  /**
   * The same as {@link mutate}, but lets other work go on between creatures.
   *
   * @returns false when the run was abandoned, with some creatures not done.
   */
  async mutateAsync(
    creatures: readonly Creature[],
    work?: EvolutionWork,
  ): Promise<boolean> {
    const chosen = this.chosen(creatures);
    for (const [done, creature] of chosen.entries()) {
      // deno-lint-ignore no-await-in-loop
      if (!await continueEvolution(work)) return false;
      work?.report("mutation-turn", creature, `${done + 1}/${chosen.length}`);
      this.turn(creature);
    }
    return !work?.abandoned();
  }

  /**
   * Changes the creature with the operator that `method` names.
   *
   * @param focus Places of the neurons to keep the change to.
   * @returns whether it could.
   */
  mutateCreature(
    creature: Creature,
    method: { name: string },
    focus?: number[],
  ): boolean {
    return this.turn(creature, [{ operator: method.name, focus }]);
  }

  /** Puts right what is wrong with the creature. */
  repairAfterMutation(creature: Creature): void {
    this.turn(creature, []);
  }

  /** Whether the creature's last turn changed it, and so repaired it as well. */
  wasRepairedByLastBatch(creature: Creature): boolean {
    return this.repaired.has(creature);
  }

  /** The creature took so many `milliseconds` to score, by a clock that can step back. */
  recordEvaluated(creature: Creature, milliseconds: number): void {
    this.evaluated.set(creature, Math.max(0, milliseconds));
  }

  /** The population has its scores: judges the squashes and operators by them. */
  scored(population: readonly Creature[]): void {
    const evaluated = this.evaluated;
    this.evaluated = new Map();
    const scores = population.flatMap((creature) => {
      const id = this.ids.get(creature);
      const { score } = creature;
      return id === undefined
        ? []
        : [{ id, score, ms: evaluated.get(creature) }];
    });
    if (scores.length > 0) this.call("mutation.scored", { scores });
  }

  /** Learns how the scores within the species are spread, if that is any use. */
  spread(genus: Genus): void {
    const { enabled, mcmcAdvantageMode } = this.config.mcmc;
    if (!enabled || mcmcAdvantageMode !== "groupRelative") return;
    const { population } = genus;
    this.call("mutation.spread", {
      genus: genus.name,
      uuids: population.map((creature) => creature.uuid ?? ""),
      scores: scoresOf(population),
    });
  }

  /** The changes of a generation with so many `species` are done. */
  cool(species: number): void {
    if (!this.config.mcmc.enabled) return;
    this.log(this.call<Lines>("mutation.cool", { species }));
  }

  /** A generation is over and these live on. Says what the operators did in it. */
  finish(survivors: readonly Creature[]): MutationOperatorReport {
    const { report } = this.call<{ report: MutationOperatorReport }>(
      "mutation.finish",
      { survivors: survivors.flatMap((one) => this.ids.get(one) ?? []) },
    );
    return report;
  }

  private chosen(creatures: readonly Creature[]): Creature[] {
    for (const creature of creatures) this.repaired.delete(creature);
    const { chosen } = this.call<{ chosen: number[] }>("mutation.choose", {
      count: creatures.length,
      rate: this.round.rate ?? this.config.mutationRate,
    });
    return chosen.map((place) => creatures[place]);
  }

  /** @returns whether the creature is changed. Without a `plan` Rust draws one. */
  private turn(creature: Creature, plan?: Change[]): boolean {
    const { growing, byChance, parentScores } = this.round;
    const { wire, putBack } = toMutationWire(creature, true);
    // An export leaves `false` out, and Rust goes by the run's `feedbackLoop` then.
    wire.forwardOnly = creature.forwardOnly;
    const { answer, creatures } = callNeatAiAbout<Turn>("mutation.turn", wire, {
      mutations: this.run(),
      id: this.idOf(creature),
      uuid: creature.uuid,
      score: creature.score,
      parentScore: parentScores?.get(creature),
      growing,
      byChance,
      plan,
    });
    this.log(answer);
    for (const changed of creatures) this.take(creature, changed, putBack);
    if (answer.forwardOnly) creature.forwardOnly = true;
    creature.prebuildInwardIndexIfLarge();
    return answer.mutated;
  }

  private take(
    creature: Creature,
    changed: CreatureExport,
    putBack: (changed: CreatureExport) => void,
  ): void {
    putBack(changed);
    creature.tags = changed.tags;
    creature.clearState();
    delete creature.uuid;
    this.repaired.add(creature);
  }

  private idOf(creature: Creature): number {
    const id = this.ids.get(creature) ?? ++this.lastId;
    this.ids.set(creature, id);
    return id;
  }

  private log({ lines }: Lines): void {
    if (!this.config.verbose) return;
    for (const { level, text } of lines) getLogger()[level](text);
  }

  private call<Answer>(call: string, fields: Record<string, unknown>): Answer {
    return callNeatAi<Answer>(call, { mutations: this.run(), ...fields });
  }

  /** The name of the run in Rust, which starts when it is first needed. */
  private run(): string {
    return this.name ??= this.start();
  }

  private start(): string {
    const { config } = this;
    const mutations = keepInRust(this, "mutations");
    callNeatAi("mutation.start", {
      mutations,
      seed: seedForElsewhere(),
      squashDraws: Activations.squashDraws() ?? undefined,
      keepOutputSquash: Activations.getFixedOutputSquash() !== null,
      options: {
        mutation: config.mutation.map(({ name }) => name),
        feedbackLoop: config.feedbackLoop,
        skipConnectionRate: config.skipConnectionRate,
        adaptiveMutationThresholds: config.adaptiveMutationThresholds,
        mutationAmount: config.mutationAmount,
        focusList: config.focusList,
        focusRate: config.focusRate,
        structuralWeightScale: config.structuralWeightScale,
        structuralNewbornGraceRounds: config.structuralNewbornGraceRounds,
        skipMinRunLength: config.skipMinRunLength,
        weightRegularisation: config.weightRegularisation,
        biasRegularisation: config.biasRegularisation,
        deepChainSquashBias: config.deepChainSquashBias,
        deepChainMinLength: config.deepChainMinLength,
        squashEffectiveness: config.squashEffectiveness,
        mcmc: config.mcmc,
      },
    });
    return mutations;
  }
}
