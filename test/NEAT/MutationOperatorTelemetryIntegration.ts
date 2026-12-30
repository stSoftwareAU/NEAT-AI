/**
 * The report on what each mutation operator did (Issue #3971), through the
 * `Mutator`, the `DeDuplicator` and the evolution loop. How the counting works is
 * tested in `neat-ai/src/mutation/report.rs`.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import { Breed } from "@breed/Breed.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { Genus } from "@neat/Genus.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Mutator } from "@neat/Mutator.ts";
import { Neat } from "@neat/Neat.ts";

function totalDepthBuckets(
  buckets: Readonly<Record<string, number>>,
): number {
  return Object.values(buckets).reduce((sum, count) => sum + count, 0);
}

/** What each operator did in the generation that ends here. */
function operatorsOf(mutator: Mutator) {
  return mutator.finish([]).operators;
}

// ── The changes ──────────────────────────────────────────────────────

Deno.test("mutation report: a proposal and a depth bucket for ADD_NODE", () => {
  const mutator = new Mutator(createNeatConfig({ populationSize: 10 }));
  const creature = new Creature(3, 2, { layers: [{ count: 4 }] });
  assert(mutator.mutateCreature(creature, Mutation.ADD_NODE));

  const summary = operatorsOf(mutator)["ADD_NODE"];
  assertEquals(summary.proposed, 1);
  assertEquals(summary.applied, 1);
  assertEquals(summary.noChange, 0);
  assertEquals(totalDepthBuckets(summary.depthBuckets), 1);
  // A structural mutation names its site, so it must not fall into `unknown`.
  assertEquals(summary.depthBuckets["unknown"], 0);
});

Deno.test("mutation report: an operator that cannot change anything counts as noChange", () => {
  const mutator = new Mutator(createNeatConfig({ populationSize: 10 }));
  // No hidden neurons, so SUB_NODE has nothing to remove.
  const creature = new Creature(2, 1);
  assertEquals(mutator.mutateCreature(creature, Mutation.SUB_NODE), false);

  const summary = operatorsOf(mutator)["SUB_NODE"];
  assertEquals(summary.proposed, 1);
  assertEquals(summary.noChange, 1);
  assertEquals(summary.applied, 0);
  // A no-change costs nothing and must never be booked as a rejection.
  assertEquals(summary.rejected, 0);
  assertEquals(summary.reverted, 0);
});

Deno.test("mutation report: what chance takes back is reverted, and never made", () => {
  const mutator = new Mutator(createNeatConfig({
    populationSize: 20,
    mutationRate: 1,
    mutationAmount: 1,
    mutation: [Mutation.MOD_WEIGHT, Mutation.MOD_BIAS],
    mcmc: { enabled: true, initialTemperature: 1e-15, minTemperature: 1e-15 },
  }));
  mutator.round = { byChance: true };
  mutator.mutate(
    Array.from({ length: 40 }, () => {
      const creature = new Creature(3, 2, { layers: [{ count: 3 }] });
      // Smaller ones cost a creature nothing.
      for (const synapse of creature.synapses) synapse.weight = 5;
      return creature;
    }),
  );

  const { mcmc, operators } = mutator.finish([]);
  assertEquals(mcmc.proposed, 40);
  assertEquals(mcmc.accepted + mcmc.rejected, 40);
  assert(mcmc.rejected > 0, "some changes cost more");
  const reverted = Object.values(operators).reduce(
    (sum, { reverted }) => sum + reverted,
    0,
  );
  assertEquals(reverted, mcmc.rejected);
});

// ── De-duplication ───────────────────────────────────────────────────

Deno.test("mutation report: de-duplicated offspring are never evaluated", async () => {
  const neat = new Neat(1, 1, {}, []);
  const { mutator } = neat;

  // A population of identical creatures forces the de-duplicator down its
  // replacement path, which mutates clones that are then thrown away.
  const template = new Creature(2, 1, { layers: [{ count: 2 }] })
    .exportJSON();
  const population: Creature[] = [];
  for (let i = 0; i < neat.config.populationSize * 2; i++) {
    population.push(Creature.fromJSON(template));
  }
  await new DeDuplicator(new Breed(new Genus(), neat.config), mutator)
    .perform(population);

  // Nothing ever reached Fitness.calculate(), so no operator may claim an
  // evaluation or a millisecond of evaluation wall-clock.
  const first = mutator.finish(population);
  let applied = 0;
  for (const [name, summary] of Object.entries(first.operators)) {
    applied += summary.applied;
    assertEquals(summary.evaluated, 0, `${name} evaluated`);
    assertEquals(summary.evaluationMs, 0, `${name} evaluationMs`);
  }
  assert(applied > 0, `the replacement path mutated clones (${applied})`);

  // Once the slack expires the abandoned offspring are reported as discarded
  // rather than quietly vanishing.
  const second = mutator.finish(population);
  assertEquals(second.attribution.resolvedOffspring, 0);
  assert(
    second.attribution.discardedOffspring > 0,
    "offspring that never reached fitness are reported as discarded",
  );
});

// ── End to end through evolve() ──────────────────────────────────────

Deno.test("mutation report: evolution emits a per-operator report on generation_complete", async () => {
  const trainingSet = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
  ];

  const reports: NonNullable<
    Extract<TrainingEvent, { kind: "generation_complete" }>["mutationOperators"]
  >[] = [];

  const creature = new Creature(2, 1);
  await creature.evolveDataSet(trainingSet, {
    populationSize: 20,
    elitism: 2,
    mutationRate: 1,
    iterations: 4,
    threads: 1,
    onTrainingEvent: (event: TrainingEvent) => {
      if (event.kind === "generation_complete" && event.mutationOperators) {
        reports.push(event.mutationOperators);
      }
    },
  });

  assert(reports.length > 0, "a report was emitted every generation");

  let totalProposed = 0;
  let totalEvaluated = 0;
  for (const report of reports) {
    assert(report.attribution.note.length > 0, "ambiguity note present");
    for (const summary of Object.values(report.operators)) {
      totalProposed += summary.proposed;
      totalEvaluated += summary.evaluated;
      // Counters must stay internally consistent: nothing is applied that was
      // not proposed, and nothing is evaluated that was reverted.
      assert(
        summary.applied + summary.noChange <= summary.proposed,
        "applied + noChange never exceeds proposed",
      );
      assertEquals(
        summary.accepted + summary.rejected,
        summary.evaluated,
        "every evaluated offspring is either accepted or rejected",
      );
    }
  }

  assert(totalProposed > 0, `mutations were proposed (${totalProposed})`);
  assert(
    totalEvaluated > 0,
    `mutated offspring reached evaluation (${totalEvaluated})`,
  );
});
