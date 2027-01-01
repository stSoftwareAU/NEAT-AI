//! Scoring many creatures at a time.

use std::path::PathBuf;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use neat_core::Creature;
use neat_core::score::{ScoreComponents, ScoreError, calculate_score, compute_score_components};
use rust_scorer::cost::CostKind;
use rust_scorer::one_creature::{Memory, mean_error};

use super::log::Level;
use super::search::Control;
use crate::Error;
use crate::js_text::number;

/// The error of a creature whose outputs are not finite.
pub(crate) const WORST_ERROR: f64 = 9_007_199_254_740_991.0;

/// Says how well a creature does.
pub trait Evaluate: Sync {
    /// The mean error of `creature`, or `None` once `go_on` answered `false`.
    /// Several threads ask at a time, each about another creature.
    fn error(
        &self,
        creature: &Creature,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<f64>, Error>;
}

/// Measures a creature on training data, with NEAT-AI-scorer.
#[derive(Debug, Clone)]
pub struct Scorer {
    /// The files with the training data, in order.
    pub files: Vec<PathBuf>,
    /// The cost function.
    pub cost: CostKind,
    /// How much each output counts, when they differ.
    pub output_weights: Option<Vec<f32>>,
    /// Whether a creature with loops remembers one sample for the next.
    pub feedback_loop: bool,
}

impl Evaluate for Scorer {
    fn error(
        &self,
        creature: &Creature,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<f64>, Error> {
        let structure = creature.structure();
        let mut files = self.files.clone();
        let mut memory = Memory::Cleared;
        if self.feedback_loop && !structure.forward_only {
            // The TypeScript package takes the last file first.
            files.reverse();
            memory = Memory::Kept;
        }
        let weights = self.output_weights.as_deref();
        mean_error(structure, &files, self.cost, weights, memory, go_on)
            .map_err(|cause| Error::Analysis(format!("a creature cannot be scored: {cause}")))
    }
}

/// How well a creature does.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Score {
    /// Its mean error.
    pub error: f64,
    /// Its score, which also counts how large it is.
    pub score: f64,
}

/// How to score creatures.
pub(crate) struct Scoring<'a> {
    /// The name that the log lines start with.
    pub(crate) name: &'a str,
    pub(crate) evaluator: &'a dyn Evaluate,
    pub(crate) control: &'a Control,
    /// How many creatures to score at a time.
    pub(crate) threads: usize,
    /// What a neuron or synapse takes off the score.
    pub(crate) cost_of_growth: f64,
}

impl Scoring<'_> {
    /// Scores `creatures`. The answers are in the same order, whichever is done
    /// first. `tell` hears of each at once, with its place.
    pub(super) fn run(
        &self,
        creatures: &[&Creature],
        tell: impl Fn(usize, Score) + Sync,
    ) -> Result<Vec<Score>, Error> {
        let next = AtomicUsize::new(0);
        let failure = OnceLock::new();
        let scores: Vec<_> = creatures.iter().map(|_| OnceLock::new()).collect();
        let go_on = || failure.get().is_none() && !self.control.is_stopped();
        let work = || {
            while go_on()
                && let at = next.fetch_add(1, Ordering::Relaxed)
                && let Some(creature) = creatures.get(at)
            {
                match self.score(creature, &mut || go_on()) {
                    Ok(Some(score)) => {
                        tell(at, score);
                        scores[at].set(score).expect("each has one turn");
                    }
                    // The next look at `go_on` says why.
                    Ok(None) => {}
                    // The first failure stands.
                    Err(cause) => drop(failure.set(cause)),
                }
            }
        };
        thread::scope(|scope| {
            for _ in 0..self.threads.min(creatures.len()).max(1) {
                scope.spawn(work);
            }
        });
        if let Some(cause) = failure.into_inner() {
            return Err(cause);
        }
        self.control.go_on()?;
        let scores = scores.into_iter().map(OnceLock::into_inner);
        Ok(scores
            .map(|score| score.expect("nothing stopped it"))
            .collect())
    }

    /// The error and the score of `creature`, or `None` when it was stopped.
    pub(crate) fn score(
        &self,
        creature: &Creature,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<Score>, Error> {
        let Some(mut error) = self.evaluator.error(creature, go_on)? else {
            return Ok(None);
        };
        if !error.is_finite() {
            let warning = format!(
                "[{}] The mean error of a creature is {}, which counts as the worst there is",
                self.name,
                number(error)
            );
            self.control.journal.say(Level::Warn, warning);
            error = WORST_ERROR;
        }
        let score = score_of(creature, error, self.cost_of_growth)?;
        Ok(Some(Score { error, score }))
    }
}

/// The score of `creature` with this mean `error`, less `cost_of_growth` for each
/// neuron and synapse.
pub(crate) fn score_of(creature: &Creature, error: f64, cost_of_growth: f64) -> Result<f64, Error> {
    Extent::of(creature)?.score(error, cost_of_growth)
}

/// What a creature loses score for besides its error. It is small, where a creature is
/// not.
pub(crate) struct Extent {
    components: ScoreComponents,
    version: Option<String>,
}

impl Extent {
    pub(crate) fn of(creature: &Creature) -> Result<Self, Error> {
        let structure = creature.structure();
        Ok(Self {
            components: compute_score_components(structure).map_err(no_score)?,
            version: structure.semantic_version.clone(),
        })
    }

    /// The score of that creature with this mean `error`, less `cost_of_growth` for each
    /// neuron and synapse.
    pub(crate) fn score(&self, error: f64, cost_of_growth: f64) -> Result<f64, Error> {
        let version = self.version.as_deref();
        calculate_score(error, &self.components, cost_of_growth, version).map_err(no_score)
    }
}

#[expect(clippy::needless_pass_by_value, reason = "it is for `map_err`")]
fn no_score(cause: ScoreError) -> Error {
    Error::Analysis(format!("a creature cannot be given a score: {cause}"))
}
