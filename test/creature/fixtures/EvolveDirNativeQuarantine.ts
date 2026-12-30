// Child process: real scheduling, lanes, quarantine and evolveDir teardown,
// around a run of the Rust trainer that goes on after its lane was given up.
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { evolveDir } from "@creature/CreatureTraining.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  distantCreature,
  distantData,
  ENDLESS,
} from "../../_endlessTraining.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** The threads that are left of the run's pool, by the names they go by. */
function threadsLeft(): number {
  return Array.from(Deno.readDirSync("/proc/self/task"))
    .map(({ name }) => {
      try {
        return Deno.readTextFileSync(`/proc/self/task/${name}/comm`);
      } catch {
        return ""; // It ended meanwhile.
      }
    })
    .filter((name) => name.startsWith("neat-ai-")).length;
}

if (import.meta.main) {
  await initWasmForTests();
  const lateReturn = Deno.args.includes("--late-return");
  const entered = Promise.withResolvers<void>();
  const logger = {
    ...getLogger(),
    warn: (...args: unknown[]) => {
      if (args.join(" ").includes("1 native call(s) that nobody waits for")) {
        console.log("LEFT_RUNNING");
      }
      console.warn(...args);
    },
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
          const { worker, taskID } = neat.trainingTasks.get(uuid)!;
          // Until a thread takes it up, giving it up would leave nothing.
          while (worker.trainingTimeoutReason?.(taskID, "runs") !== "runs") {
            // deno-lint-ignore no-await-in-loop
            await new Promise((resolve) => setTimeout(resolve, 1));
          }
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
    assert(threadsLeft() > 0, "the training goes on after evolveDir");
    console.log("EVOLVE_RETURNED");
    if (lateReturn) {
      while (threadsLeft() > 0) {
        // deno-lint-ignore no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      console.log("NATIVE_TRAIN_FINISHED");
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
  Deno.exitCode = 7;
  console.log("CALLER_LAST_STATEMENT");
}
