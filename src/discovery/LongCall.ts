/**
 * Calls of the Rust library that go on for minutes. What they log is passed on
 * meanwhile, and they can be told to stop.
 *
 * @module LongCall
 */

import { discoveryTeardownReason } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi, callNeatAiAsync } from "@utils/NeatAiLibrary.ts";

/** How often to look at what a call logs, in milliseconds. */
const LOOK_EVERY = 250;

interface Look {
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/** What a call can be told while it goes on. */
export interface LongCallNews {
  /** The memory that Deno holds. */
  usage?: () => object;
  /** Stops the call. It also stops when this worker is about to end. */
  signal?: AbortSignal;
  /** Looked at every so often. It stops the call once it gives a reason. */
  stop?: () => string | undefined;
}

/** Makes `call`, which goes on for a while. */
export async function longCall<Answer>(
  call:
    | "discovery.discover"
    | "discovery.run"
    | "discovery.replay"
    | "tuning.result"
    | "tuning.tune",
  fields: Record<string, unknown>,
  { usage, signal, stop }: LongCallNews = {},
): Promise<Answer> {
  const run = crypto.randomUUID();
  const look = (end: boolean) => {
    const { lines } = callNeatAi<Look>("discovery.look", {
      run,
      usage: usage?.(),
      stop: discoveryTeardownReason() ??
        (signal?.aborted ? "the caller asked to" : stop?.()),
      end,
    });
    for (const { level, text } of lines) getLogger()[level](text);
  };
  const lookNow = () => look(false);
  if (signal?.aborted) lookNow();
  signal?.addEventListener("abort", lookNow);
  const looks = setInterval(lookNow, LOOK_EVERY);
  try {
    return await callNeatAiAsync<Answer>(call, { run, ...fields });
  } finally {
    clearInterval(looks);
    signal?.removeEventListener("abort", lookNow);
    look(true);
  }
}
