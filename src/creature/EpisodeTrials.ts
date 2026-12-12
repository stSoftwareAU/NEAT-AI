/**
 * EpisodeTrials.ts — Shared types for episode-based evolution
 * (`Creature.evolveRL()`): the per-creature reward breakdown event and the
 * reward → error mapping that keeps `targetError` semantics.
 */

/**
 * Payload delivered to `EvolveRLOptions.onEpisodeTrials`: the per-episode
 * reward breakdown for one scored creature.
 */
export interface EpisodeTrialsEvent {
  /** 1-based generation number at which this creature was scored. */
  readonly generation: number;
  /** UUID of the scored creature, when available. */
  readonly creatureUuid?: string;
  /** Cumulative reward returned by each episode (length === episodesPerCreature). */
  readonly trialRewards: readonly number[];
  /** Arithmetic mean of `trialRewards`. */
  readonly meanReward: number;
  /**
   * Population-standard-deviation of `trialRewards`; `0` when only a single
   * episode was run.
   */
  readonly stdReward: number;
  /** The non-negative error mapped from `meanReward` via {@link defaultRewardToError}. */
  readonly error: number;
}

/**
 * Reward → error mapping used by `Creature.evolveRL()`.
 *
 * Returns `Math.max(0, -cumulativeReward)` so that:
 *
 * - Any non-negative cumulative reward maps to `error = 0` (target reached).
 * - Negative cumulative rewards map to their absolute value as the error.
 *
 * This keeps `Score.calculate`'s `error >= 0` invariant satisfied while still
 * giving evolution a smooth gradient on the negative-reward side.
 */
export function defaultRewardToError(cumulativeReward: number): number {
  if (!Number.isFinite(cumulativeReward)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return cumulativeReward >= 0 ? 0 : -cumulativeReward;
}
