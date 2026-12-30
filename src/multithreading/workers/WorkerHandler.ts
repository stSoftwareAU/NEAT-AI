/**
 * One lane of an evolution: it gives the run's scoring, breeding, training and
 * discovery to the Rust threads of an {@link EvolutionThreads}, and keeps track of
 * what it gave them.
 *
 * All lanes of a run share the same threads. A lane is what the run counts by: it
 * has a number for the log, does one training at a time, and is taken out of
 * service when a task of it does not come back in time.
 *
 * @module WorkerHandler
 */
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CoordinatedStructuralCandidate } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import { recordDirectory } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import type {
  DiscoveryAnalysisOutcome,
  RemovalCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import type { RecordCoverageReport } from "@architecture/ErrorGuidedStructuralEvolution/RecordCoverage.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { trainDirAsync } from "@architecture/Training.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { scoreText } from "@blackbox/FineTune.ts";
import type { CrossoverOptions } from "@breed/CrossoverOptions.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { RequiredRacingConfig } from "@config/RacingConfig.ts";
import {
  type RequiredRustScorerConfig,
  rustScorerFolder,
} from "@config/RustScorerConfig.ts";
import type { BreedingSubPhaseTiming } from "@config/TrainingEvent.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { type CostName, Costs } from "@costs";
import { Creature } from "@creature";
import {
  buildDiscoverResponsePayload,
  clearDiscoverResultForGC,
  discoverResultCheckpointPath,
  persistDiscoverResultCheckpointOrReport,
} from "@discovery/DiscoverResponse.ts";
import type {
  EvolutionThreads,
  ThreadJob,
} from "@multithreading/EvolutionThreads.ts";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { toError } from "@utils/ErrorSerialisation.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAiOnEachAsync, type Sender } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";

/** How to score a generation. */
export interface ScoringRules {
  /** The other creatures of the population, with the scores they have. */
  scored: { uuid: string; score?: string }[];
  costOfGrowth: number;
  feedbackLoop: boolean;
  rustScorer: RequiredRustScorerConfig;
  racing: RequiredRacingConfig;
  /** So many creatures at least are scored on all records. */
  elitism: number;
  threads: number;
}

/** The scores of a generation, in the order in which its creatures were given. */
export interface GenerationScores {
  scores: {
    error: string;
    score: string;
    ms: number;
    /** After how many records it was given up, when it lost its race. */
    givenUpAfter: number | null;
  }[];
  /** The records of the training data. */
  records: number;
  race: {
    abandoned: number;
    raced: number;
    meanAbandonFraction: number;
    recordsSavedFraction: number;
  } | null;
  /** Times the scorer program was started. */
  calls: number;
  byProgram: number;
  byLibrary: number;
  /** What the creatures that the library scored took, all added up. */
  libraryMs: number;
  /** What it took to work the scores out from the errors. */
  scoringMs: number;
}

interface LogLines {
  lines: { level: "info" | "warn"; text: string }[];
}

/** What came of a task of a {@link WorkerHandler}. */
export interface ResponseData {
  /** Unique identifier for the task */
  taskID: number;
  /** Duration of the operation in milliseconds */
  duration: number;
  /**
   * Why the task failed (Issue #1761).
   */
  error?: {
    /** Error name (when available) */
    name?: string;
    /** Error message */
    message: string;
    /** Stack trace (when available) */
    stack?: string;
  };
  /** The scores of a generation. */
  evaluate?: GenerationScores;
  /** Training response */
  train?: {
    /** Unique identifier for the training session */
    ID: string;
    /** Trained creature export object */
    creature: CreatureExport;
    /** Error value after training */
    error: number;
    /** Trace data object */
    trace: CreatureTrace;
    /** Optional compact creature representation */
    compact?: CreatureExport;
    /** Optional backtracked creature representation */
    backtracked?: CreatureExport;
    /** Optional forward creature representation */
    forward?: CreatureExport;
    /** `true` when the trainer stopped the run at its deadline (Issue #4119). */
    timedOut?: TrainingResult["timedOut"];
    /** The measure `error` was taken from (Issue #4119). */
    bestMeasure?: TrainingResult["bestMeasure"];
  };
  /** Discovery response */
  discover?: {
    /** Unique identifier for the discovery session */
    ID: string;
    /** Optional helpful synapses to add */
    addHelpfulSynapses?: CandidateSynapse[];
    /** Optional helpful neurons to add */
    addHelpfulNeurons?: CandidateNeuron[];
    /**
     * Optional coordinated structural candidates (epistatic groups).
     *
     * These are ordered multi-op candidates emitted by the Rust discovery
     * engine. They must be applied together to have a chance of improving
     * fitness.
     */
    coordinatedStructuralCandidates?: CoordinatedStructuralCandidate[];
    /** Optional harmful synapse to remove */
    removeHarmfulSynapse?: CandidateSynapse;
    /** Optional harmful neurons to remove */
    removeHarmfulNeurons?: CandidateHarmfulNeuron[];
    /** Optional low-impact neurons to remove (from Rust focus ranking) */
    removalCandidates?: RemovalCandidate[];
    /**
     * Issue #3774: How many removal candidates there were, when there were more
     * than `DISCOVERY_WIRE_REMOVAL_CANDIDATE_CAP`.
     */
    removalCandidatesTotal?: number;
    /**
     * Issue #3774: The file with the full `DiscoverResult`.
     */
    resultCheckpointPath?: string;
    /** Optional candidate activation functions */
    candidateSquashes?: CandidateSquash[];
    /** Time spent re-scoring candidates (ms) */
    reScoringTime?: number;
    /**
     * Issue #1020: Improved creature JSON for direct addition to population.
     *
     * When discovery finds an improvement, the improved creature is included here
     * so it can be added directly to the population without applying changes to
     * the current fittest (which may have evolved during the discovery process).
     */
    improvedCreature?: CreatureExport;
    /**
     * Issue #2737: Set to `true` when the discovery run aborted at
     * the analysis-extension boundary because the V8 heap was at
     * MemoryMonitor CRITICAL pressure. The candidate fields above are
     * `undefined` in this case. The run translates this signal
     * into a `"heap_critical_skip"` `discovery_complete` outcome so callers
     * can distinguish a memory-pressure skip from a genuine `"no_change"`
     * result.
     */
    heapAbortedAtExtensionBoundary?: boolean;
    /**
     * How far the analysis phase got. The run maps a non-`"completed"`
     * value to an `"analysis_incomplete"` discovery_complete outcome
     * (Issue #4245).
     */
    analysisOutcome?: DiscoveryAnalysisOutcome;
    /** Record-phase figures of a `skipped-record-coverage` result (GRQ #5914). */
    recordCoverage?: RecordCoverageReport;
  };
  /** Breeding response (Issue #1026) */
  breed?: {
    /** Offspring creature export object (undefined if breeding failed) */
    offspring?: CreatureExport;
    /** Whether breeding succeeded */
    success: boolean;
    /**
     * Issue #2324: How long the parts of the breeding took, when it succeeded.
     */
    subPhaseTiming?: BreedingSubPhaseTiming;
  };
}

/** How often {@link WorkerHandler.awaitNativeIdle} looks, in milliseconds. */
const LOOK_EVERY = 20;

type TaskKind = "evaluate" | "train" | "discover" | "breed";

/** What a task that went well adds to its {@link ResponseData}. */
type Outcome = Pick<ResponseData, TaskKind>;

/** A task that was given to a lane. */
interface Task {
  kind: TaskKind;
  /** What the caller calls it, such as the creature's uuid. */
  label?: string;
  givenAtMs: number;
  /** When its work began. */
  beganAtMs: number;
  /** Its newest call of the library. */
  job?: ThreadJob;
  /** Searches of it that go on in Rust, which can be after their answer. */
  searches: number;
  /** Why it was given up, when it was. */
  givenUp?: Error;
  reject: (error: Error) => void;
}

let lanes = 0;

/**
 * One lane of an evolution.
 *
 * @example
 * ```ts
 * const threads = new EvolutionThreads({ threads: 4, long: 2 });
 * const lane = new WorkerHandler("./data", "MSE", threads);
 * const { breed } = await lane.breed(mother, father, options);
 * getLogger().info(`A child: ${breed?.success}`);
 * ```
 */
export class WorkerHandler {
  /** Its number, for the log. */
  readonly workerID = ++lanes;

  private nextTaskID = 1;
  private readonly pending = new Map<number, Task>();
  /** Tasks without an answer that nobody waits for, while they may still run. */
  private readonly givenUp = new Set<Task>();
  /** Settles with the newest training. Never rejects. */
  private lastTraining: Promise<unknown> = Promise.resolve();

  private healthy = true;
  /** Why no task is taken any more. */
  private closed?: Error;

  private busySinceMs = 0;
  private busyMs = 0;

  /**
   * @param dataSetDir - The folder with the training data.
   * @param costName - The cost function that scores.
   * @param threads - What does the work.
   * @param outputWeights - What each output counts, for a weighted MSE or RMSE.
   */
  constructor(
    private readonly dataSetDir: string,
    private readonly costName: CostName,
    private readonly threads: EvolutionThreads,
    private readonly outputWeights?: readonly number[],
  ) {}

  /**
   * Scores `creatures`, each with a uuid of its own, on `rules.threads` threads.
   *
   * It is one task, however many creatures there are. Unlike the others it rejects
   * when it goes wrong, for then something is wrong with the training data or the
   * scorer. A creature that can't be scored gets the worst score.
   */
  score(
    creatures: Creature[],
    rules: ScoringRules,
  ): { taskID: number; response: Promise<ResponseData> } {
    const json = creatures.map((creature) => creature.exportJSON());
    return this.dispatch("evaluate", async (task) => {
      const scores = await callNeatAiOnEachAsync<GenerationScores & LogLines>(
        "scoring.generation",
        json,
        {
          candidates: creatures.map(({ uuid }) => ({ uuid })),
          data: this.dataSetDir,
          costName: this.costName,
          outputWeights: this.outputWeights,
          temporary: rustScorerFolder(),
          ...rules,
        },
        this.sender(task),
      );
      const { lines, ...evaluate } = scores;
      if (!task.givenUp) {
        for (const { level, text } of lines) getLogger()[level](text);
        // This lane stands for all lanes whose threads did the work.
        const wallMs = Date.now() - task.beganAtMs;
        this.busyMs += Math.max(0, evaluate.libraryMs - wallMs);
      }
      return { evaluate };
    });
  }

  /** Trains a creature. */
  train(creature: Creature, options: TrainOptions): Promise<ResponseData> {
    return this.trainTracked(creature, options, CreatureUtil.makeUUID(creature))
      .response;
  }

  /**
   * Trains a creature, and says by which number {@link cancelTask} knows it
   * (GRQ #4489).
   *
   * A training begins once the one before it in this lane has ended, and its time
   * counts from then.
   *
   * @param label - What the caller calls the task, such as the creature's uuid. The
   *   log uses it when the lane is taken out of service (Issue #4095).
   */
  trainTracked(
    creature: Creature,
    options: TrainOptions,
    label: string,
  ): { taskID: number; response: Promise<ResponseData> } {
    const json = creature.exportJSON();
    delete json.tags;
    addTag(json, "untrained-error", `${getTag(creature, "error")}`);
    addTag(json, "untrained-score", `${creature.score}`);
    return this.dispatch("train", (task) => {
      const training = this.lastTraining.then(() =>
        this.trainNow(task, json, options)
      );
      this.lastTraining = training.catch(() => {});
      return training;
    }, label);
  }

  private async trainNow(
    task: Task,
    json: CreatureExport,
    options: TrainOptions,
  ): Promise<Outcome> {
    if (task.givenUp) throw task.givenUp;
    task.beganAtMs = Date.now();
    const creature = Creature.fromJSON(json);
    try {
      const { ID, error, trace, compact, timedOut, bestMeasure } =
        await trainDirAsync(
          creature,
          this.dataSetDir,
          options,
          Costs.find(this.costName),
          this.sender(task, true),
        );
      return {
        train: {
          ID,
          creature: exportJSONWithRuntimeIds(creature),
          error,
          trace,
          compact,
          timedOut,
          bestMeasure,
        },
      };
    } finally {
      creature.dispose();
    }
  }

  /** Searches for structural improvements of a creature. */
  discover(creature: Creature, config: NeatConfig): Promise<ResponseData> {
    const json = creature.exportJSON();
    const { taskID, response } = this.dispatch(
      "discover",
      (task) => this.discoverNow(task, json, config),
      CreatureUtil.makeUUID(creature),
    );
    getLogger().info(`[worker-${this.workerID}] discovery is task ${taskID}`);
    return response;
  }

  private async discoverNow(
    task: Task,
    json: CreatureExport,
    config: NeatConfig,
  ): Promise<Outcome> {
    const creature = Creature.fromJSON(json);
    try {
      const result = await recordDirectory(creature, this.dataSetDir, config, {
        sendBy: this.sender(task, true),
        stop: () => (task.givenUp ?? this.closed)?.message,
        enter: () => {
          task.searches++;
          return () => void task.searches--;
        },
      });
      // Issue #3790: this is the folder that the search itself used.
      const checkpoint = await persistDiscoverResultCheckpointOrReport(
        result,
        discoverResultCheckpointPath(
          CreatureUtil.makeUUID(creature),
          config.discoveryBaseDirectory,
        ),
      );
      const found = result.removalCandidates?.length ?? 0;
      const discover = buildDiscoverResponsePayload(result, {
        resultCheckpointPath: checkpoint,
      });
      clearDiscoverResultForGC(result);
      const kept = discover.removalCandidates?.length ?? 0;
      if (config.log && found > kept) {
        getLogger().info(
          `[worker-${this.workerID}] kept ${kept} of ${found} removal ` +
            `candidates (all are in ${checkpoint ?? "no file"})`,
        );
      }
      return { discover };
    } finally {
      creature.dispose();
    }
  }

  /** Crosses two creatures (Issue #1026). */
  breed(
    mother: Creature,
    father: Creature,
    options: CrossoverOptions,
  ): Promise<ResponseData> {
    // Drawn here, so that the threads have no say in who gets which.
    const seed = seedForElsewhere();
    const parents = [mother.exportJSON(), father.exportJSON()];
    return this.dispatch("breed", async (task) => {
      const lines = await this.sender(task)("breeding.child", [{
        call: "breeding.child",
        creature: null,
        parents: [{}, {}],
        motherScore: scoreText(mother.score),
        options,
        seed,
      }, ...parents]);
      const { readMs, crossMs } = lines.next().value as {
        readMs: number;
        crossMs: number;
      };
      const offspring = lines.next().value as CreatureExport | undefined;
      if (!offspring) return { breed: { success: false } };
      return {
        breed: {
          offspring,
          success: true,
          subPhaseTiming: {
            parentSelectionMs: 0,
            alignmentCrossoverMs: crossMs,
            postBreedingRepairMs: readMs,
            offspringCount: 1,
          },
        },
      };
    }).response;
  }

  /** Whether a task has no answer yet. */
  isBusy(): boolean {
    return this.pending.size > 0;
  }

  /** How many tasks have no answer yet. */
  getPendingTaskCount(): number {
    return this.pending.size;
  }

  /** How long this lane has had something to do, in milliseconds. */
  getCumulativeBusyMs(): number {
    return this.busyMs + (this.isBusy() ? Date.now() - this.busySinceMs : 0);
  }

  /** Whether a discovery waits or runs, one that was given up included. */
  hasDiscoveryInFlight(): boolean {
    return [...this.pending.values(), ...this.stillRunning()]
      .some(({ kind }) => kind === "discover");
  }

  /** Whether it can be given work: not once it was quarantined (GRQ #4489). */
  isHealthy(): boolean {
    return this.healthy;
  }

  /**
   * Why a training that missed its deadline did: `fallback`, unless it never got to
   * start.
   */
  trainingTimeoutReason(taskID: number, fallback: string): string {
    const task = this.pending.get(taskID);
    if (!task || this.hasStarted(task)) return fallback;
    return `training task ${task.label ?? taskID} was queued and had not ` +
      "started before its response deadline";
  }

  /**
   * Gives up on a task: its promise is rejected with a
   * {@link WorkerTaskCancelledError}, and what runs of it is asked to stop
   * (GRQ #4489).
   *
   * @param cause - The fault behind it, when there is one.
   * @returns Whether there was anything to give up.
   */
  cancelTask(taskID: number, reason: string, cause?: Error): boolean {
    const task = this.pending.get(taskID);
    if (!task) return false;
    const error = new WorkerTaskCancelledError({
      taskID,
      workerID: this.workerID,
      elapsedMs: Date.now() - task.givenAtMs,
      reason,
      cause,
    });
    getLogger().warn(error.message);
    this.giveUp(task, error);
    this.end(taskID);
    task.reject(error);
    return true;
  }

  /**
   * Gives up on every task. One with a label is told that it was in the way of what
   * `reason` is about, because it did nothing wrong itself (Issue #4095).
   */
  private cancelAllTasks(reason: string, cause?: Error): void {
    for (const [taskID, task] of [...this.pending]) {
      const { label } = task;
      const why = label === undefined ? reason : (
        `task ${label} was ${
          this.hasStarted(task) ? "running" : "queued"
        } on ` +
        `worker-${this.workerID} when it was quarantined, so it never got a ` +
        `result of its own: ${reason}`
      );
      this.cancelTask(taskID, why, cause);
    }
  }

  /**
   * Takes this lane out of service, because a task of it did not come back in time,
   * and gives up on the others that it has (GRQ #4489). The threads go on with the
   * work of the other lanes.
   */
  quarantine(reason: string, cause?: Error): void {
    if (!this.healthy) return;
    this.healthy = false;
    getLogger().warn(
      `[worker-${this.workerID}] quarantined — ${reason}; it will not be ` +
        "given further work (GRQ #4489)",
    );
    this.close(`it was quarantined: ${reason}`);
    this.cancelAllTasks(reason, cause);
  }

  /** Takes no more tasks, and asks the discoveries that run to stop. */
  beginTeardown(): void {
    this.close("the run is ending");
  }

  /**
   * Gives up on all tasks and waits until nothing of them runs. Their promises stay
   * open, for the run no longer looks at them.
   *
   * @returns Whether that was so within `timeoutMS`.
   */
  async awaitNativeIdle(timeoutMS: number): Promise<boolean> {
    const until = Date.now() + timeoutMS;
    this.withdraw();
    while (this.stillRunning().length > 0) {
      const left = until - Date.now();
      if (left <= 0) return false;
      // deno-lint-ignore no-await-in-loop
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(left, LOOK_EVERY))
      );
    }
    return true;
  }

  /** Ends the lane. What it still had to do is lost, and the log says so. */
  terminate(): void {
    this.beginTeardown();
    this.withdraw();
    if (!this.isBusy()) return;
    const lost = [...this.pending.keys()];
    getLogger().warn(
      `[worker-${this.workerID}] terminated with ${lost.length} task(s) still ` +
        `in flight (${lost.join(", ")}) — their results are lost (GRQ #4489)`,
    );
    for (const taskID of lost) this.end(taskID);
  }

  /** Does `work`, and answers with what came of it, a failure included. */
  private dispatch(
    kind: TaskKind,
    work: (task: Task) => Promise<Outcome>,
    label?: string,
  ): { taskID: number; response: Promise<ResponseData> } {
    const taskID = this.nextTaskID++;
    const { promise: response, resolve, reject } = Promise.withResolvers<
      ResponseData
    >();
    if (this.closed) {
      reject(this.closed);
      return { taskID, response };
    }
    const now = Date.now();
    const task: Task = {
      kind,
      label,
      givenAtMs: now,
      beganAtMs: now,
      searches: 0,
      reject,
    };
    if (!this.isBusy()) this.busySinceMs = now;
    this.pending.set(taskID, task);

    const answer = (outcome: Outcome & Pick<ResponseData, "error">) => {
      if (task.givenUp) return;
      this.end(taskID);
      resolve({ taskID, duration: Date.now() - task.beganAtMs, ...outcome });
    };
    work(task).then(answer, (error) => {
      if (kind !== "evaluate") return answer(failure(kind, toError(error)));
      if (task.givenUp) return;
      this.end(taskID);
      reject(error);
    });
    return { taskID, response };
  }

  /** What makes the calls of a `task` on the threads. */
  private sender(task: Task, long = false): Sender {
    return (call, lines) => {
      if (task.givenUp) return Promise.reject(task.givenUp);
      task.job = this.threads.submit(call, lines, long);
      return task.job.answer;
    };
  }

  private close(why: string): void {
    this.closed ??= new Error(
      `worker-${this.workerID} takes no more tasks: ${why}`,
    );
  }

  private giveUp(task: Task, reason: Error): void {
    task.givenUp = reason;
    task.job?.giveUp(reason);
    this.givenUp.add(task);
  }

  /** Gives up on all tasks without telling who waits for them. */
  private withdraw(): void {
    for (const task of this.pending.values()) {
      if (!task.givenUp) {
        this.giveUp(task, new Error("the run ended before its task did"));
      }
    }
  }

  private end(taskID: number): void {
    this.pending.delete(taskID);
    if (!this.isBusy()) this.busyMs += Date.now() - this.busySinceMs;
  }

  private hasStarted({ job }: Task): boolean {
    return job !== undefined && job.place() !== "waiting";
  }

  /** The tasks that were given up and still run. */
  private stillRunning(): Task[] {
    for (const task of this.givenUp) {
      if (task.searches === 0 && task.job?.place() !== "running") {
        this.givenUp.delete(task);
      }
    }
    return [...this.givenUp];
  }
}

/** The answer to a task that failed (Issue #1761). */
function failure(
  kind: Exclude<TaskKind, "evaluate">,
  cause: Error,
): Outcome & Pick<ResponseData, "error"> {
  const { name, message, stack } = cause;
  const error = { name, message, stack };
  switch (kind) {
    case "discover":
      return { error, discover: { ID: "error" } };
    case "breed":
      return { error, breed: { success: false } };
    case "train":
      // Without a creature: one made up here would hide why (Issue #3780).
      return { error };
  }
}
