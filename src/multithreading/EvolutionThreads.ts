/**
 * The threads that the work of an evolution is done on. They are Rust's own, in
 * `neat-ai/src/threads.rs`: scoring, breeding, training and discovery each make a
 * call of the library, and it is answered on the first thread that is free.
 *
 * A thread that is stuck in native code cannot be ended, here no more than in a
 * worker. It holds nothing of this process's JavaScript, though: whatever it was
 * working on was given up, its answer goes nowhere, and it does not keep the
 * process from exiting.
 *
 * @module EvolutionThreads
 */

import { DiscoveryError } from "@errors/DiscoveryError.ts";
import {
  callNeatAi,
  failed,
  type Failure,
  send,
  sendAsync,
} from "@utils/NeatAiLibrary.ts";

/** How long one wait for a result may take, in milliseconds. */
const LONGEST_WAIT = 1_000;

/** Jobs that may wait in Rust, for each thread. The rest wait here. */
const WAITING_FOR_EACH = 4;

/** What {@link EvolutionThreads} is started with. */
export interface EvolutionThreadLimits {
  /** Threads to start. */
  threads: number;
  /** How many of them may do long jobs, like a training, at a time. */
  long: number;
}

/** A call that was given to the threads. */
export interface ThreadJob {
  /** The lines of its answer. */
  readonly answer: Promise<Generator<unknown>>;
  /**
   * Gives the job up: `answer` fails with `reason`, and a call that is under way is
   * asked to stop. Does nothing once there is an answer.
   */
  giveUp(reason: Error): void;
  /** Where the call is. One that was given up is `running` until it comes back. */
  place(): "waiting" | "running" | "over";
}

/** A job, as it is kept here. */
interface Job {
  call: string;
  lines: unknown[];
  long: boolean;
  /** Its number, once Rust has it. */
  number?: number;
  /** Whether it has its answer, or was given up. */
  isOver: boolean;
  resolve: (lines: Generator<unknown>) => void;
  reject: (error: Error) => void;
}

/** What `threads.next` says before the job's own answer. */
interface Next {
  job?: number;
  failure?: Failure;
}

/** A pool of Rust threads, for as long as one evolution runs. */
export class EvolutionThreads {
  /** How many threads there are. */
  readonly threads: number;
  /** Why the others that were asked for did not start. */
  readonly refused: readonly string[];

  private readonly pool: number;
  /** The jobs that Rust has, by number. */
  private readonly given = new Map<number, Job>();
  /** The jobs that found it full, in order. */
  private readonly held: Job[] = [];
  private isTaking = false;
  private isStopped = false;

  /** @throws DiscoveryError when not one thread could be started. */
  constructor({ threads, long }: EvolutionThreadLimits) {
    const started = callNeatAi<
      { pool: number; threads: number; refused: string[] }
    >("threads.start", { threads, long, waiting: threads * WAITING_FOR_EACH });
    this.pool = started.pool;
    this.threads = started.threads;
    this.refused = started.refused;
  }

  /**
   * Has `call` answered on one of the threads. `lines` are what
   * `NeatAiLibrary.ts` sends for it.
   *
   * @param long - Whether it goes on for minutes, like a training. Such jobs leave
   *   a thread for the others.
   */
  submit(call: string, lines: unknown[], long = false): ThreadJob {
    const { promise: answer, resolve, reject } = Promise.withResolvers<
      Generator<unknown>
    >();
    const job: Job = { call, lines, long, isOver: false, resolve, reject };
    if (this.held.length > 0 || !this.give(job)) this.held.push(job);
    return {
      answer,
      giveUp: (reason) => this.giveUp(job, reason),
      place: () => this.place(job),
    };
  }

  /**
   * Ends the threads. Jobs without an answer fail, and those that run are asked to
   * stop. Gives back how many still ran after `waitMs`.
   */
  stop(waitMs = 0): number {
    if (this.isStopped) return 0;
    const reason = new DiscoveryError("the threads were stopped", "FFI_CRASH");
    for (const job of [...this.given.values(), ...this.held]) {
      this.giveUp(job, reason);
    }
    this.isStopped = true;
    const { running } = callNeatAi<{ running: number }>("threads.stop", {
      pool: this.pool,
      waitMs,
    });
    return running;
  }

  /** Gives Rust the `job`, or fails it. Returns false when it has no room. */
  private give(job: Job): boolean {
    try {
      if (this.isStopped) throw refusal(job.call, "closed");
      const submit = {
        call: "threads.submit",
        pool: this.pool,
        long: job.long,
      };
      const { job: number, refused } = send(submit.call, [
        submit,
        ...job.lines,
      ]).next().value as { job?: number; refused?: string };
      if (refused === "full") return false;
      if (number === undefined) throw refusal(job.call, refused);
      job.number = number;
      job.lines = [];
      this.given.set(number, job);
      this.take();
    } catch (error) {
      this.fail(job, error as Error);
    }
    return true;
  }

  private giveUp(job: Job, reason: Error): void {
    if (job.isOver) return;
    this.fail(job, reason);
    if (job.number === undefined) {
      this.held.splice(this.held.indexOf(job), 1);
    } else {
      this.given.delete(job.number);
      const cancel = { pool: this.pool, job: job.number };
      callNeatAi("threads.cancel", cancel);
    }
    this.giveHeld();
  }

  private place(job: Job): ReturnType<ThreadJob["place"]> {
    if (job.number === undefined) return job.isOver ? "over" : "waiting";
    if (this.isStopped) return "over";
    const { is } = callNeatAi<{ is: string }>("threads.place", {
      pool: this.pool,
      job: job.number,
    });
    return is === "waiting" || is === "running" ? is : "over";
  }

  private giveHeld(): void {
    while (this.held.length > 0 && this.give(this.held[0])) this.held.shift();
  }

  /** Takes one result after another, until every job has had its answer. */
  private async take(): Promise<void> {
    if (this.isTaking) return;
    this.isTaking = true;
    try {
      while (this.given.size > 0) {
        const wait = { call: "threads.next", pool: this.pool };
        // deno-lint-ignore no-await-in-loop
        const lines = await sendAsync(wait.call, [
          { ...wait, waitMs: LONGEST_WAIT },
        ]);
        this.answer(lines.next().value as Next, lines);
      }
    } catch (error) {
      for (const job of this.given.values()) this.fail(job, error as Error);
      this.given.clear();
    } finally {
      this.isTaking = false;
    }
  }

  private answer({ job: number, failure }: Next, lines: Generator<unknown>) {
    if (number === undefined) return;
    const job = this.given.get(number);
    // One that was given up while its result was on the way.
    if (job === undefined) return;
    this.given.delete(number);
    if (failure === undefined) {
      job.isOver = true;
      job.resolve(lines);
    } else {
      this.fail(job, failed(job.call, failure));
    }
    this.giveHeld();
  }

  private fail(job: Job, error: Error): void {
    job.isOver = true;
    job.reject(error);
  }
}

function refusal(call: string, refused?: string): DiscoveryError {
  const why = refused === "stuck"
    ? "every thread for it is held by work that was given up"
    : "the threads were stopped";
  return new DiscoveryError(`${call} refused: ${why}`, "FFI_CRASH");
}
