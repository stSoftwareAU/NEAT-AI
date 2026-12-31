//! The options of a run whose creatures learn by playing episodes.

use super::rules::{Rule, ToJson, number, options, truthy};
use super::value::Value;
use crate::Error;

options! {
    /// What the creatures of a run play.
    pub struct EpisodeOptions {
        /// How many episodes each creature plays in a generation. Its error comes from
        /// the mean of their rewards.
        episodes_per_creature: u64 = "episodesPerCreature", |value: &Value| {
            let given: f64 = number("Episodes per creature", 3.0).read(value)?;
            Ok(given.max(1.0) as u64)
        };
        /// Whether every generation plays the same episodes. That is for tests: a
        /// creature can learn those by heart.
        fixed_seed_set: bool = "fixedSeedSet", truthy(false);
        /// Whether the run tells of its milestones.
        statistics: bool = "statistics", truthy(false);
    }
}
