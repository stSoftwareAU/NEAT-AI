//! Intelligent design: gives neurons another squash and keeps what helps.
//!
//! - [`Scan`] tries one squash on every hidden neuron, one neuron at a time, and
//!   writes each creature that scores better to a file.
//! - [`Design::combine`] puts all that a scan found into one creature.
//! - [`Design::change`] gives neurons the squashes that are already known to suit
//!   them, and [`knowledge`] says which those are.
//!
//! NEAT-AI-core owns which squash a neuron may take
//! ([`Creature::substitute_squash`]) and what that does to its synapses.

mod combine;
pub mod knowledge;
mod output;
mod scan;

use neat_core::{Creature, SquashTrialError, ValidateOptions};

use crate::Error;
use crate::discovery::scoring::{Evaluate, Score, Scoring};
use crate::discovery::search::Control;
use crate::js_text::{number, to_precision};

pub use scan::{Failure, Found, Improvement, Scan};

/// The tag that says what became of a neuron or a creature here.
const TAG: &str = "intelligentDesign";

/// How the changed creatures are measured.
#[derive(Clone, Copy)]
pub struct Design<'a> {
    /// Says how well a creature does.
    pub evaluator: &'a dyn Evaluate,
    /// The line to the caller, who may read along and stop the work.
    pub control: &'a Control,
    /// What a neuron or synapse takes off the score.
    pub cost_of_growth: f64,
    /// The score of the creature that is to be improved.
    pub best_score: f64,
}

impl Design<'_> {
    /// How well `creature` does, or `None` once `go_on` answered `false`. It gets
    /// tags that say so.
    fn score(
        &self,
        creature: &mut Creature,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<Score>, Error> {
        let options = ValidateOptions {
            forward_only: creature.structure().forward_only,
            ..ValidateOptions::default()
        };
        creature
            .validate(&options)
            .map_err(|cause| Error::Analysis(format!("a changed creature is broken: {cause}")))?;
        let scoring = Scoring {
            name: "Intelligent design",
            evaluator: self.evaluator,
            control: self.control,
            threads: 1,
            cost_of_growth: self.cost_of_growth,
        };
        let found = scoring.score(creature, go_on)?;
        if let Some(Score { error, score }) = found {
            creature.tags_mut().set("score", &number(score));
            creature.tags_mut().set("error", &number(error));
        }
        Ok(found)
    }

    /// Gives the neurons of `creature` the squashes in `changes`, and scores the
    /// outcome. A neuron that has its squash already stays as it is, and so does one
    /// that is frozen.
    pub fn change<'c>(
        &self,
        creature: &Creature,
        changes: impl IntoIterator<Item = (&'c str, &'c str)>,
    ) -> Result<(Creature, Score), Error> {
        let mut changed = creature.clone();
        for (uuid, squash) in changes {
            match substitute(&mut changed, uuid, squash) {
                Err(cause) if !stays(&cause) => return Err(Error::invalid(cause.to_string())),
                _ => {}
            }
        }
        let go_on = &mut || !self.control.is_stopped();
        let score = self.score(&mut changed, go_on)?;
        self.control.go_on()?;
        Ok((changed, score.expect("nothing stopped it")))
    }

    /// The end of a message about a creature that scores `score`.
    fn improved(&self, score: f64) -> String {
        let better = to_precision(score - self.best_score, 3);
        format!("score: {} improved by {better}", to_precision(score, 6))
    }
}

/// Whether `cause` says that a neuron has its squash already, or may not lose it. Then
/// there is nothing to change, which is no mistake.
fn stays(cause: &SquashTrialError) -> bool {
    use SquashTrialError::{Frozen, FrozenSynapse, NoOp};
    matches!(cause, NoOp { .. } | Frozen { .. } | FrozenSynapse { .. })
}

/// Gives the neuron called `uuid` another squash and a tag that says so. Answers
/// with the squash that it had.
pub(crate) fn substitute(
    creature: &mut Creature,
    uuid: &str,
    squash: &str,
) -> Result<String, SquashTrialError> {
    let previous = creature.substitute_squash(uuid, squash)?;
    let tags = creature.neuron_tags_mut(uuid);
    let tags = tags.expect("the neuron was just changed");
    tags.set(TAG, &format!("{previous} -> {squash}"));
    Ok(previous)
}
