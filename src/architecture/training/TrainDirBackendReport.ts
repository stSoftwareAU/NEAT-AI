/**
 * Per-task training backend report (Issue #4146).
 *
 * A hung native `trainDir` task used to leave no trace in the parent's log of
 * which backend ran or whether a deadline was sent: the worker's own
 * `getLogger()` lines go to the worker isolate's console, not the parent's
 * logger. This module gives each training task one `[training-backend]` line,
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
 * Messages are routed through a reporter hook. In a pooled worker the
 * reporter is replaced by one that posts the message to the parent, whose
 * `WorkerHandlerBase` writes it to the parent's logger (see
 * `WorkerLogRelay.ts`). Everywhere else the default reporter calls
 * `getLogger()` at call time, so the line reaches the caller's logger
 * directly.
 *
 * @module
 */

import { reportWorkerTaskPhase } from "@workers/WorkerExecution.ts";
import { getLogger } from "@utils/Logger.ts";

/** Severity of a reported message. */
export type TrainDirReportLevel = "info" | "warn";

/** Receives every reported message; see {@link setTrainDirReporter}. */
export type TrainDirReporter = (
  level: TrainDirReportLevel,
  message: string,
) => void;

let reporter: TrainDirReporter | undefined;

/**
 * Replace the reporter, or pass `undefined` to restore the default, which
 * writes to `getLogger()`. A pooled worker installs a reporter that posts to
 * its parent; tests install a capturing one and restore it in `finally`.
 */
export function setTrainDirReporter(
  next: TrainDirReporter | undefined,
): void {
  reporter = next;
}

/** Build the one-line `[training-backend]` report for a task. */
export function formatTrainDirBackendLine(
  ID: string,
  deadlineSent: boolean,
): string {
  return `[training-backend] task=${ID} backend=ffi deadlineSent=${
    deadlineSent ? "yes" : "no"
  }`;
}

/** Report a `trainDir` message through the reporter hook. */
export function reportTrainDirMessage(
  level: TrainDirReportLevel,
  message: string,
): void {
  if (reporter !== undefined) {
    reporter(level, message);
    return;
  }
  getLogger()[level](message);
}

/**
 * Report that a training task is about to make its native call, at info level.
 */
export function reportTrainDirBackend(
  ID: string,
  deadlineSent: boolean,
): void {
  reportTrainDirMessage("info", formatTrainDirBackendLine(ID, deadlineSent));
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

/** Report a task's phase at info level through the reporter hook. */
export function reportTrainDirPhase(
  ID: string,
  info: TrainDirPhaseInfo,
): void {
  reportWorkerTaskPhase(info.phase, info.msFromDeadline);
  reportTrainDirMessage("info", formatTrainDirPhaseLine(ID, info));
}
