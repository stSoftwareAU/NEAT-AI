/**
 * @module
 *
 * The single place that decides whether the native `rust_scorer` may serve a
 * dataset-scoring request, or whether the TypeScript/WASM path must keep it.
 *
 * Issue #3854: the long-term goal is **one** dataset-scoring implementation —
 * the native one — with the TypeScript path demoted to the cases the native
 * engine provably cannot serve. Getting there safely means the boundary has to
 * be explicit and honest first, because a silent delegation to an engine with
 * different semantics is worse than no delegation at all. Three such silent
 * divergences existed before this module:
 *
 * 1. **Custom costs** (Issue #2745). `rust_scorer` cannot resolve a
 *    user-registered {@link CostInterface}, so a cost name outside the
 *    built-ins stays on the TypeScript path. (The file-path `customCost`
 *    option, which once reached this module through a separate flag, has been
 *    removed: every configured run now names a built-in cost.)
 * 2. **`outputRanges`** (Issue #1620). The additive out-of-range penalty is a
 *    TypeScript-only concept; `rust_scorer` has no output-range notion, so
 *    delegating dropped the penalty entirely and every creature scored as if
 *    the constraint were not configured.
 * 3. **`feedbackLoop` on a recurrent creature.** The native recurrent path
 *    resets network state per record unconditionally — i.e. `feedbackLoop:
 *    false` semantics. A recurrent creature evaluated with `feedbackLoop: true`
 *    therefore got a different number from each engine.
 *
 * Each refusal is a *named* reason rather than a bare boolean so callers can
 * log, count, or assert on why the native path was skipped. Adding a native
 * capability means deleting a reason here, not loosening a condition at a call
 * site.
 *
 * Issue #3871 recorded which of these are permanent, per the decisions in
 * #3863:
 *
 * - `CUSTOM_COST` was recorded as permanent (decision 2) while the
 *   `customCost` option was public API. That option has since been removed
 *   (GRQ, its only consumer, scores with `costName` plus `outputWeights` in
 *   Rust), so the refusal now covers only a cost name that is not one of the
 *   built-ins.
 * - `OUTPUT_RANGES` stays only for a caller that hands ranges to `evaluateDir`
 *   itself. The option of a run was removed once the downstream FX consumer had
 *   moved off it (decision 3).
 * - `FEEDBACK_LOOP` stays until the native recurrent path can carry state
 *   across records.
 *
 * `outputWeights` is deliberately not an input here: the weighted cost is a
 * native-only capability, so weights never make a request ineligible. A
 * weighted request that is refused for one of the reasons above fails loud at
 * the call site instead of reaching the TypeScript/WASM engine, which has no
 * weighted cost.
 *
 * A refusal routes the request to the TypeScript/WASM engine. That is *not*
 * the fallback Issue #3871 deleted: a `rust_scorer` that was asked to serve a
 * request and failed now throws rather than handing it here.
 */
import { BUILT_IN_COST_NAMES, type BuiltInCostName } from "@costs";

/** Why the native dataset scorer was not used for a scoring request. */
export type NativeScoringRefusal =
  /**
   * The configured cost is user-registered. `rust_scorer` only knows
   * {@link BUILT_IN_COST_NAMES} (Issue #2745).
   */
  | "CUSTOM_COST"
  /**
   * The caller of `evaluateDir` gave output ranges. The out-of-range penalty
   * has no native equivalent, so delegating would silently drop it (Issue
   * #1620). A run can no longer ask for them: the option was removed.
   */
  | "OUTPUT_RANGES"
  /**
   * A recurrent creature is being scored with `feedbackLoop: true`. The native
   * recurrent path resets state per record, which is `feedbackLoop: false`.
   */
  | "FEEDBACK_LOOP";

/** Inputs to the delegation decision. */
export interface NativeScoringRequest {
  /** Configured cost name — built-in or user-registered. */
  readonly costName: string;
  /**
   * `creature.forwardOnlyGuaranteed`. When true the creature carries no state
   * between records, so `feedbackLoop` cannot change the result.
   */
  readonly forwardOnlyGuaranteed: boolean;
  /** The `feedbackLoop` setting the TypeScript path would apply. */
  readonly feedbackLoop: boolean;
  /** Number of output ranges the caller of `evaluateDir` gave, if any. */
  readonly outputRangeCount?: number;
}

/**
 * The decision. Exactly one of {@link costName} / {@link refusedBecause} is
 * set: a built-in cost name to hand `rust_scorer --cost`, or the named reason
 * the request stays on the TypeScript/WASM path.
 */
export type NativeScoringEligibility =
  | { readonly eligible: true; readonly costName: BuiltInCostName }
  | { readonly eligible: false; readonly refusedBecause: NativeScoringRefusal };

/** True when `costName` is one of the seven built-in costs. */
export function isBuiltInCostName(
  costName: string,
): costName is BuiltInCostName {
  return (BUILT_IN_COST_NAMES as readonly string[]).includes(costName);
}

/**
 * Decide whether `rust_scorer` may score this dataset request.
 *
 * Refusal order is deliberate and stable: cost support first (the coarsest
 * capability gap), then output ranges, then feedback-loop semantics. A request
 * that trips several conditions reports the first, so the reason a caller logs
 * does not flap as unrelated options change.
 */
export function nativeDatasetScoringEligibility(
  request: NativeScoringRequest,
): NativeScoringEligibility {
  if (!isBuiltInCostName(request.costName)) {
    return { eligible: false, refusedBecause: "CUSTOM_COST" };
  }
  if ((request.outputRangeCount ?? 0) > 0) {
    return { eligible: false, refusedBecause: "OUTPUT_RANGES" };
  }
  if (!request.forwardOnlyGuaranteed && request.feedbackLoop) {
    return { eligible: false, refusedBecause: "FEEDBACK_LOOP" };
  }
  return { eligible: true, costName: request.costName };
}
