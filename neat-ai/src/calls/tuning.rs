//! The calls that tune the fittest creature.
//!
//! The caller has the creatures and gives only those that a tuning asks for. What
//! comes out can be large too, so it waits here until the caller takes it, one
//! creature at a time.

use std::cell::Cell;
use std::collections::VecDeque;

use neat_core::{Creature, JsonValue};

use super::kept::Kept;
use super::search::control;
use super::{Answer, Request, object};
use crate::Error;
use crate::discovery::log::{Line, Log};
use crate::discovery::search::Control;
use crate::random::{self, SeededRandom};
use crate::tuning::{
    Generation, Member, Outcomes, Partner, Peers, Remembering, Scored, Share, StepSize, Tuner,
};

static TUNINGS: Kept<Tuning> = Kept::new();

/// The tuning that `request` names. It starts empty.
fn with<T>(
    request: &Request,
    work: impl FnOnce(&mut Tuning) -> Result<T, Error>,
) -> Result<T, Error> {
    TUNINGS.with(request, "tuning", work)
}

#[derive(Default)]
struct Tuning {
    generation: Option<Generation>,
    random: Random,
    /// The candidates that the caller has yet to take.
    found: VecDeque<Creature>,
}

/// Random numbers that follow from a seed, or that the operating system gives.
#[derive(Default)]
struct Random(Option<SeededRandom>);

impl Random {
    fn next(&mut self) -> f64 {
        self.0
            .as_mut()
            .map_or_else(random::number, SeededRandom::next)
    }
}

/// Starts to tune the fittest creature of a generation. Every score may be text,
/// for JSON has no word for one that is not finite.
///
/// Answers with the `size` that the candidates are to come to, the `source` that the
/// creature most likely came from and the one it `wants` first. A creature is named
/// by its `uuid`. The one that was put back has none, and `restoredTags` has its
/// tags. Without a `size` there is nothing to tune beside.
pub(super) fn start(request: &Request) -> Answer {
    let fittest = scored(request, "fittest", "score")?;
    let previous = request.optional("previous").and_then(JsonValue::as_object);
    let species = match request.optional("species") {
        Some(_) => Some(request.names("species")?),
        None => None,
    };
    let peers = Peers {
        previous: previous
            .map(|previous| member(&Request(previous)))
            .transpose()?,
        population: request.list("population", member)?,
        species,
        closest_species: request.names("closestSpecies")?,
        remembering: request.list("remembering", |creature| {
            Ok(Remembering {
                uuid: creature.text("uuid")?.to_string(),
                score: creature.score("score")?,
                score_before: creature.score("scoreBefore")?,
            })
        })?,
    };
    let generation = Generation::new(
        fittest,
        peers,
        size(request)?,
        request.truthy("feedbackLoop"),
        step(request)?,
    )?;
    let Some(mut generation) = generation else {
        return Ok(vec![]);
    };
    let mut random = Random(request.seeded(0));
    let source = generation.source().map_or(JsonValue::Null, partner);
    let restored = generation
        .restored()
        .map(|restored| JsonValue::Array(restored.creature.tags().as_slice().to_vec()));
    let answer = vec![
        ("size", JsonValue::Number(generation.size() as f64)),
        ("source", source),
        ("restoredTags", restored.unwrap_or(JsonValue::Null)),
        ("wants", wants(&mut generation, &mut random)?),
    ];
    with(request, |tuning| {
        tuning.generation = Some(generation);
        tuning.random = random;
        Ok(answer)
    })
}

/// Makes candidates with the `creature` that the last answer wanted, or without one
/// when it wanted the restored creature. Answers with how many it `found`, for
/// [`take`], and the one it `wants` next.
///
/// `run` is the caller's name for this call, and `discovery.look` has what it logs.
/// A `stop` through that ends it early, with the candidates it has by then.
pub(super) fn tune(request: &Request) -> Answer {
    let control = control(request.text("run")?);
    let creature = match request.optional("creature") {
        Some(_) => Some(scored(request, "creature", "score")?),
        None => None,
    };
    with(request, |tuning| {
        let Some(generation) = &mut tuning.generation else {
            return Err(Error::invalid("this tuning has not started"));
        };
        let random = &mut tuning.random;
        let mut log = Log::default();
        let found = generation.tune(
            creature,
            &mut || random.next(),
            &|| control.is_stopped(),
            &mut log,
        );
        say(&control, log);
        let found = found?;
        let count = found.len() as f64;
        tuning.found.extend(found);
        Ok(vec![
            ("found", JsonValue::Number(count)),
            ("wants", wants(generation, random)?),
        ])
    })
}

/// Tunes a creature beside one that was trained from it. `rounds` says how many
/// candidates to make, and with `backtrack` that they stay near the creature. The
/// answer has under `found` how many each round gave, for [`take`]. `cutShort` says
/// that a stop, as in [`tune`], left some out. As there, `run` names the call, and
/// `discovery.look` has what it logs.
pub(super) fn result(request: &Request) -> Answer {
    let control = control(request.text("run")?);
    let source = scored(request, "source", "score")?;
    let trained = scored(request, "trained", "trainedScore")?;
    let mut tuner = Tuner::new(source, request.truthy("feedbackLoop"), step(request)?);
    let mut random = Random(request.seeded(0));
    let stopped = Cell::new(false);
    let stop = || {
        stopped.set(control.is_stopped());
        stopped.get()
    };
    let mut log = Log::default();
    let found = request.list("rounds", |round| {
        let (count, backtrack) = (round.count("count")?, round.truthy("backtrack"));
        let mut random = || random.next();
        tuner.improve(&trained, count, backtrack, &mut random, &stop, &mut log)
    });
    say(&control, log);
    let found = found?;
    let counts = found
        .iter()
        .map(|found| JsonValue::Number(found.len() as f64));
    let counts = JsonValue::Array(counts.collect());
    with(request, |tuning| {
        tuning.found.extend(found.into_iter().flatten());
        Ok(vec![
            ("found", counts),
            ("cutShort", JsonValue::Bool(stopped.get())),
        ])
    })
}

/// Hands over the first of the candidates still here.
pub(super) fn take(request: &Request) -> Answer {
    let creature = with(request, |tuning| {
        let creature = tuning.found.pop_front();
        creature.ok_or_else(|| Error::invalid("this tuning has no candidate left"))
    })?;
    let creature = creature
        .to_json()
        .map_err(|cause| Error::invalid(format!("a candidate cannot be written: {cause}")))?;
    let creature = JsonValue::parse(&creature)
        .map_err(|cause| Error::invalid(format!("a candidate is not JSON: {cause}")))?;
    Ok(vec![("creature", creature)])
}

/// Drops a tuning. This has to come, also after a call that failed.
pub(super) fn end(request: &Request) -> Answer {
    TUNINGS.end(request, "tuning")?;
    Ok(vec![])
}

/// Leaves the lines of `log` for `discovery.look`.
fn say(control: &Control, log: Log) {
    for Line { level, text } in log.lines {
        control.journal.say(level, text);
    }
}

fn wants(generation: &mut Generation, random: &mut Random) -> Result<JsonValue, Error> {
    let wanted = generation.partner(&mut || random.next())?;
    Ok(wanted.map_or(JsonValue::Null, partner))
}

fn partner(partner: &Partner) -> JsonValue {
    let (operation, uuid) = match partner {
        Partner::Member(uuid) => ("fineTuneImprovement", Some(uuid)),
        Partner::Restored => ("fineTuneImprovement", None),
        Partner::Retry(uuid) => ("retry", Some(uuid)),
    };
    let uuid = uuid.map_or(JsonValue::Null, |uuid| JsonValue::String(uuid.clone()));
    object([
        ("operation", JsonValue::String(operation.to_string())),
        ("uuid", uuid),
    ])
}

fn member(creature: &Request) -> Result<Member, Error> {
    Ok(Member {
        uuid: creature.text("uuid")?.to_string(),
        score: creature.score("score")?,
    })
}

fn scored(request: &Request, creature: &str, name: &str) -> Result<Scored, Error> {
    Ok(Scored {
        creature: request.creature_at(creature)?,
        score: request.score(name)?,
    })
}

fn step(request: &Request) -> Result<StepSize, Error> {
    let Some(step) = request
        .optional("quantumStep")
        .and_then(JsonValue::as_object)
    else {
        return Ok(StepSize::FIXED);
    };
    let step = Request(step);
    Ok(StepSize {
        min: step.number("minStep")?,
        max: step.number("maxStep")?,
        error_scale: step.number("errorScale")?,
    })
}

fn size(request: &Request) -> Result<usize, Error> {
    let share = Request(request.object("share")?);
    let mut outcomes = Outcomes::new(share.count("successRateWindow")?);
    for improved in request.array("outcomes")? {
        outcomes.record(improved.is_truthy());
    }
    let share = Share {
        min: share.number("minPopulationFraction")?,
        max: share.number("maxPopulationFraction")?,
        base: share.number("basePopulationFraction")?,
    };
    Ok(outcomes.size(
        &share,
        request.count("populationSize")?,
        request.count("filled")?,
    ))
}

#[cfg(test)]
mod tests;
