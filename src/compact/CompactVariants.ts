import type { Creature } from "@creature";

/**
 * The two candidates produced by compaction (Issue #3037).
 *
 * - `safe`: all exact, behaviour-preserving folds. Its score is guaranteed to
 *   be ≥ the original creature's, so it is the floor that selection can never
 *   do worse than.
 * - `aggressive`: the safe folds plus extra structural pruning — a gamble that
 *   can never cost anything because `safe` is always available as the floor.
 *
 * Either field is absent when compaction produced no usable creature for that
 * variant. When the aggressive pass is a no-op (as in the #3037 plumbing) the
 * two are identical and dedupe via UUID rather than being scored twice.
 */
export type CompactVariants = {
  safe?: Creature;
  aggressive?: Creature;
};
