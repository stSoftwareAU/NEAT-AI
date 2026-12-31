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
  /** The error for `meanReward`: 0 from zero up, and `-meanReward` below it. */
  readonly error: number;
}
