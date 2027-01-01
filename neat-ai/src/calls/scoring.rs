//! The calls that measure creatures on the training data.
//!
//! The folder `data` holds it, `costName` is the cost function, `outputWeights` says
//! how much each output counts when they differ, and with `feedbackLoop` a creature
//! with loops remembers one record for the next. `rustScorer` has the settings of the
//! scorer that is a program of its own, with those in the environment variables `env`
//! behind them, and `temporary` is where that finds its creatures.

use std::path::Path;

use neat_core::{Creature, JsonValue};
use rust_scorer::cost::CostKind;

use super::cycle::output_weights;
use super::design::score;
use super::{Answer, Request, lines, object};
use crate::Error;
use crate::design::ProgramScorer;
use crate::discovery::log::Log;
use crate::evolve::cost;
use crate::evolve::fitness::{Entrant, Fitness, Scored};
use crate::evolve::scorer_program::Task;
use crate::options::{Environment, Racing, RustScorer, Value};

/// Answers with the mean `error` of the creature over the records. It is text, for
/// JSON has no word for one that is not finite.
pub(super) fn error(request: &Request, go_on: &dyn Fn() -> bool) -> Answer {
    let creature = request.creature()?;
    let rules = Rules::read(request)?;
    let mut log = Log::default();
    let error = rules.fitness().error(&creature, &mut log, go_on)?;
    let error = error.ok_or_else(stopped)?;
    Ok(vec![("error", score(error)), ("lines", lines(log))])
}

/// Scores the `candidates`, each a creature with its `uuid`, on so many `threads`.
/// `scored` holds the `uuid` and the `score` of the others in the population.
/// `racing` says when to give up a creature that cannot win, but not the
/// `elitism` best. Answers with the `scores` in the same order, and how they came
/// about.
pub(super) fn generation(request: &Request, go_on: &dyn Fn() -> bool) -> Answer {
    let candidates = request.list("candidates", |candidate| {
        Ok((candidate.text("uuid")?.to_string(), candidate.creature()?))
    })?;
    let entrants: Vec<_> = candidates
        .iter()
        .map(|(name, creature)| Entrant { name, creature })
        .collect();
    let scored = request.list("scored", |scored| {
        Ok((scored.text("uuid")?.to_string(), scored.score("score")?))
    })?;
    let scored: Vec<_> = scored
        .iter()
        .map(|(name, score)| (name.as_str(), *score))
        .collect();
    let rules = Rules::read(request)?;
    let fitness = Fitness {
        cost_of_growth: request.number("costOfGrowth")?,
        fewest: request.count("elitism")?,
        threads: request.count("threads")?,
        ..rules.fitness()
    };
    let mut log = Log::default();
    let scores = fitness.score(&entrants, &scored, &mut log, go_on)?;
    let scores = scores.ok_or_else(stopped)?;
    let race = scores.race.map(|race| {
        object([
            ("abandoned", count(race.abandoned)),
            ("raced", count(race.raced)),
            (
                "meanAbandonFraction",
                JsonValue::Number(race.mean_abandon_fraction),
            ),
            (
                "recordsSavedFraction",
                JsonValue::Number(race.records_saved_fraction),
            ),
        ])
    });
    let creatures = scores.creatures.iter().map(one).collect();
    Ok(vec![
        ("scores", JsonValue::Array(creatures)),
        ("records", JsonValue::Number(scores.records as f64)),
        ("race", race.unwrap_or(JsonValue::Null)),
        ("calls", count(scores.calls)),
        ("byProgram", count(scores.by_program)),
        ("byLibrary", count(scores.by_library)),
        ("libraryMs", JsonValue::Number(scores.library_ms)),
        ("scoringMs", JsonValue::Number(scores.scoring_ms)),
        ("lines", lines(log)),
    ])
}

/// What the calls that may use the scorer that is a program of its own share.
pub(super) struct Rules<'a> {
    data: &'a Path,
    cost: CostKind,
    output_weights: Option<Vec<f32>>,
    feedback_loop: bool,
    program: RustScorer,
    temporary: &'a Path,
    racing: Racing,
}

impl<'a> Rules<'a> {
    pub(super) fn read(request: &Request<'a>) -> Result<Self, Error> {
        let options = |name| {
            let options = request.optional(name);
            options.map_or(Value::Undefined, Value::from_json)
        };
        let data = request.path("data")?;
        let environment = request
            .optional("env")
            .map_or_else(|| Ok(Environment::default()), |_| request.environment())?;
        Ok(Self {
            data,
            cost: cost(request.text("costName")?)?,
            output_weights: output_weights(request)?,
            feedback_loop: request.truthy("feedbackLoop"),
            program: RustScorer::resolve(&options("rustScorer"), &environment)?,
            temporary: request.optional_text("temporary")?.map_or(data, Path::new),
            racing: Racing::read(&options("racing"))?,
        })
    }

    /// The scorer that is a program of its own, for creatures like `creature`.
    pub(super) fn program(&self, creature: &Creature) -> Result<ProgramScorer<'_>, Error> {
        let task = Task {
            data: self.data,
            cost: self.cost,
            output_weights: self.output_weights.as_deref(),
        };
        let (program, folder) = (&self.program, self.temporary);
        ProgramScorer::find(program, task, folder, creature, self.feedback_loop)
    }

    /// How to score one creature.
    fn fitness(&self) -> Fitness<'_> {
        Fitness {
            data: self.data,
            cost: self.cost,
            output_weights: self.output_weights.as_deref(),
            feedback_loop: self.feedback_loop,
            cost_of_growth: 0.0,
            program: &self.program,
            temporary: self.temporary,
            racing: &self.racing,
            fewest: 1,
            threads: 1,
        }
    }
}

fn one(scored: &Scored) -> JsonValue {
    object([
        ("error", score(scored.error)),
        ("score", score(scored.score)),
        ("ms", JsonValue::Number(scored.ms)),
        (
            "givenUpAfter",
            scored
                .given_up_after
                .map_or(JsonValue::Null, |records| JsonValue::Number(records as f64)),
        ),
    ])
}

pub(super) fn count(count: usize) -> JsonValue {
    JsonValue::Number(count as f64)
}

fn stopped() -> Error {
    Error::Analysis("the scoring was stopped".to_string())
}

#[cfg(test)]
mod tests;
