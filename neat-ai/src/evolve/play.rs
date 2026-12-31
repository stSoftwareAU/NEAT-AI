//! The part of a run whose creatures learn by playing episodes.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use neat_core::{Creature, compile_creature};
use serde::Serialize;

use super::events::{Happening, Notes};
use super::judge::{Ask, MEAN_REWARD, Verdict};
use super::lanes::in_lanes;
use super::member::Member;
use crate::discovery::log::Log;
use crate::episodes::{Buffers, Environment, Player, Seeds, Trial, check, mean, play_on};
use crate::error::Error;
use crate::ffi::panic_message;
use crate::options::{EpisodeOptions, Value};

#[cfg(test)]
mod tests;

/// What a creature got for the episodes that it played.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Played {
    /// The generation that it played them in.
    pub generation: u32,
    /// The creature.
    pub creature_uuid: String,
    /// The reward of each episode.
    pub trial_rewards: Vec<f64>,
    /// The mean of those.
    pub mean_reward: f64,
    /// How far they are from it: the standard deviation.
    pub std_reward: f64,
    /// The error that the creature gets for that.
    pub error: f64,
}

/// How far a run has come at a generation.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Milestone {
    /// The generation.
    pub generation: u32,
    /// The mean reward of its best creature.
    pub best_score: f64,
    /// How many neurons that has, the inputs included.
    pub best_neurons: usize,
    /// How many synapses that has.
    pub best_synapses: usize,
    /// How many steps the episodes of the generation had, on average.
    pub mean_episode_steps: f64,
    /// How long the generation took.
    pub generation_wall_clock_ms: f64,
}

impl Milestone {
    /// The milestone of a generation whose time is still to come.
    pub(super) fn of(generation: u32, best: &Member, steps: f64) -> Self {
        let shape = best.creature().structure();
        let reward = best.tagged_number(MEAN_REWARD);
        Self {
            generation,
            best_score: reward.filter(|it| it.is_finite()).unwrap_or(best.rank()),
            best_neurons: shape.input + shape.neurons.len(),
            best_synapses: shape.synapses.len(),
            mean_episode_steps: steps,
            generation_wall_clock_ms: 0.0,
        }
    }
}

/// Whether a `generation` has a milestone: 1, 2 and 5, ten and a hundred times as many,
/// and from 1000 on each power of ten.
pub(super) const fn is_milestone(generation: u32) -> bool {
    let mut digit = generation;
    while digit >= 10 && digit.is_multiple_of(10) {
        digit /= 10;
    }
    matches!(digit, 1) || generation <= 1000 && matches!(digit, 2 | 5)
}

/// The episodes of a run, and who plays them.
#[derive(Debug)]
pub(super) struct Episodes {
    pub(super) seeds: Seeds,
    /// Whether the run tells of its milestones.
    pub(super) statistics: bool,
    /// Nothing if the caller plays.
    stage: Option<Stage>,
}

/// Where the creatures of a run play.
struct Stage {
    make: Arc<dyn Fn() -> Box<dyn Environment> + Send + Sync>,
    /// The environments that nobody plays in just now.
    free: Mutex<Vec<Box<dyn Environment>>>,
}

impl std::fmt::Debug for Stage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Stage")
    }
}

impl Episodes {
    /// The episodes that `options` ask for, with seeds that follow from `base`. An
    /// environment that `first` cannot play in is refused.
    pub(super) fn new(
        player: Player,
        options: &Value,
        base: u32,
        first: &Creature,
    ) -> Result<Self, Error> {
        let options = EpisodeOptions::read(options)?;
        let stage = match player {
            Player::Caller => None,
            Player::Run(make) => {
                let environment = caught(|| Ok(make()))?;
                check(&*environment, first)?;
                Some(Stage {
                    make,
                    free: Mutex::new(vec![environment]),
                })
            }
        };
        Ok(Self {
            seeds: Seeds {
                count: options.episodes_per_creature,
                base,
                fixed: options.fixed_seed_set,
            },
            statistics: options.statistics,
            stage,
        })
    }

    /// Whether the run plays them itself.
    pub(super) const fn plays(&self) -> bool {
        self.stage.is_some()
    }

    /// Has the creatures of `ask` play on so many `threads`. Says how they did, and how
    /// many milliseconds the threads were busy. It is `None` if the caller plays, and
    /// `Some(Ok(None))` once `go_on` answered `false`.
    #[allow(clippy::type_complexity)]
    pub(super) fn play(
        &self,
        threads: usize,
        ask: &Ask,
        log: &mut Log,
        go_on: &dyn Fn() -> bool,
    ) -> Option<Result<Option<(Vec<Verdict>, f64)>, Error>> {
        let stage = self.stage.as_ref()?;
        // Of the creatures whose episodes cannot be played, the first one ends them all.
        let fault = Mutex::new(None);
        let is_sound = || lock(&fault).is_none();
        let played = in_lanes(
            threads,
            &ask.creatures,
            &|| go_on() && is_sound(),
            |(name, creature), go_on| {
                let start = Instant::now();
                let trials = stage.play(creature, &ask.seeds, go_on);
                let (trials, broken) = trials.unwrap_or_else(|cause| {
                    lock(&fault).get_or_insert(cause);
                    (Vec::new(), None)
                });
                let broken = broken
                    .map(|why| format!("[NEAT-AI] The creature {name} cannot be activated: {why}"));
                let busy = start.elapsed().as_secs_f64() * 1000.0;
                (Verdict::of_trials(trials), broken, busy)
            },
        );
        if let Some(fault) = lock(&fault).take() {
            return Some(Err(fault));
        }
        Some(Ok(played.map(|played| {
            let mut busy = 0.0;
            let verdicts = played.into_iter().map(|(verdict, broken, ms)| {
                busy += ms;
                if let Some(broken) = broken {
                    log.warn(broken);
                }
                verdict
            });
            (verdicts.collect(), busy)
        })))
    }
}

impl Stage {
    /// Plays an episode for each of `seeds`. A creature that cannot be activated does as
    /// badly as can be, and the text says why it cannot.
    fn play(
        &self,
        creature: &Creature,
        seeds: &[u32],
        go_on: &dyn Fn() -> bool,
    ) -> Result<(Vec<Trial>, Option<String>), Error> {
        let mut network = match compile_creature(creature.structure()) {
            Ok(network) => network,
            Err(cause) => return Ok((vec![Trial::WORST; seeds.len()], Some(cause.to_string()))),
        };
        let mut buffers = Buffers::of(creature);
        // One that failed does not come back.
        let mut environment = match lock(&self.free).pop() {
            Some(environment) => environment,
            None => caught(|| Ok((self.make)()))?,
        };
        let trials = seeds.iter().map(|seed| {
            let episode =
                caught(|| play_on(&mut *environment, &mut network, &mut buffers, *seed, go_on));
            episode.map(|episode| episode.trial)
        });
        let trials = trials.collect::<Result<_, Error>>()?;
        lock(&self.free).push(environment);
        Ok((trials, None))
    }
}

/// What `work` in an environment comes to. A panic in it is an error like any other.
fn caught<Made>(work: impl FnOnce() -> Result<Made, Error>) -> Result<Made, Error> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).unwrap_or_else(|panic| {
        let why = panic_message(&*panic);
        Err(Error::invalid(format!("the environment panicked: {why}")))
    })
}

fn lock<Held>(held: &Mutex<Held>) -> std::sync::MutexGuard<'_, Held> {
    held.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Tells how the creatures with these `uuids` did in a `generation`, unless they are of
/// no use. Says how many steps an episode had, on average.
pub(super) fn tell<'a>(
    generation: u32,
    uuids: impl Iterator<Item = &'a str>,
    verdicts: &[Verdict],
    notes: &Notes,
) -> f64 {
    let (mut steps, mut episodes) = (0.0, 0.0);
    for (uuid, verdict) in uuids.zip(verdicts) {
        let rewards = verdict.trials.iter().map(|trial| trial.reward);
        steps += verdict
            .trials
            .iter()
            .map(|it| f64::from(it.steps))
            .sum::<f64>();
        episodes += verdict.trials.len() as f64;
        let mean_reward = mean(rewards.clone());
        if !mean_reward.is_finite() {
            continue;
        }
        let spread = mean(rewards.clone().map(|reward| (reward - mean_reward).powi(2)));
        notes.happened(Happening::EpisodeTrials(Played {
            generation,
            creature_uuid: uuid.to_owned(),
            trial_rewards: rewards.collect(),
            mean_reward,
            std_reward: spread.sqrt(),
            error: verdict.error,
        }));
    }
    if episodes > 0.0 {
        steps / episodes
    } else {
        0.0
    }
}
