/**
 * Per-task training backend report (Issue #4146).
 *
 * A hung native `trainDir` task used to leave no trace in the log of which
 * backend ran or whether a deadline was sent. This module gives each training task one `[training-backend]` line,
 * written before the blocking native call:
 *
 * ```text
 * [training-backend] task=<ID> backend=ffi deadlineSent=<yes|no>
 * ```
 *
 * Two `[training-phase]` lines follow it per task:
 *
 * - `native-returned` is written as soon as the blocking native call returns,
 *   before its result is packaged. A native call that throws writes no phase
 *   line: the task fails with its error.
 * - `finalised` is written when packaging and any compaction finish.
 *
 * Triage: a backend line with no `native-returned` line means the native call
 * had not returned, or it threw (the task's error says which). A
 * `native-returned` line with no `finalised` line means the task hung after
 * the native call returned: in packaging or finalisation.
 *
 * - `task` — the task's `setup.ID` (the 8-char creature id).
 * - `backend` — always `ffi` (the trainer in `libneat_ai`). The field stays so
 *   log readers keep one format.
 * - `deadlineSent` — `yes` when the run has a deadline.
 *
 * @module
 */

import { getLogger } from "@utils/Logger.ts";

/** Build the one-line `[training-backend]` report for a task. */
export function formatTrainDirBackendLine(
  ID: string,
  deadlineSent: boolean,
): string {
  return `[training-backend] task=${ID} backend=ffi deadlineSent=${
    deadlineSent ? "yes" : "no"
  }`;
}

/**
 * Report that a training task is about to make its native call, at info level.
 */
export function reportTrainDirBackend(
  ID: string,
  deadlineSent: boolean,
): void {
  getLogger().info(formatTrainDirBackendLine(ID, deadlineSent));
}

/** A lifecycle point a training task reached after its native call (Issue #4146). */
export type TrainDirPhase = "native-returned" | "finalised";

/** What a training task reports when it reaches a phase. */
export interface TrainDirPhaseInfo {
  phase: TrainDirPhase;
  timedOut: boolean;
  /** now - deadline in whole ms (negative = before the deadline); undefined when the task has no deadline */
  msFromDeadline: number | undefined;
}

/**
 * Whole ms from the task deadline to `now` (negative = before it); `undefined`
 * when the task has no deadline (`timeoutTS <= 0`).
 */
export function msFromDeadline(
  timeoutTS: number,
  now: number,
): number | undefined {
  return timeoutTS > 0 ? Math.round(now - timeoutTS) : undefined;
}

/** Build the one-line `[training-phase]` report for a task. */
export function formatTrainDirPhaseLine(
  ID: string,
  info: TrainDirPhaseInfo,
): string {
  const timedOut = info.timedOut ? "yes" : "no";
  const msFromDeadline = info.msFromDeadline === undefined
    ? "none"
    : String(info.msFromDeadline);
  return `[training-phase] task=${ID} phase=${info.phase} timedOut=${timedOut} msFromDeadline=${msFromDeadline}`;
}

/** Report a task's phase at info level. */
export function reportTrainDirPhase(
  ID: string,
  info: TrainDirPhaseInfo,
): void {
  getLogger().info(formatTrainDirPhaseLine(ID, info));
}
