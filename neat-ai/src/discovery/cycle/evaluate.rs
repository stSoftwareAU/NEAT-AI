//! Scoring many creatures at a time.

use std::path::PathBuf;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use neat_core::score::{ScoreError, calculate_score, compute_score_components};
use neat_core::{Creature, JsonValue};
use rust_scorer::cost::CostKind;
use rust_scorer::one_creature::{Memory, mean_error};

use super::{Evaluated, Proposed, Run, object, string};
use crate::Error;
use crate::js_text::{compact, number};

/// The error of a creature whose outputs are not finite.
const WORST_ERROR: f64 = 9_007_199_254_740_991.0;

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

impl Run<'_> {
    /// Scores `tasks`, where nothing stands for the creature that was searched.
    /// The answers are in the order of the tasks, whichever is done first.
    pub(super) fn evaluate(&self, tasks: Vec<Option<Proposed>>) -> Result<Vec<Evaluated>, Error> {
        let next = AtomicUsize::new(0);
        let failure = OnceLock::new();
        let results: Vec<_> = tasks.iter().map(|_| OnceLock::new()).collect();
        let go_on = || failure.get().is_none() && !self.control.is_stopped();
        let work = || {
            while go_on()
                && let at = next.fetch_add(1, Ordering::Relaxed)
                && let Some(task) = tasks.get(at)
            {
                match self.score(task.as_ref(), &mut || go_on()) {
                    Ok(Some(result)) => results[at].set(result).expect("each has one turn"),
                    // The next look at `go_on` says why.
                    Ok(None) => {}
                    // The first failure stands.
                    Err(cause) => drop(failure.set(cause)),
                }
            }
        };
        thread::scope(|scope| {
            for _ in 0..self.cycle.threads.clamp(1, tasks.len()) {
                scope.spawn(work);
            }
        });
        if let Some(cause) = failure.into_inner() {
            return Err(cause);
        }
        self.control.go_on()?;
        let evaluated = tasks.into_iter().zip(results).map(|(proposed, result)| {
            let (error, score) = result.into_inner().expect("nothing stopped it");
            Evaluated {
                proposed,
                error,
                score,
            }
        });
        Ok(evaluated.collect())
    }

    /// The error and the score of one creature, or `None` when it was stopped.
    fn score(
        &self,
        proposed: Option<&Proposed>,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<(f64, f64)>, Error> {
        let creature = proposed.map_or(&*self.cycle.creature, |one| &one.built.creature);
        let Some(mut error) = self.evaluator.error(creature, go_on)? else {
            return Ok(None);
        };
        if !error.is_finite() {
            self.warn(format!(
                "The mean error of a creature is {}, which counts as the worst there is",
                number(error)
            ));
            error = WORST_ERROR;
        }
        let structure = creature.structure();
        let refused = |cause: ScoreError| {
            Error::Analysis(format!("a creature cannot be given a score: {cause}"))
        };
        let components = compute_score_components(structure).map_err(refused)?;
        let version = structure.semantic_version.as_deref();
        let cost = self.cycle.cost_of_growth;
        let score = calculate_score(error, &components, cost, version).map_err(refused)?;

        let kind = if proposed.is_some() {
            "candidate"
        } else {
            "original"
        };
        let result = object([
            ("kind", Some(string(kind))),
            ("change", proposed.map(|one| string(one.change_type()))),
            ("error", Some(JsonValue::Number(error))),
            ("score", Some(JsonValue::Number(score))),
        ]);
        let result = compact(&JsonValue::Object(result));
        self.detail(format!("Evaluation result {result}"));
        Ok(Some((error, score)))
    }
}
