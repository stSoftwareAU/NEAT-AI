//! Creatures that learn by playing: an environment shows what it is like, the creature
//! acts, and what that is worth decides how fit it is.
//!
//! Write an [`Environment`] and give it to a run as
//! [`Judge::Episodes`](crate::evolve::Judge::Episodes). [`play`] plays a single episode,
//! for a look at a creature afterwards.

use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use neat_core::compile_creature;
use neat_core::{CompiledNetwork, Creature};

use crate::error::Error;

#[cfg(test)]
mod tests;

/// What went wrong in an environment.
pub type Fault = Box<dyn std::error::Error + Send + Sync>;

/// A world to play in, with the state that it is in.
///
/// Every thread of a run has an environment of its own, and plays one episode in it after
/// the other.
pub trait Environment: Send {
    /// How many numbers an observation has. A creature needs as many inputs.
    fn observation_len(&self) -> usize;

    /// Starts an episode, and writes what there is to see to `observation`.
    ///
    /// Everything that is random in it has to follow from `seed`, so that the same seed
    /// gives the same episode again. Nothing of the last episode may be left.
    ///
    /// # Errors
    /// When it cannot be played. The run ends then, and keeps its best creature.
    fn reset(&mut self, seed: u32, observation: &mut [f32]) -> Result<(), Fault>;

    /// Does what the `output` of a creature stands for, and writes what there is to see
    /// after that to `observation`.
    ///
    /// # Errors
    /// When it cannot be played on. The run ends then, and keeps its best creature.
    fn step(&mut self, output: &[f32], observation: &mut [f32]) -> Result<Step, Fault>;

    /// The most steps that an episode may have.
    fn max_steps(&self) -> u32 {
        5000
    }

    /// The longest that an episode may take.
    fn time_limit(&self) -> Duration {
        Duration::from_mins(1)
    }
}

/// What a step came to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Step {
    /// What it was worth. More is better.
    pub reward: f64,
    /// Whether the episode is over.
    pub terminated: bool,
}

/// Why an episode ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// The environment said so.
    Terminated,
    /// It had as many steps as it may have.
    MaxSteps,
    /// It took as long as it may take.
    TimeLimit,
    /// The creature saw, or did, what there is no number for.
    NotFinite,
    /// Whoever wanted it does not wait for it any more.
    Stopped,
}

/// An episode that is over.
#[derive(Debug, Clone, PartialEq)]
pub struct Episode {
    /// What all its steps were worth together, and how many there were.
    pub trial: Trial,
    /// Why it ended.
    pub end: End,
    /// How long it took.
    pub elapsed: Duration,
}

/// What an episode came to for the creature that played it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Trial {
    /// What all its steps were worth together.
    pub reward: f64,
    /// How many steps it had.
    pub steps: u32,
}

impl Trial {
    /// The worst that there is. It makes the creature of no use, whatever else it did.
    pub const WORST: Self = Self {
        reward: f64::NEG_INFINITY,
        steps: 0,
    };
}

/// Who plays the episodes of a run.
#[derive(Clone)]
pub enum Player {
    /// Whoever started the run. An [`Ask`](crate::evolve::Ask) says which creatures play
    /// and with which seeds, and
    /// [`Verdict::of_trials`](crate::evolve::Verdict::of_trials) says what came of it.
    Caller,
    /// The run itself, on its threads, in the environments that this makes.
    Run(Arc<dyn Fn() -> Box<dyn Environment> + Send + Sync>),
}

impl Player {
    /// The run plays, in the environments that `make` makes: one for each thread.
    pub fn of<E: Environment + 'static>(make: impl Fn() -> E + Send + Sync + 'static) -> Self {
        Self::Run(Arc::new(move || Box::new(make())))
    }
}

impl fmt::Debug for Player {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Caller => "Caller",
            Self::Run(_) => "Run",
        })
    }
}

/// Plays one episode in `environment` as `creature`, which starts without a memory.
///
/// # Errors
/// When the environment is not one for this creature or fails, or the creature is broken.
///
/// # Examples
/// ```
/// use neat_ai::episodes::{Environment, Fault, Step, play};
/// use neat_core::Creature;
///
/// /// It is worth more to answer with a number near the one that is shown.
/// struct Echo(f32);
///
/// impl Environment for Echo {
///     fn observation_len(&self) -> usize {
///         1
///     }
///     fn reset(&mut self, seed: u32, observation: &mut [f32]) -> Result<(), Fault> {
///         self.0 = (seed % 10) as f32;
///         observation[0] = self.0;
///         Ok(())
///     }
///     fn step(&mut self, output: &[f32], _: &mut [f32]) -> Result<Step, Fault> {
///         let reward = -f64::from((output[0] - self.0).abs());
///         Ok(Step { reward, terminated: true })
///     }
/// }
///
/// let creature = Creature::from_json(
///     r#"{"input": 1, "output": 1,
///         "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
///         "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 0.5}]}"#,
/// )?;
/// let episode = play(&mut Echo(0.0), &creature, 4)?;
/// assert_eq!(episode.trial.reward, -2.0);
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub fn play(
    environment: &mut dyn Environment,
    creature: &Creature,
    seed: u32,
) -> Result<Episode, Error> {
    check(environment, creature)?;
    let network = compile_creature(creature.structure());
    let mut network = network
        .map_err(|cause| Error::invalid(format!("the creature cannot be activated: {cause}")))?;
    let mut buffers = Buffers::of(creature);
    play_on(environment, &mut network, &mut buffers, seed, &|| true)
}

/// Refuses an `environment` that no episode can be played in, or not by `creature`.
pub(crate) fn check(environment: &dyn Environment, creature: &Creature) -> Result<(), Error> {
    let (shown, inputs) = (environment.observation_len(), creature.structure().input);
    let refused = if shown == 0 {
        "its observations have no numbers".to_owned()
    } else if environment.max_steps() == 0 {
        "its episodes may not have any steps".to_owned()
    } else if environment.time_limit().is_zero() {
        "its episodes may not take any time".to_owned()
    } else if shown != inputs {
        format!("its observations have {shown} numbers, and the creature has {inputs} inputs")
    } else {
        return Ok(());
    };
    Err(Error::invalid(format!(
        "the environment cannot be used: {refused}"
    )))
}

/// Where a creature reads what it sees, and writes what it does.
pub(crate) struct Buffers {
    observation: Vec<f32>,
    output: Vec<f32>,
}

impl Buffers {
    pub(crate) fn of(creature: &Creature) -> Self {
        Self {
            observation: vec![0.0; creature.structure().input],
            output: vec![0.0; creature.structure().output],
        }
    }
}

/// Plays an episode in an `environment` that [`check`] took. It stops once `go_on`
/// answers `false`.
pub(crate) fn play_on(
    environment: &mut dyn Environment,
    network: &mut CompiledNetwork,
    buffers: &mut Buffers,
    seed: u32,
    go_on: &dyn Fn() -> bool,
) -> Result<Episode, Error> {
    let failed = |fault: Fault| Error::invalid(format!("the environment failed: {fault}"));
    let (max_steps, time_limit) = (environment.max_steps(), environment.time_limit());
    let Buffers {
        observation,
        output,
    } = buffers;
    let start = Instant::now();
    let mut trial = Trial {
        reward: 0.0,
        steps: 0,
    };
    // Nothing that it remembers is of this episode.
    network.reset_state();
    observation.fill(0.0);
    environment.reset(seed, observation).map_err(failed)?;
    let end = loop {
        if !go_on() {
            break End::Stopped;
        }
        if observation.iter().any(|number| !number.is_finite()) {
            trial.reward = f64::NEG_INFINITY;
            break End::NotFinite;
        }
        network.activate_into(observation, output);
        if output.iter().any(|number| !number.is_finite()) {
            trial.reward = f64::NEG_INFINITY;
            break End::NotFinite;
        }
        let step = environment.step(output, observation).map_err(failed)?;
        trial.reward += step.reward;
        trial.steps += 1;
        if step.terminated {
            break End::Terminated;
        }
        if trial.steps >= max_steps {
            break End::MaxSteps;
        }
        if start.elapsed() >= time_limit {
            break End::TimeLimit;
        }
    };
    Ok(Episode {
        trial,
        end,
        elapsed: start.elapsed(),
    })
}

/// The mean of `rewards`.
pub(crate) fn mean(rewards: impl ExactSizeIterator<Item = f64>) -> f64 {
    let count = rewards.len() as f64;
    // Not `sum`, which starts at -0.
    rewards.fold(0.0, |total, reward| total + reward) / count
}

/// The seeds of the episodes that each creature plays in a generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Seeds {
    /// How many there are.
    pub count: u64,
    /// What they follow from.
    pub base: u32,
    /// Whether they are the same in every generation.
    pub fixed: bool,
}

impl Seeds {
    pub(crate) fn of(self, generation: u32) -> Vec<u32> {
        let generation = if self.fixed { 0 } else { generation };
        let seed = |trial| derive(self.base, generation, trial as u32);
        (0..self.count).map(seed).collect()
    }
}

/// Mixes three numbers into one, so that the seeds of one generation have nothing to do
/// with those of the next.
const fn derive(base: u32, generation: u32, trial: u32) -> u32 {
    let mut hash = (base ^ generation).wrapping_mul(0x85eb_ca6b);
    hash ^= hash >> 13;
    hash = (hash ^ trial).wrapping_mul(0xc2b2_ae35);
    hash ^ (hash >> 16)
}
