//! Who says how good the creatures of a run are.

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use neat_core::{Creature, TrainingRecord};

use super::events::Notes;
use super::fitness::{Entrant, Scored, Scores};
use crate::discovery::log::Log;
use crate::discovery::scoring::score_of;
use crate::episodes::{Player, Trial, mean};
use crate::error::Error;
use crate::js_text::number;

#[cfg(test)]
mod tests;

/// Who says how good the creatures of a run are.
#[derive(Debug, Clone)]
pub enum Judge {
    /// The training data in this folder.
    Data(PathBuf),
    /// These records of training data. The run writes them to a temporary folder, with
    /// `dataSetPartitionBreak` of them in each file, and removes it when it ends.
    Records(Vec<TrainingRecord>),
    /// Whoever started the run. It gets an [`Ask`] in each generation. There is nothing
    /// to train or to search with in such a run.
    Caller,
    /// The rewards of the episodes that they play. How many, and what the run tells of
    /// them, is in [`EpisodeOptions`](crate::options::EpisodeOptions), which are options
    /// of the run like any other. There is nothing to train or to search with here either.
    Episodes(Player),
}

/// A question for the caller: how good are these?
#[derive(Debug, Clone, PartialEq)]
pub struct Ask {
    /// The generation that they belong to.
    pub generation: u32,
    /// The creatures by the UUIDs of their contents. No two are the same. There may be
    /// none, when the generation has nothing new.
    pub creatures: Vec<(Arc<str>, Arc<Creature>)>,
    /// The seeds of the episodes that each of them has to play, in a run where the
    /// caller plays them. Another one has none.
    pub seeds: Vec<u32>,
}

/// What the caller found out about a creature.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Verdict {
    /// Its error. One that is not finite, or below zero, gives it the worst score there
    /// is.
    pub error: f64,
    /// Tags for it.
    pub tags: Vec<(String, String)>,
    /// The episodes that it played, if it did.
    pub trials: Vec<Trial>,
}

impl Verdict {
    /// The verdict on a creature that played these episodes. The mean of their rewards
    /// decides. From zero up there is no error, and below it is as large as the mean is
    /// low.
    pub fn of_trials(trials: Vec<Trial>) -> Self {
        let rewards = trials.iter().map(|trial| trial.reward);
        let mean = mean(rewards.clone());
        let rewards: Vec<_> = rewards.map(number).collect();
        Self {
            error: match mean {
                mean if !mean.is_finite() => f64::INFINITY,
                mean if mean >= 0.0 => 0.0,
                mean => -mean,
            },
            tags: vec![
                ("trialRewards".to_owned(), rewards.join(",")),
                (MEAN_REWARD.to_owned(), number(mean)),
            ],
            trials,
        }
    }
}

/// The tag with the mean reward of a creature.
pub(super) const MEAN_REWARD: &str = "meanReward";

/// How often a run that waits for its caller looks at the clock.
const LOOK: Duration = Duration::from_millis(100);

/// What the run and its caller have to say to each other.
#[derive(Debug, Default)]
pub(super) struct Hearing {
    now: Mutex<Now>,
    changed: Condvar,
}

#[derive(Debug, Default)]
enum Now {
    /// Nobody waits for an answer.
    #[default]
    Quiet,
    /// The run waits for so many verdicts on a generation.
    Asked {
        generation: u32,
        count: usize,
    },
    Answered(Vec<Verdict>),
    /// The caller cannot answer any more.
    Failed(String),
}

impl Hearing {
    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the answer for a `generation`, one verdict for each creature in order. Says
    /// whether the run still waited for it.
    pub(super) fn answer(&self, generation: u32, verdicts: Vec<Verdict>) -> Result<bool, Error> {
        let mut now = self.now();
        let Now::Asked {
            generation: asked,
            count,
        } = *now
        else {
            return Ok(false);
        };
        if asked != generation {
            return Ok(false);
        }
        if verdicts.len() != count {
            return Err(Error::invalid(format!(
                "there are {} verdicts for the {count} creatures of generation {generation}",
                verdicts.len()
            )));
        }
        *now = Now::Answered(verdicts);
        self.changed.notify_all();
        Ok(true)
    }

    /// Takes it that no answer will come any more, and `why`.
    pub(super) fn fail(&self, why: &str) {
        *self.now() = Now::Failed(why.to_owned());
        self.changed.notify_all();
    }

    /// Puts a question to the caller, and waits for the answer. It is `None` once `go_on`
    /// answered `false`.
    pub(super) fn ask(
        &self,
        ask: Ask,
        notes: &Notes,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Vec<Verdict>>, Error> {
        let mut now = self.now();
        if !matches!(*now, Now::Failed(_)) {
            *now = Now::Asked {
                generation: ask.generation,
                count: ask.creatures.len(),
            };
            notes.ask(ask);
        }
        loop {
            match &mut *now {
                Now::Answered(verdicts) => {
                    let verdicts = std::mem::take(verdicts);
                    *now = Now::Quiet;
                    return Ok(Some(verdicts));
                }
                Now::Failed(why) => {
                    let why = format!("the caller could not score the creatures: {why}");
                    return Err(Error::invalid(why));
                }
                Now::Quiet | Now::Asked { .. } => {}
            }
            if !go_on() {
                *now = Now::Quiet;
                return Ok(None);
            }
            let waited = self.changed.wait_timeout(now, LOOK);
            (now, _) = waited.unwrap_or_else(PoisonError::into_inner);
        }
    }
}

/// Turns `verdicts` into scores, which took `ms` milliseconds to reach.
pub(super) fn scores(
    entrants: &[Entrant],
    verdicts: Vec<Verdict>,
    ms: f64,
    cost_of_growth: f64,
    log: &mut Log,
) -> Scores {
    let from = Instant::now();
    let mut scores = Scores::default();
    for (entrant, verdict) in entrants.iter().zip(verdicts) {
        let error = verdict.error;
        let score = if error.is_finite() && error >= 0.0 {
            score_of(entrant.creature, error, cost_of_growth).map_err(|cause| cause.to_string())
        } else {
            Err(format!("its error is {}", number(error)))
        };
        let (error, score) = match score {
            Ok(score) => {
                scores.by_library += 1;
                (error, score)
            }
            Err(why) => {
                log.warn(format!(
                    "[NEAT-AI] The creature {} gets the worst score: {why}",
                    entrant.name
                ));
                (f64::INFINITY, f64::NEG_INFINITY)
            }
        };
        scores.creatures.push(Scored {
            error,
            score,
            ms: ms / entrants.len() as f64,
            given_up_after: None,
            tags: verdict.tags,
        });
    }
    scores.scoring_ms = from.elapsed().as_secs_f64() * 1000.0;
    scores
}
