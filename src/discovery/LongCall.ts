/**
 * Calls of the Rust library that go on for minutes. What they log is passed on
 * meanwhile, and they can be told to stop.
 *
 * @module LongCall
 */

import {
  discoveryTeardownReason,
  enterDiscoveryNativeCall,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** How often to look at what a call logs, in milliseconds. */
const LOOK_EVERY = 250;

interface Look {
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
  progress?: [done: number, all: number];
  /** Whether a step that the call gave up still runs after its answer. */
  running?: boolean;
}

/** What a call can be told while it goes on. */
export interface LongCallNews {
  /**
   * Told that the call begins. What it gives back is called once nothing of it runs
   * any more, which can be after the answer.
   */
  enter?: () => () => void;
  /** The memory that Deno holds. */
  usage?: () => object;
  /** Stops the call. It also stops when this worker is about to end. */
  signal?: AbortSignal;
  /** Looked at every so often. It stops the call once it gives a reason. */
  stop?: () => string | undefined;
  /** Told how much is done and how much there is to do, when that changed. */
  onProgress?: (done: number, all: number) => void;
}

/** Makes a call that goes on for a while. `make` gives it the name `run`. */
export async function longCall<Answer>(
  make: (run: string) => Promise<Answer>,
  { enter, usage, signal, stop, onProgress }: LongCallNews = {},
): Promise<Answer> {
  const run = crypto.randomUUID();
  const look = (end: boolean) => {
    const { lines, progress, running } = callNeatAi<Look>("discovery.look", {
      run,
      usage: usage?.(),
      stop: discoveryTeardownReason() ??
        (signal?.aborted ? "the caller asked to" : stop?.()),
      end,
    });
    for (const { level, text } of lines) getLogger()[level](text);
    if (progress) onProgress?.(...progress);
    return running === true;
  };
  const lookNow = () => void look(false);
  if (signal?.aborted) lookNow();
  signal?.addEventListener("abort", lookNow);
  // The end of the worker waits for steps that the call gave up, too. When that
  // end has begun, the call is refused.
  const leaveWorker = enterDiscoveryNativeCall();
  const leaveCaller = enter?.();
  const leave = () => {
    leaveWorker?.();
    leaveCaller?.();
  };
  const looks = setInterval(lookNow, LOOK_EVERY);
  try {
    return await make(run);
  } finally {
    clearInterval(looks);
    signal?.removeEventListener("abort", lookNow);
    lookUntilOver(() => look(true), leave);
  }
}

/** Looks after what still runs once a call has answered, and then `leave`s. */
export function lookUntilOver(look: () => boolean, leave: () => void): void {
  let running = false;
  try {
    running = look();
  } finally {
    if (running) {
      Deno.unrefTimer(
        setTimeout(() => lookUntilOver(look, leave), LOOK_EVERY),
      );
    } else {
      leave();
    }
  }
}
