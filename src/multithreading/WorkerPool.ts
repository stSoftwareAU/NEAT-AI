/**
 * Issue #1290 - Work-stealing worker pool for load balancing
 *
 * A worker pool implementation that uses work-stealing queues for
 * better load distribution across workers. Each worker maintains
 * a local deque of tasks, and idle workers can "steal" tasks from
 * busy workers' queues.
 *
 * Key features:
 * - Work-stealing queues per worker
 * - Smarter worker selection based on queue size and estimated workload
 * - Statistics tracking for monitoring load balancing effectiveness
 * - Bulk steal operations for efficient rebalancing
 *
 * @example
 * ```ts
 * const pool = new WorkerPool(workers);
 *
 * // Select least-loaded worker for new task
 * const worker = pool.selectWorker();
 *
 * // Queue task to worker
 * pool.queueTask(worker, task);
 *
 * // Idle worker can steal work
 * const stolen = pool.stealWork(idleWorker);
 * ```
 */
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { WorkStealingQueue } from "@multithreading/WorkStealingQueue.ts";

/**
 * Statistics about the worker pool state.
 */
export interface WorkerPoolStats {
  /** Total number of workers in the pool */
  totalWorkers: number;
  /** Number of workers currently busy */
  busyWorkers: number;
  /** Number of workers currently idle */
  idleWorkers: number;
  /** Total number of tasks queued across all workers */
  totalQueuedTasks: number;
  /** Number of steal attempts */
  stealAttempts: number;
  /** Number of successful steals */
  successfulSteals: number;
  /** Steal success rate (0-1) */
  stealSuccessRate: number;
}

/**
 * Manages a pool of workers with work-stealing capabilities.
 *
 * This class replaces the simple random worker selection with a
 * more sophisticated approach that considers queue sizes and
 * enables work stealing for better load balancing.
 */
export class WorkerPool<T = unknown> {
  /** The workers in the pool */
  private workers: WorkerHandler[];

  /** Work-stealing queues for each worker */
  private queues: Map<WorkerHandler, WorkStealingQueue<T>> = new Map();

  /** Statistics tracking */
  private stealAttempts = 0;
  private successfulSteals = 0;

  /**
   * Creates a new worker pool.
   *
   * @param workers - Array of worker handlers to manage
   */
  constructor(workers: WorkerHandler[]) {
    this.workers = workers;

    // Initialise a work-stealing queue for each worker
    for (const worker of workers) {
      this.queues.set(worker, new WorkStealingQueue<T>());
    }
  }

  /**
   * Returns the number of workers in the pool.
   */
  getWorkerCount(): number {
    return this.workers.length;
  }

  /** Whether this pool contains a worker that may still receive work. */
  hasHealthyWorker(): boolean {
    return this.workers.some((worker) => worker.isHealthy());
  }

  /**
   * Returns the number of workers currently processing tasks.
   *
   * Issue #2312: Exposes active worker count for per-phase utilisation
   * diagnostics. A worker is considered "active" when its `isBusy()` flag
   * is true (i.e. it has one or more in-flight tasks).
   */
  getActiveWorkerCount(): number {
    let active = 0;
    for (const worker of this.workers) {
      if (worker.isBusy()) {
        active++;
      }
    }
    return active;
  }

  /**
   * Returns the aggregate cumulative busy time (ms) across all workers in
   * the pool.
   *
   * Issue #2330: Callers snapshot this value at the start and end of each
   * generation to compute per-generation busy/idle throughput metrics with
   * zero per-task overhead. The underlying counter is maintained by
   * `WorkerHandlerBase` via idle↔busy transitions.
   */
  getTotalBusyMs(): number {
    let total = 0;
    for (const worker of this.workers) {
      total += worker.getCumulativeBusyMs();
    }
    return total;
  }

  /**
   * Selects the best worker for a new task.
   *
   * Selection strategy:
   * 1. If any workers are not busy, prefer them (round-robin among idle)
   * 2. If all workers are busy, select the one with the least in-flight load
   *    (queued tasks plus dispatched-but-unsettled tasks; see
   *    `findLeastLoadedWorker`)
   *
   * This replaces the random + linear scan approach with a more
   * intelligent selection based on actual workload.
   *
   * Training avoids workers with discovery in flight when another healthy
   * worker exists. If all workers in a multiple-worker pool have discovery,
   * defer training. A sole healthy worker can share the isolate when there is
   * no healthy alternative in another pool either.
   *
   * @returns The selected worker, or undefined if no workers exist
   */
  selectWorker(
    kind?: "train",
    hasHealthyAlternative = false,
  ): WorkerHandler | undefined {
    let selectable = this.selectableWorkers();
    if (
      kind === "train" &&
      (selectable.length > 1 || hasHealthyAlternative)
    ) {
      selectable = selectable.filter((worker) =>
        !worker.hasDiscoveryInFlight()
      );
    }
    if (selectable.length === 0) {
      return undefined;
    }

    // First pass: find any non-busy worker
    for (const worker of selectable) {
      if (!worker.isBusy()) {
        return worker;
      }
    }

    // All workers are busy - select the one with least in-flight load
    // (queue size plus pending tasks)
    return this.findLeastLoadedWorker(selectable);
  }

  /**
   * Selects a worker for a short task which the caller waits on, such as a
   * compaction (Issue #4316). Workers running a long task or with a discovery
   * in flight are excluded: the compaction is synchronous, so it would hold up
   * a training reply past its watchdog deadline, and a discovery could hold up
   * the compaction for the rest of the run.
   *
   * @returns The first idle eligible worker, else the least loaded one, or
   *   undefined when none is eligible
   */
  selectShortTaskWorker(): WorkerHandler | undefined {
    const eligible = this.selectableWorkers().filter((worker) =>
      !worker.hasDiscoveryInFlight() && !worker.isRunningLongTask()
    );
    return eligible.find((worker) => !worker.isBusy()) ??
      this.findLeastLoadedWorker(eligible);
  }

  /**
   * The workers that may still be given work (GRQ #4489).
   *
   * A quarantined worker crashed or swallowed a task past its deadline;
   * handing it the next creature buys another stuck task. It is skipped
   * entirely rather than ranked last — no worker is better than a wedged one,
   * and the caller already reports "no workers available" loudly.
   */
  private selectableWorkers(): WorkerHandler[] {
    return this.workers.filter((worker) => worker.isHealthy());
  }

  /**
   * Selects a worker based on estimated workload rather than task count.
   *
   * This enables smarter selection when tasks have varying durations.
   *
   * @param estimator - Function to estimate task duration
   * @returns The selected worker, or undefined if no workers exist
   */
  selectWorkerByWorkload(
    estimator: (task: T) => number,
  ): WorkerHandler | undefined {
    const selectable = this.selectableWorkers();
    if (selectable.length === 0) {
      return undefined;
    }

    // First pass: find any non-busy worker
    for (const worker of selectable) {
      if (!worker.isBusy()) {
        return worker;
      }
    }

    // All workers are busy - select the one with lowest estimated workload
    let bestWorker: WorkerHandler | undefined;
    let lowestWorkload = Infinity;

    for (const worker of selectable) {
      const queue = this.queues.get(worker);
      if (queue) {
        const workload = queue.getEstimatedWorkload(estimator);
        if (workload < lowestWorkload) {
          lowestWorkload = workload;
          bestWorker = worker;
        }
      }
    }

    return bestWorker ?? selectable[0];
  }

  /**
   * Finds the selectable worker with the least in-flight load.
   *
   * Load is the queue size plus `getPendingTaskCount()` (tasks dispatched to
   * the worker that have not yet settled). The pending term is required:
   * `scheduleTraining` and `scheduleDiscovery` dispatch straight to the worker
   * and never queue, so queue size alone reads 0 for every busy worker and
   * every task piles onto the first one. Ties keep the first selectable worker.
   *
   * @returns The least-loaded worker
   */
  private findLeastLoadedWorker(
    selectable: WorkerHandler[],
  ): WorkerHandler | undefined {
    let bestWorker: WorkerHandler | undefined;
    let leastLoad = Infinity;

    for (const worker of selectable) {
      const queue = this.queues.get(worker);
      const load = (queue?.size() ?? 0) + worker.getPendingTaskCount();
      if (load < leastLoad) {
        leastLoad = load;
        bestWorker = worker;
      }
    }

    return bestWorker;
  }

  /**
   * Finds the worker with the largest queue.
   *
   * @param exclude - Optional worker to exclude from consideration
   * @returns The busiest worker, or undefined if all queues are empty
   */
  findBusiestWorker(exclude?: WorkerHandler): WorkerHandler | undefined {
    let busiestWorker: WorkerHandler | undefined;
    let largestQueue = 0;

    for (const worker of this.workers) {
      if (worker === exclude) continue;

      const queue = this.queues.get(worker);
      const size = queue?.size() ?? 0;
      if (size > largestQueue) {
        largestQueue = size;
        busiestWorker = worker;
      }
    }

    return busiestWorker;
  }

  /**
   * Adds a task to a worker's queue.
   *
   * @param worker - The worker to queue the task to
   * @param task - The task to queue
   */
  queueTask(worker: WorkerHandler, task: T): void {
    const queue = this.queues.get(worker);
    if (queue) {
      queue.pushBack(task);
    }
  }

  /**
   * Removes and returns a task from a worker's queue.
   *
   * @param worker - The worker to dequeue from
   * @returns The next task, or undefined if the queue is empty
   */
  dequeueTask(worker: WorkerHandler): T | undefined {
    const queue = this.queues.get(worker);
    return queue?.popFront();
  }

  /**
   * Gets the number of tasks in a worker's queue.
   *
   * @param worker - The worker to check
   * @returns The queue size
   */
  getQueueSize(worker: WorkerHandler): number {
    const queue = this.queues.get(worker);
    return queue?.size() ?? 0;
  }

  /**
   * Gets the total number of tasks queued across all workers.
   *
   * @returns Total queued task count
   */
  getTotalQueuedTasks(): number {
    let total = 0;
    for (const queue of this.queues.values()) {
      total += queue.size();
    }
    return total;
  }

  /**
   * Clears a worker's queue.
   *
   * @param worker - The worker whose queue to clear
   */
  clearQueue(worker: WorkerHandler): void {
    const queue = this.queues.get(worker);
    queue?.clear();
  }

  /**
   * Clears all worker queues.
   */
  clearAllQueues(): void {
    for (const queue of this.queues.values()) {
      queue.clear();
    }
  }

  /**
   * Attempts to steal work from the busiest worker for an idle worker.
   *
   * This is the core work-stealing operation. An idle worker calls this
   * to take tasks from a busy worker's queue, improving load balance.
   *
   * @param idleWorker - The worker that wants to steal work
   * @returns Array of stolen tasks (may be empty if no work to steal)
   */
  stealWork(idleWorker: WorkerHandler): T[] {
    const busiestWorker = this.findBusiestWorker(idleWorker);
    if (!busiestWorker) {
      return [];
    }

    const busiestQueue = this.queues.get(busiestWorker);
    const idleQueue = this.queues.get(idleWorker);

    if (!busiestQueue || !idleQueue) {
      return [];
    }

    // Steal half of the tasks from the busiest worker
    const stolen = busiestQueue.stealHalf();

    // Add stolen tasks to the idle worker's queue
    for (const task of stolen) {
      idleQueue.pushBack(task);
    }

    // Track statistics
    this.recordStealAttempt(stolen.length > 0);

    return stolen;
  }

  /**
   * Records a steal attempt for statistics.
   *
   * @param successful - Whether the steal was successful
   */
  recordStealAttempt(successful: boolean): void {
    this.stealAttempts++;
    if (successful) {
      this.successfulSteals++;
    }
  }

  /**
   * Gets the total number of steal attempts.
   */
  getStealAttempts(): number {
    return this.stealAttempts;
  }

  /**
   * Gets the number of successful steals.
   */
  getSuccessfulSteals(): number {
    return this.successfulSteals;
  }

  /**
   * Gets the steal success rate.
   *
   * @returns Success rate between 0 and 1, or 0 if no attempts
   */
  getStealSuccessRate(): number {
    if (this.stealAttempts === 0) {
      return 0;
    }
    return this.successfulSteals / this.stealAttempts;
  }

  /**
   * Returns the workers that are currently idle (not busy) and have no
   * queued tasks.
   *
   * Issue #2313: Used to identify heavy-pool workers that can temporarily
   * assist the fast pool during fitness evaluation and breeding phases.
   */
  getIdleWorkers(): WorkerHandler[] {
    const idle: WorkerHandler[] = [];
    for (const worker of this.selectableWorkers()) {
      if (!worker.isBusy()) {
        const queue = this.queues.get(worker);
        if (!queue || queue.size() === 0) {
          idle.push(worker);
        }
      }
    }
    return idle;
  }

  /**
   * Gets comprehensive statistics about the pool state.
   */
  getStats(): WorkerPoolStats {
    let busyWorkers = 0;
    for (const worker of this.workers) {
      if (worker.isBusy()) {
        busyWorkers++;
      }
    }

    return {
      totalWorkers: this.workers.length,
      busyWorkers,
      idleWorkers: this.workers.length - busyWorkers,
      totalQueuedTasks: this.getTotalQueuedTasks(),
      stealAttempts: this.stealAttempts,
      successfulSteals: this.successfulSteals,
      stealSuccessRate: this.getStealSuccessRate(),
    };
  }
}
