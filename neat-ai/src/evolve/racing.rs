//! Which creatures to stop scoring early, because what is known of their errors
//! says that they cannot win.
//!
//! The scorer reports every creature's mean error over the records so far. A
//! creature is given up once its error is worse than the leader's by more than
//! chance explains, by [Hoeffding's inequality]. Its error is then of a part of the
//! records only, so it may not beat a creature that was scored on all of them:
//! [`below_the_scored`] puts it behind.
//!
//! [Hoeffding's inequality]: https://en.wikipedia.org/wiki/Hoeffding%27s_inequality

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use crate::options::Racing;

/// How far the score of a creature that was given up is from the next one.
const GAP: f64 = 1e-6;

/// How a creature does after a part of the records.
#[derive(Debug, Clone, PartialEq)]
pub struct Partial {
    /// Its place in the scorer's own order.
    pub index: usize,
    /// Its name.
    pub key: String,
    /// The mean error so far.
    pub error: f64,
    /// The records so far.
    pub records: f64,
}

/// What became of a race.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Summary {
    /// The creatures that were given up.
    pub abandoned: usize,
    /// The creatures in the race.
    pub raced: usize,
    /// The part of the records that a creature had seen when it was given up.
    pub mean_abandon_fraction: f64,
    /// The part of all the scoring that this saved.
    pub records_saved_fraction: f64,
}

/// One race.
#[derive(Debug, Clone)]
pub struct Race<'a> {
    options: &'a Racing,
    /// The creatures that are never given up.
    exempt: HashSet<&'a str>,
    /// The records there are.
    corpus: f64,
    /// How many creatures stay to the end.
    fewest: usize,
    abandoned: HashMap<String, Partial>,
}

impl<'a> Race<'a> {
    /// A race over `corpus` records. The creatures in `exempt` stay, and at least
    /// `fewest` of all.
    pub fn new(
        options: &'a Racing,
        exempt: impl IntoIterator<Item = &'a str>,
        corpus: u64,
        fewest: usize,
    ) -> Self {
        Self {
            options,
            exempt: exempt.into_iter().collect(),
            corpus: corpus as f64,
            fewest: fewest.max(2),
            abandoned: HashMap::new(),
        }
    }

    /// The places of those to give up, in order.
    pub fn give_up(&mut self, partials: &[Partial]) -> Vec<usize> {
        if !self.options.enabled {
            return Vec::new();
        }
        let finite = partials.iter().filter(|partial| partial.error.is_finite());
        let Some(leader) = finite.min_by(|a, b| a.error.total_cmp(&b.error)) else {
            return Vec::new();
        };
        let mut worst_first: Vec<_> = partials.iter().collect();
        worst_first.sort_by(|a, b| by_error(b.error, a.error).then(a.index.cmp(&b.index)));
        let mut staying = partials.len();
        let mut doomed = Vec::new();
        for partial in worst_first {
            if staying <= self.fewest {
                break;
            }
            let seen_enough = partial.records / self.corpus >= self.options.min_corpus_fraction;
            if partial.index == leader.index
                || self.exempt.contains(partial.key.as_str())
                || !seen_enough
                || !self.is_beaten(partial, leader)
            {
                continue;
            }
            self.abandoned.insert(partial.key.clone(), partial.clone());
            doomed.push(partial.index);
            staying -= 1;
        }
        doomed.sort_unstable();
        doomed
    }

    fn is_beaten(&self, partial: &Partial, leader: &Partial) -> bool {
        let by_chance = self.by_chance(leader.records) + self.by_chance(partial.records);
        !partial.error.is_finite() || partial.error - leader.error > by_chance
    }

    /// How far the mean over `records` may be from the mean over all of them.
    fn by_chance(&self, records: f64) -> f64 {
        if records <= 0.0 {
            return f64::INFINITY;
        }
        let Racing {
            confidence,
            error_range,
            ..
        } = self.options;
        error_range * ((2.0 / confidence).ln() / (2.0 * records)).sqrt()
    }

    /// Whether the creature with this name was given up.
    pub fn has_abandoned(&self, key: &str) -> bool {
        self.abandoned.contains_key(key)
    }

    /// What became of the race of `raced` creatures.
    pub fn summary(&self, raced: usize) -> Summary {
        let abandoned = self.abandoned.len();
        if abandoned == 0 {
            return Summary {
                raced,
                ..Summary::default()
            };
        }
        // Whole numbers, so their order in the map does not change the sum.
        let seen: f64 = self.abandoned.values().map(|partial| partial.records).sum();
        let all = self.corpus * abandoned as f64;
        Summary {
            abandoned,
            raced,
            mean_abandon_fraction: seen / all,
            records_saved_fraction: (all - seen).max(0.0) / (self.corpus * raced as f64),
        }
    }
}

/// Orders errors from the best to the worst. One that is not finite is the worst.
fn by_error(a: f64, b: f64) -> Ordering {
    let worst = |error: f64| {
        if error.is_finite() {
            error
        } else {
            f64::INFINITY
        }
    };
    worst(a).total_cmp(&worst(b))
}

/// The scores of creatures that were given up, in the order of `abandoned`, which
/// holds each one's error and name. They are just below `worst`, the lowest score of
/// a creature that was scored on every record, and in the order of their errors.
pub fn below_the_scored(worst: Option<f64>, abandoned: &[(f64, &str)]) -> Vec<f64> {
    let mut places: Vec<usize> = (0..abandoned.len()).collect();
    places.sort_by(|&a, &b| {
        let ((a_error, a_name), (b_error, b_name)) = (abandoned[a], abandoned[b]);
        by_error(a_error, b_error).then_with(|| a_name.cmp(b_name))
    });
    let mut scores = vec![f64::NEG_INFINITY; abandoned.len()];
    if let Some(worst) = worst {
        for (rank, place) in places.into_iter().enumerate() {
            if abandoned[place].0.is_finite() {
                scores[place] = worst - GAP * (rank + 1) as f64;
            }
        }
    }
    scores
}

#[cfg(test)]
mod tests;
