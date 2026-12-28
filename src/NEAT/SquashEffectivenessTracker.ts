/**
 * SquashEffectivenessTracker.ts - Per-role squash fitness EMA (Issue #2457).
 *
 * Maintains a per-(neuron-role) histogram mapping squash name → exponential
 * moving average of the fitness delta observed when a mutation landed on
 * that role with that squash. NEAT-AI-core is handed it with each turn, and
 * draws a new squash weighted by it once enough samples exist.
 *
 * "Role" is intentionally coarse to avoid sparsity: layer bucket
 * (input-adjacent / mid / output-adjacent) × fan-in bucket
 * (low / medium / high). Output neurons are always output-adjacent.
 */

import type { Creature } from "@creature";
import type { RequiredSquashEffectivenessConfig } from "@config/SquashEffectivenessConfig.ts";
import { computeLayerBucket, type LayerBucket } from "@neat/LayerBucket.ts";
import type { CoreSquashEffect } from "@wasm/WasmMutateCreature.ts";

/**
 * Coarse layer bucket. Re-exported from `@neat/LayerBucket.ts`, where the
 * shared bucketing lives (Issue #3971).
 */
export type { LayerBucket };

/** Coarse fan-in bucket. */
export type FanInBucket = "low" | "medium" | "high";

/**
 * Stable role identifier for a neuron.
 */
export interface NeuronRole {
  readonly layer: LayerBucket;
  readonly fanIn: FanInBucket;
}

/**
 * Encode a role into a string key suitable for Map indexing.
 */
function roleKey(role: NeuronRole): string {
  return `${role.layer}|${role.fanIn}`;
}

interface PendingEntry {
  readonly role: NeuronRole;
  readonly squashName: string;
  readonly baselineScore: number | undefined;
}

interface RoleStats {
  readonly role: NeuronRole;
  /**
   * Map of squash name → EMA of observed fitness delta for that squash in
   * this role. Larger values indicate the squash historically improved
   * fitness when used in this role.
   */
  readonly ema: Map<string, number>;
  /** Total samples committed to this role. */
  sampleCount: number;
}

/**
 * Per-role squash effectiveness tracker.
 *
 * Owned by Neat, and survives across generations within a single training run.
 */
export class SquashEffectivenessTracker {
  private readonly stats: Map<string, RoleStats> = new Map();
  /**
   * Pending mutations awaiting fitness re-evaluation. Keyed by Creature so
   * the entry is reclaimed automatically if the creature is dropped from
   * the population. Each creature can hold at most one pending squash
   * entry — if a second squash mutation lands on the same creature in the
   * same generation it overwrites the first (the latter is the squash
   * actually present at fitness time).
   */
  private readonly pending: WeakMap<Creature, PendingEntry> = new WeakMap();

  constructor(
    private readonly config: RequiredSquashEffectivenessConfig,
  ) {}

  /** Whether biasing is enabled in config. */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Returns the role for a neuron at `index` within `creature`. The layer
   * bucket is computed by `computeLayerBucket`, which runs
   * `computeLayerAssignments` over the entire creature. Callers that mutate one
   * neuron at a time should accept the cost; ModSquash mutations are infrequent
   * compared with weight/bias mutations.
   */
  computeRole(creature: Creature, neuronIndex: number): NeuronRole {
    const layer = computeLayerBucket(creature, neuronIndex);

    const fanInCount = creature.inwardConnections(neuronIndex).length;
    let fanIn: FanInBucket;
    if (fanInCount < this.config.fanInLowThreshold) {
      fanIn = "low";
    } else if (fanInCount >= this.config.fanInHighThreshold) {
      fanIn = "high";
    } else {
      fanIn = "medium";
    }

    return { layer, fanIn };
  }

  /**
   * Record that `creature` had its squash mutated to `squashName` for a
   * neuron with role `role`. The pre-mutation score is captured (when
   * available) so the next commit can compute the delta.
   */
  recordPending(
    creature: Creature,
    role: NeuronRole,
    squashName: string,
    baselineScore: number | undefined,
  ): void {
    this.pending.set(creature, { role, squashName, baselineScore });
  }

  /**
   * Commit any pending squash mutation for `creature` using its currently
   * observed fitness. When a baseline score was captured at mutation time,
   * the EMA is updated with `currentScore - baselineScore`; otherwise the
   * raw `currentScore` is used as an approximate signal so freshly bred
   * creatures still contribute. No-ops when nothing is pending.
   *
   * @returns `true` if an entry was committed, `false` otherwise.
   */
  commit(creature: Creature, currentScore: number | undefined): boolean {
    const entry = this.pending.get(creature);
    if (!entry) return false;
    this.pending.delete(creature);
    if (currentScore === undefined || !Number.isFinite(currentScore)) {
      return false;
    }
    const baseline = entry.baselineScore;
    const delta = baseline !== undefined && Number.isFinite(baseline)
      ? currentScore - baseline
      : currentScore;
    if (!Number.isFinite(delta)) return false;
    this.applyDelta(entry.role, entry.squashName, delta);
    return true;
  }

  /** {@link recordPending} for a squash core changed, when it did. */
  recordResquash(
    creature: Creature,
    resquash: { role: NeuronRole; squash: string } | undefined,
  ): void {
    if (!resquash) return;
    this.recordPending(
      creature,
      resquash.role,
      resquash.squash,
      creature.score,
    );
  }

  /** What there is to go on so far, as core reads it (Issue #4453). */
  record(): CoreSquashEffect {
    const { config } = this;
    return {
      minSamples: config.minSamples,
      explorationWeight: config.explorationWeight,
      boltzmannBeta: config.boltzmannBeta,
      fanInLowThreshold: config.fanInLowThreshold,
      fanInHighThreshold: config.fanInHighThreshold,
      roles: [...this.stats.values()].map(({ role, sampleCount, ema }) => ({
        role,
        sampleCount,
        ema: Object.fromEntries(ema),
      })),
    };
  }

  /**
   * Convenience helper used in tests and direct integrations to feed an
   * outcome without going through the pending mechanism.
   */
  recordOutcome(role: NeuronRole, squashName: string, delta: number): void {
    if (!Number.isFinite(delta)) return;
    this.applyDelta(role, squashName, delta);
  }

  /**
   * Inspect the current sample count for a role (useful in tests).
   */
  getSampleCount(role: NeuronRole): number {
    return this.stats.get(roleKey(role))?.sampleCount ?? 0;
  }

  /**
   * Inspect the current EMA for a (role, squash) pair (useful in tests).
   * Returns 0 when no samples have been recorded yet.
   */
  getEma(role: NeuronRole, squashName: string): number {
    return this.stats.get(roleKey(role))?.ema.get(squashName) ?? 0;
  }

  /** Drop all pending entries (e.g. when reseeding a population). */
  clearPending(): void {
    // WeakMap has no clear in older targets; recreate by replacing the
    // reference. Since `pending` is `readonly`, instead iterate is
    // unnecessary — pending entries are reclaimed when creatures are GCed.
    // For tests we expose this method but it intentionally remains a no-op
    // because creatures keep pending until commit is called.
  }

  private applyDelta(
    role: NeuronRole,
    squashName: string,
    delta: number,
  ): void {
    const key = roleKey(role);
    let stats = this.stats.get(key);
    if (!stats) {
      stats = { role, ema: new Map(), sampleCount: 0 };
      this.stats.set(key, stats);
    }
    const alpha = this.config.emaAlpha;
    const previous = stats.ema.get(squashName) ?? 0;
    const updated = previous + alpha * (delta - previous);
    stats.ema.set(squashName, updated);
    stats.sampleCount++;
  }
}
