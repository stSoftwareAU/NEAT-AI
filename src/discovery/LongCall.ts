/**
 * Calls of the Rust library that go on for minutes. What they log is passed on
 * meanwhile, and they can be told to stop.
 *
 * @module LongCall
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  discoveryTeardownReason,
  enterDiscoveryNativeCall,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi, callNeatAiAboutAsync } from "@utils/NeatAiLibrary.ts";

/** How often to look at what a call logs, in milliseconds. */
const LOOK_EVERY = 250;

interface Look {
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
  /** Whether a step that the call gave up still runs after its answer. */
  running?: boolean;
}

/** What a call can be told while it goes on. */
export interface LongCallNews {
  /** The memory that Deno holds. */
  usage?: () => object;
  /** Stops the call. It also stops when this worker is about to end. */
  signal?: AbortSignal;
}

/**
 * Makes `call`, which is about `creature` and goes on for a while. The creatures
 * of the answer come apart from it.
 */
export async function longCall<Answer>(
  call: "discovery.discover" | "discovery.run" | "discovery.replay",
  creature: CreatureExport,
  fields: Record<string, unknown>,
  { usage, signal }: LongCallNews = {},
): Promise<{ answer: Answer; creatures: Iterator<CreatureExport> }> {
  const run = crypto.randomUUID();
  const look = (end: boolean) => {
    const { lines, running } = callNeatAi<Look>("discovery.look", {
      run,
      usage: usage?.(),
      stop: discoveryTeardownReason() ??
        (signal?.aborted ? "the caller asked to" : undefined),
      end,
    });
    for (const { level, text } of lines) getLogger()[level](text);
    return running === true;
  };
  const lookNow = () => void look(false);
  if (signal?.aborted) lookNow();
  signal?.addEventListener("abort", lookNow);
  // The end of the worker waits for steps that the call gave up, too. When that
  // end has begun, the call is refused.
  const leave = enterDiscoveryNativeCall() ?? (() => {});
  const looks = setInterval(lookNow, LOOK_EVERY);
  try {
    return await callNeatAiAboutAsync<Answer>(call, creature, {
      run,
      ...fields,
    });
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
