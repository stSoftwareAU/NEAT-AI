/**
 * Runs fine-tune's compaction in a worker isolate (Issue #4316).
 *
 * The variants compaction is one synchronous core call, about 26 s on fleet
 * creatures. The main thread builds the request and turns the answer into
 * Creatures; only the core call runs in the worker.
 *
 * @module
 */
import type { Creature } from "@creature";
import type { CompactVariants } from "@compact/CompactVariants.ts";
import {
  compactVariantsFromAnswer,
  compactVariantsRequest,
} from "@compact/CompactCreature.ts";
import type { Neat } from "@neat/Neat.ts";
import { toErrorMessage } from "@utils/ErrorSerialisation.ts";
import { getLogger } from "@utils/Logger.ts";

/**
 * Sends a compaction of `creature` off the main thread. Resolves to a thunk
 * which builds the candidates, so the caller chooses when that runs on the main
 * thread. Undefined when no worker can take it, and the caller compacts inline.
 */
export type CompactOffThread = (
  creature: Creature,
  feedbackLoop: boolean,
) => Promise<() => CompactVariants> | undefined;

/**
 * A failed worker compaction leaves this fine-tune without compaction
 * candidates. It is not retried inline, which would bring the freeze back.
 */
function withoutCandidates(cause: string): () => CompactVariants {
  getLogger().error(
    `[fine-tune] worker compaction failed, so this fine-tune has no ` +
      `compaction candidates (Issue #4316): ${cause}`,
  );
  return () => ({});
}

/**
 * Compacts on a worker of the run's pools. The fast pool's
 * `selectShortTaskWorker()` is used, unless it has none or a busy one and the
 * heavy pool's is idle. The worker is selected at each call.
 */
export function compactOnWorkerPool(
  neat: Pick<Neat, "fastWorkerPool" | "heavyWorkerPool">,
): CompactOffThread {
  return (creature, feedbackLoop) => {
    let worker = neat.fastWorkerPool.selectShortTaskWorker();
    if (!worker || worker.isBusy()) {
      const heavy = neat.heavyWorkerPool.selectShortTaskWorker();
      if (heavy && (!worker || !heavy.isBusy())) worker = heavy;
    }
    if (!worker) return undefined;

    const request = compactVariantsRequest(creature, feedbackLoop);
    return worker.compactVariants(request).then(
      (response) => {
        if (response.error || !response.compactVariants) {
          return withoutCandidates(
            response.error?.message ?? "the reply carried no answer",
          );
        }
        const { answer } = response.compactVariants;
        return () => compactVariantsFromAnswer(request, answer);
      },
      (error) => withoutCandidates(toErrorMessage(error)),
    );
  };
}
