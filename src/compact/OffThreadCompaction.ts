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
 * The candidates of a failed worker compaction are lost. It is not retried
 * inline, which would bring the freeze back. The failure may arrive after the
 * fine-tune stopped waiting, so the log message makes no claim about that.
 */
function withoutCandidates(cause: string): () => CompactVariants {
  getLogger().error(
    `[fine-tune] worker compaction failed; its compaction candidates are ` +
      `lost (Issue #4316): ${cause}`,
  );
  return () => ({});
}

/**
 * Compacts on a worker of the run's pools, selected at each call with
 * `selectShortTaskWorker()`. The fast pool's pick is used, unless it has none,
 * or it is busy and the heavy pool's pick is idle. When the fast pool has none
 * eligible, the heavy pool's pick is used even if it is busy.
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
