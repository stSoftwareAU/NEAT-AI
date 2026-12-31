//! Tries again what helped other creatures before, while the generations go on.

use std::path::PathBuf;

use neat_ai_backpropagation::system_epoch_ms;

use super::Means;
use crate::Error;
use crate::discovery::replay::{Outcome, Replay};
use crate::discovery::scoring::Scorer;
use crate::discovery::search::Control;
use crate::evolve::corpus::Corpus;
use crate::evolve::member::Member;

#[cfg(test)]
mod tests;

const MINUTE: f64 = 60_000.0;

/// One replay to do.
#[derive(Debug, Clone)]
pub(super) struct Order {
    /// The creature to improve.
    pub source: Member,
    /// Where the changes are that helped before.
    cache: PathBuf,
    /// How many minutes it has, from when it starts. As many as it needs without this.
    minutes: Option<f64>,
    /// When all has to end, in milliseconds since the Unix epoch.
    hard_deadline: Option<f64>,
    /// For what the replay draws.
    seed: Option<u32>,
}

impl Means {
    /// A replay on `source`, or none when the options have no caches or there is too
    /// little time. The run has so many `minutes` left, or as many as it needs.
    pub(super) fn replay_of(
        &self,
        source: &Member,
        minutes: Option<f64>,
        hard_deadline: Option<f64>,
        seed: impl FnOnce() -> Option<u32>,
    ) -> Option<Order> {
        let config = &self.config;
        config.discovery_cache_dir.as_ref()?;
        let cache = PathBuf::from(config.discovery_success_cache_dir.as_ref()?);
        let is_over = |end: f64| system_epoch_ms() as f64 >= end;
        let is_short = |minutes: f64| minutes < config.discovery_replay_min_time_minutes;
        if hard_deadline.is_some_and(is_over) || minutes.is_some_and(is_short) {
            return None;
        }
        let most = Some(config.discovery_replay_timeout_minutes).filter(|&most| most > 0.0);
        Some(Order {
            source: source.clone(),
            cache,
            minutes: minutes.into_iter().chain(most).reduce(f64::min),
            hard_deadline,
            seed: seed(),
        })
    }

    /// Does the replay of `order` on the data in `corpus`. `control` has the log, and can stop it, which is no
    /// error.
    ///
    /// # Errors
    ///
    /// When a creature can't be scored, or the caches can't be read or written.
    pub(super) fn replay(
        &self,
        corpus: &Corpus,
        order: &Order,
        control: &Control,
    ) -> Result<Outcome, Error> {
        let config = &self.config;
        let end = order
            .minutes
            .map(|minutes| system_epoch_ms() as f64 + minutes * MINUTE);
        let verify = config.discovery_replay_verify_scores;
        let threads = if verify {
            config.discovery_replay_concurrency
        } else {
            config.threads
        };
        let replay = Replay {
            creature: order.source.shared(),
            id: order.source.uuid().to_owned(),
            cache: order.cache.clone(),
            threads: threads as usize,
            cost_of_growth: config.cost_of_growth,
            most: config.discovery_replay_max_singles as usize,
            verify,
            rescore: config.discovery_replay_rescore_baseline,
            deadline: end.into_iter().chain(order.hard_deadline).reduce(f64::min),
            seed: order.seed,
        };
        let weights = config.output_weights.as_ref();
        let scorer = Scorer {
            files: corpus.files.clone(),
            cost: self.cost,
            output_weights: weights.map(|all| all.iter().map(|&weight| weight as f32).collect()),
            feedback_loop: config.feedback_loop,
        };
        replay.run(&scorer, control)
    }
}
