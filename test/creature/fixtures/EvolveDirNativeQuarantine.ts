// Child process: real scheduling, worker processing, quarantine and evolveDir
// teardown, around a run of the Rust trainer that goes on after its worker ends.
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { evolveDir } from "@creature/CreatureTraining.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAiForCreatures } from "@utils/NeatAiLibrary.ts";
import {
  distantCreature,
  distantData,
  ENDLESS,
} from "../../_endlessTraining.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** Whether the first run of this process still trains. A run that is over is taken. */
function stillTrains(): boolean {
  const { answer } = callNeatAiForCreatures<{ running?: boolean }>(
    "training.take",
    { run: 1 },
  );
  return answer.running === true;
}

if (import.meta.main) {
  await initWasmForTests();
  const lateReturn = Deno.args.includes("--late-return");
  const entered = Promise.withResolvers<void>();
  const logger = {
    ...getLogger(),
    info: (...args: unknown[]) => {
      if (args.join(" ").includes("[training-backend]")) entered.resolve();
      console.info(...args);
    },
  };
  // The scheduler asks for a few iterations, which would be over at once.
  const { trainTracked } = WorkerHandler.prototype;
  WorkerHandler.prototype.trainTracked = function (creature, options, label) {
    return trainTracked.call(
      this,
      creature,
      { ...options, ...ENDLESS },
      label,
    );
  };
  const dir = distantData();
  const creature = distantCreature();
  try {
    const result = await evolveDir(creature, dir, {
      logger,
      threads: Deno.args.includes("--single-thread") ? 1 : 2,
      heavyTaskWorkerCount: 1,
      populationSize: 4,
      iterations: 1,
      timeoutMinutes: 1,
      trainPerGen: 0,
      discoverySampleRate: 0,
      rustScorer: { enabled: false },
      exitOnUnreclaimableWorkers: false,
    }, {
      onNeatReady: (neat) => {
        const evolve = neat.evolve.bind(neat);
        neat.evolve = async (best) => {
          const trainingCreature = Creature.fromJSON(creature.exportJSON());
          const generation = await evolve(best);
          neat.scheduleTraining(trainingCreature, lateReturn ? 0.1 : 5);
          const uuid = CreatureUtil.makeUUID(trainingCreature);
          const training = neat.trainingInProgress.get(uuid);
          const deadline = neat.trainingDeadlines.get(uuid);
          assert(
            training && deadline,
            "the production scheduler dispatched training",
          );
          await entered.promise;
          assertEquals(neat.abandonStuckTrainingTasks(deadline + 30_001), [
            uuid,
          ]);
          await training;
          assertEquals(neat.trainingInProgress.size, 0);
          console.log("TRAINING_QUARANTINED");
          return generation;
        };
      },
    });
    assert(Number.isFinite(result.score));
    assertEquals(result.generation, 1);
    assert(stillTrains(), "the run goes on after evolveDir");
    console.log("EVOLVE_RETURNED");
    if (lateReturn) {
      while (stillTrains()) {
        // deno-lint-ignore no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      console.log("NATIVE_TRAIN_FINISHED");
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
  console.log("CALLER_LAST_STATEMENT");
}
