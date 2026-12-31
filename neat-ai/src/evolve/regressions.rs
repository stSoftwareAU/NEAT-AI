//! Remembers what training did to the creatures of a run, so that no more time goes
//! into those that it makes worse.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::last_eight;
use crate::colour::{Colours, Style};
use crate::options::EvolveConfig;

/// How long a creature is remembered once there are more than [`MOST_CREATURES`].
const RETENTION: Duration = Duration::from_mins(10);
/// How many creatures are remembered whatever their age.
const MOST_CREATURES: usize = 1000;
/// After this many trainings left out, one is tried.
const PROBE_AFTER: u32 = 20;

/// After how many trainings in a row to stop. 0 is never.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Limits {
    /// That made the same creature worse.
    pub creature: u64,
    /// That made no creature better.
    pub no_progress: u64,
    /// That made one creature or another worse.
    pub regressions: u64,
}

impl From<&EvolveConfig> for Limits {
    fn from(config: &EvolveConfig) -> Self {
        Self {
            creature: config.skip_training_after_consecutive_regressions,
            no_progress: config.skip_training_after_population_no_progress,
            regressions: config.skip_training_after_population_regressions,
        }
    }
}

/// What a training did to its creature.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    /// Its error fell.
    Improvement,
    /// Its error hardly moved.
    NoChange,
    /// Its error rose.
    Regression,
}

/// Which limit was met.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Reason {
    /// The one for a creature.
    #[serde(rename = "creature_regressions")]
    Creature,
    /// The one for a population that gets no better.
    #[serde(rename = "population_no_progress")]
    NoProgress,
    /// The one for a population that gets worse.
    #[serde(rename = "population_regressions")]
    Regressions,
}

/// Why a training is left out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Skip {
    /// The limit.
    pub reason: Reason,
    /// How high it is.
    pub threshold: u64,
    /// How many trainings in a row it was.
    pub streak: u64,
    /// Whether this is the first one left out since a training was tried.
    pub is_first: bool,
    /// How many were left out by now.
    pub total: u32,
}

impl Skip {
    /// What to say about the training of the creature with this `uuid`.
    pub fn line(&self, uuid: &str, colours: Colours) -> String {
        let id = colours.paint(Style::Blue, last_eight(uuid));
        let (threshold, streak, total) = (self.threshold, self.streak, self.total);
        let what = match self.reason {
            Reason::Creature => {
                return format!("Training {id} skipped: {threshold} consecutive regressions");
            }
            Reason::NoProgress => format!("made no progress for {streak} consecutive"),
            Reason::Regressions => format!("regressed for {streak} consecutive"),
        };
        format!(
            "Training {id} skipped: population {what} training outcomes (threshold {threshold}); \
             training suppressed until an improvement or the next probe. Total skipped: {total}"
        )
    }
}

/// What the trainings of a run came to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    /// How many made their creature better.
    pub improvements: u32,
    /// How many made it worse.
    pub regressions: u32,
    /// How many hardly changed it.
    pub no_change: u32,
    /// How many were left out.
    pub skipped: u32,
    /// The share of the trainings that made their creature worse.
    pub regression_rate: f64,
}

/// What training did so far.
#[derive(Debug, Clone, Default)]
pub struct Regressions {
    limits: Limits,
    creatures: HashMap<String, Streak>,
    totals: Totals,
    no_progress: u64,
    regressions: u64,
    skips_since_probe: u32,
}

#[derive(Debug, Clone, Copy)]
struct Streak {
    regressions: u64,
    heard: Instant,
}

impl Regressions {
    /// Nothing was trained yet.
    pub fn new(limits: Limits) -> Self {
        Self {
            limits,
            ..Self::default()
        }
    }

    /// Hears what training did to the creature with this `uuid`.
    pub fn record(&mut self, uuid: &str, effect: Effect, now: Instant) {
        self.skips_since_probe = 0;
        self.no_progress += 1;
        let totals = &mut self.totals;
        match effect {
            Effect::Improvement => {
                totals.improvements += 1;
                self.no_progress = 0;
                self.regressions = 0;
                self.creatures.remove(uuid);
            }
            Effect::NoChange => {
                totals.no_change += 1;
                self.regressions = 0;
                if let Some(streak) = self.creatures.get_mut(uuid) {
                    streak.heard = now;
                }
            }
            Effect::Regression => {
                totals.regressions += 1;
                self.regressions += 1;
                let streak = self.creatures.entry(uuid.to_string());
                let streak = streak.or_insert(Streak {
                    regressions: 0,
                    heard: now,
                });
                streak.regressions += 1;
                streak.heard = now;
            }
        }
        let all = totals.improvements + totals.no_change + totals.regressions;
        totals.regression_rate = f64::from(totals.regressions) / f64::from(all);
        self.forget(now);
    }

    /// Whether to leave out the training of the creature with this `uuid`, which is
    /// counted then.
    pub fn skip(&mut self, uuid: &str) -> Option<Skip> {
        let own = self.creatures.get(uuid).map_or(0, |one| one.regressions);
        let is_probe = self.skips_since_probe >= PROBE_AFTER;
        let limits = self.limits;
        let streaks = [
            (Reason::Creature, limits.creature, own, false),
            (
                Reason::NoProgress,
                limits.no_progress,
                self.no_progress,
                is_probe,
            ),
            (
                Reason::Regressions,
                limits.regressions,
                self.regressions,
                is_probe,
            ),
        ];
        let met = |&(_, threshold, streak, is_probe): &(Reason, u64, u64, bool)| {
            threshold > 0 && streak >= threshold && !is_probe
        };
        let (reason, threshold, streak, _) = streaks.into_iter().find(met)?;
        let is_first = self.skips_since_probe == 0;
        self.totals.skipped += 1;
        self.skips_since_probe += 1;
        Some(Skip {
            reason,
            threshold,
            streak,
            is_first,
            total: self.totals.skipped,
        })
    }

    /// How many trainings in a row made no creature better.
    pub const fn no_progress(&self) -> u64 {
        self.no_progress
    }

    /// What the trainings came to.
    pub const fn totals(&self) -> Totals {
        self.totals
    }

    fn forget(&mut self, now: Instant) {
        if self.creatures.len() > MOST_CREATURES {
            let is_recent = |heard: Instant| now.duration_since(heard) <= RETENTION;
            self.creatures.retain(|_, streak| is_recent(streak.heard));
        }
    }
}

#[cfg(test)]
mod tests;
