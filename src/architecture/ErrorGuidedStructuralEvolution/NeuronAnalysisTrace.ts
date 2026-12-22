/**
 * Per-neuron trace for the JS-side squash and harmful-neuron analysis
 * (Issue #4280).
 *
 * The native analysis logs a `[discovery-native]` line per call, but the JS
 * fallback used to run silently. A run that overran its deadline therefore
 * left no record of which neuron it was on. Each neuron now logs when it
 * enters, yields to the event loop so a caller's deadline timer can fire
 * between neurons' synchronous work, checks the deadline before and after
 * loading its records, hands the deadline check to the compute so a long
 * synchronous pass can stop itself, and logs how it exited.
 */

export type NeuronAnalysisKind = "squash" | "harmful-neuron";

export interface TracedNeuronAnalysis<R, T> {
  readonly kind: NeuronAnalysisKind;
  readonly neuronUuid: string;
  /** True once the analysis deadline has passed (Issue #4280). */
  readonly isPastDeadline: () => boolean;
  /**
   * Called once when the deadline stops this neuron's analysis, so a caller can
   * tell a cut-short pass from one that found nothing (Issue #4280).
   */
  readonly onDeadlineSkip?: () => void;
  readonly log: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
  ) => void;
  readonly load: () => Promise<R>;
  /**
   * Synchronous analysis of the loaded records. It receives the deadline check
   * and should poll it, returning `undefined` once past, because the caller's
   * race timer cannot fire while this runs.
   */
  readonly compute: (
    records: R,
    isPastDeadline: () => boolean,
  ) => T | undefined;
}

/**
 * Run one neuron's analysis with entry, deadline and exit logging.
 *
 * Returns `undefined` without calling `compute` when the deadline has passed
 * before or after the load. `compute` is given the deadline check; a compute
 * that returns `undefined` with the deadline past is logged as a `stage=compute`
 * skip rather than as "no candidate" (Issue #4280). Errors from `load` or `compute` are logged at warn
 * level and rethrown.
 */
export async function runTracedNeuronAnalysis<R, T>(
  analysis: TracedNeuronAnalysis<R, T>,
): Promise<T | undefined> {
  const {
    kind,
    neuronUuid,
    isPastDeadline,
    onDeadlineSkip,
    log,
    load,
    compute,
  } = analysis;
  const prefix = `[discovery-analysis] analysis=${kind} neuron=${neuronUuid}`;
  const startedAt = Date.now();

  log("info", `${prefix} phase=entered`);
  // Yield so a caller's race/deadline timer can fire between neurons.
  await new Promise((resolve) => setTimeout(resolve, 0));

  if (isPastDeadline()) {
    log(
      "info",
      `${prefix} phase=exited outcome=skipped-deadline stage=before-load`,
    );
    onDeadlineSkip?.();
    return undefined;
  }

  try {
    const records = await load();
    if (isPastDeadline()) {
      log(
        "info",
        `${prefix} phase=exited outcome=skipped-deadline stage=after-load`,
      );
      onDeadlineSkip?.();
      return undefined;
    }

    const result = compute(records, isPastDeadline);
    if (result === undefined && isPastDeadline()) {
      log(
        "info",
        `${prefix} phase=exited outcome=skipped-deadline stage=compute elapsedMs=${
          Date.now() - startedAt
        }`,
      );
      onDeadlineSkip?.();
      return undefined;
    }
    const outcome = result !== undefined ? "candidate" : "none";
    log(
      "info",
      `${prefix} phase=exited outcome=${outcome} elapsedMs=${
        Date.now() - startedAt
      }`,
    );
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log("warn", `${prefix} phase=exited outcome=error error=${message}`);
    throw error;
  }
}
