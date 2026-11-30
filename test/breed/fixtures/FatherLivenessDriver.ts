// Child process for the father-liveness tests in test/breed/FatherLiveness.ts.
//
// Run with `--v8-flags=--expose-gc`. Arguments: <workers|fallback>
// <plain|species>. It breeds one batch and reports one JSON line.
//
// - workers: a mock worker pool holds only a WeakRef to each father it is
//   handed, and counts the earlier fathers that survive a garbage collection.
// - fallback: breeding on the main thread has no per-father boundary, so the
//   heap is read, after a collection, at the first task once the batch has
//   started and reported in units of one father-sized creature copy.
import { Creature } from "@creature";
import { Genus } from "@neat/Genus.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { Offspring } from "@architecture/Offspring.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";

const WORKER_COUNT = 3;
const BATCH = 30;
const POPULATION = 40;

function chainCreature(index: number, extraHidden: number): Creature {
  const hidden = 5 + (index % 10) + extraHidden;
  const neurons: CreatureExport["neurons"] = [];
  const synapses: CreatureExport["synapses"] = [];
  const squashes = ["TANH", "IDENTITY", "LeakyReLU", "LOGISTIC", "RELU"];
  for (let i = 0; i < hidden; i++) {
    neurons.push({
      type: "hidden",
      uuid: `c${index}-h${i}`,
      squash: squashes[(i + index) % squashes.length],
      bias: Math.sin(index * 31 + i) * 0.5,
    });
  }
  for (let o = 0; o < 2; o++) {
    neurons.push({
      type: "output",
      uuid: `output-${o}`,
      squash: "IDENTITY",
      bias: 0,
    });
  }
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < Math.min(hidden, 5); j++) {
      synapses.push({
        fromUUID: `input-${i}`,
        toUUID: `c${index}-h${j}`,
        weight: Math.cos(index * 17 + i * 5 + j),
      });
    }
  }
  for (let i = 0; i < hidden - 1; i++) {
    synapses.push({
      fromUUID: `c${index}-h${i}`,
      toUUID: `c${index}-h${i + 1}`,
      weight: Math.sin(index + i),
    });
  }
  for (let o = 0; o < 2; o++) {
    synapses.push({
      fromUUID: `c${index}-h${hidden - 1}`,
      toUUID: `output-${o}`,
      weight: Math.cos(index + o),
    });
  }
  const creature = Creature.fromJSON({
    neurons,
    synapses,
    input: 5,
    output: 2,
  });
  creature.score = -0.5 + (index / POPULATION) * 0.3;
  CreatureUtil.makeUUID(creature);
  return creature;
}

function evenSpeciesQuotas(genus: Genus): Map<string, number> {
  const keys = [...genus.speciesMap.keys()]
    .filter((key) => genus.speciesMap.get(key)!.creatures.length > 0)
    .sort();
  const quotas = new Map<string, number>();
  keys.forEach((key, index) => {
    quotas.set(
      key,
      Math.floor(BATCH / keys.length) + (index < BATCH % keys.length ? 1 : 0),
    );
  });
  return quotas;
}

function heapNow(): number {
  (globalThis as unknown as { gc: () => void }).gc();
  return Deno.memoryUsage().heapUsed;
}

// A new task, so the collector may free what the previous job released.
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

if (import.meta.main) {
  const [mode, selection] = Deno.args;
  if (!(globalThis as unknown as { gc?: () => void }).gc) {
    throw new Error("run with --v8-flags=--expose-gc");
  }

  const genus = new Genus();
  // Large creatures make a father copy stand out in the fallback's heap reading.
  const extraHidden = mode === "fallback" ? 300 : 0;
  for (let i = 0; i < POPULATION; i++) {
    genus.addCreature(chainCreature(i, extraHidden));
  }
  const config = createNeatConfig({
    populationSize: POPULATION,
    geneticCompatibilityThreshold: 0.3,
  });
  const quotas = selection === "species" ? evenSpeciesQuotas(genus) : undefined;

  const handedOver: WeakRef<Creature>[] = [];
  let strongFirst: Creature | undefined;
  let maxAliveBefore = 0;
  let fatherCopies: number | undefined;
  let offspring: Creature[];

  if (mode === "workers") {
    const breed = async (
      mother: Creature,
      father: Creature,
      geneticCompatibilityThreshold: number,
      forwardOnly: boolean,
    ) => {
      const earlier = handedOver.slice();
      handedOver.push(new WeakRef(father));
      strongFirst ??= father; // positive control: this one is kept alive
      await nextTask();
      heapNow();
      // The first father is held strongly on purpose, so skip it.
      const alive = earlier.slice(1).filter((ref) => ref.deref() !== undefined)
        .length;
      maxAliveBefore = Math.max(maxAliveBefore, alive);
      const child = Offspring.breed(mother, father, {
        geneticCompatibilityThreshold,
        forwardOnly,
      });
      return child
        ? { taskID: 0, breed: { success: true, offspring: child.exportJSON() } }
        : { taskID: 0, breed: { success: false } };
    };
    const workers = Array.from(
      { length: WORKER_COUNT },
      () => ({ breed }) as unknown as WorkerHandler,
    );
    offspring = await new ParallelBreeding(genus, config, workers).breedBatch(
      BATCH,
      quotas,
    );
  } else {
    // Each pair's breed is deferred through queueMicrotask; run it as a task
    // instead, so the timer below fires before any pair is bred.
    globalThis.queueMicrotask = (callback: VoidFunction) => {
      setTimeout(callback, 0);
    };
    const baseline = heapNow();
    const oneCopy = Creature.fromJSON(
      genus.speciesMap.values().next().value!.creatures[0].exportJSON(),
    );
    const copySize = heapNow() - baseline;
    strongFirst = oneCopy; // keep the unit copy alive while measuring
    const settled = heapNow();
    const heapAtFirstTask = new Promise<number>((resolve) => {
      setTimeout(() => resolve(heapNow()), 0);
    });
    const batch = new ParallelBreeding(genus, config).breedBatch(BATCH, quotas);
    fatherCopies = Math.max(0, (await heapAtFirstTask) - settled) / copySize;
    offspring = await batch;
  }

  console.log(JSON.stringify({
    handedOver: handedOver.length,
    maxAliveBefore,
    fatherCopies,
    offspring: offspring.length,
    // Positive control: the held reference stayed alive through every
    // collection, so the liveness readings above can see a live copy.
    controlAlive: mode === "workers"
      ? handedOver[0]?.deref() === strongFirst && strongFirst !== undefined
      : strongFirst !== undefined,
  }));
}
