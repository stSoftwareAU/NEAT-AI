/** What discovery writes to the log, with the discovery's ID in front. */
import { getLogger } from "@utils/Logger.ts";
import type {
  FocusSelectionSummary,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { focusSelectionKey } from "@architecture/ErrorGuidedStructuralEvolution/FocusSelection.ts";

/** What an analysis looks at. */
export type AnalysisScope = "synapse/neuron" | "squash";

/**
 * Core logging function with discovery ID prefix.
 */
export function logDiscovery(
  loggingEnabled: boolean,
  discoveryID: string,
  level: "debug" | "info" | "warn" | "error",
  message: string,
  details?: unknown,
): void {
  const prefix = `[Discovery ${discoveryID}] ${message}`;
  const args = details === undefined ? [prefix] : [prefix, details];

  switch (level) {
    case "debug":
      if (loggingEnabled) getLogger().debug(...args);
      break;
    case "info":
      if (loggingEnabled) getLogger().info(...args);
      break;
    case "warn":
      getLogger().warn(...args);
      break;
    case "error":
      getLogger().error(...args);
      break;
    default:
      getLogger().info(...args);
      break;
  }
}

/**
 * Logs details of a focus selection summary.
 */
export function logFocusSelectionDetails(
  loggingEnabled: boolean,
  discoveryID: string,
  scope: AnalysisScope,
  focusList: number[],
  lastFocusSelection: FocusSelectionSummary | undefined,
): void {
  const summary = lastFocusSelection;
  const focusKey = focusSelectionKey(focusList);
  if (!summary || summary.key !== focusKey) {
    logDiscovery(
      loggingEnabled,
      discoveryID,
      "warn",
      `Focus selection summary unavailable for ${scope} analysis (focus=${
        focusList.join(", ")
      })`,
    );
    return;
  }
  const displayEntries = summary.neurons.slice(
    0,
    Math.min(5, summary.neurons.length),
  ).map((entry) =>
    entry.weight !== undefined
      ? `${entry.id} (weight ${entry.weight.toFixed(4)})`
      : String(entry.id)
  );
  const suffix = summary.neurons.length > displayEntries.length ? ", …" : "";
  const totalInfo = summary.totalWeight !== undefined
    ? ` totalWeight=${summary.totalWeight.toFixed(4)}`
    : "";
  logDiscovery(
    loggingEnabled,
    discoveryID,
    "warn",
    `Focus selection [${summary.mode}] ${
      summary.reason ? `(${summary.reason}) ` : ""
    }for ${scope} analysis: ${displayEntries.join(", ")}${suffix}${totalInfo}`,
  );
}

/**
 * Logs when Rust analysis is unavailable.
 */
export function logRustAnalysisUnavailable(
  loggingEnabled: boolean,
  discoveryID: string,
  scope: AnalysisScope,
  focusList: number[],
  reason: string,
  lastFocusSelection: FocusSelectionSummary | undefined,
): void {
  if (focusList.length === 0) {
    return;
  }
  const preview = focusList.length > 10
    ? `${focusList.slice(0, 10).join(", ")} … (+${focusList.length - 10} more)`
    : focusList.join(", ");
  logDiscovery(
    loggingEnabled,
    discoveryID,
    "warn",
    `Rust ${scope} analysis unavailable (${reason}) for focus neuron(s): ${preview}`,
  );
  logFocusSelectionDetails(
    loggingEnabled,
    discoveryID,
    scope,
    focusList,
    lastFocusSelection,
  );
}
