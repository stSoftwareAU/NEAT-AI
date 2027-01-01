//! The calls that run a whole evolution.
//!
//! `evolve.start` gives a run a number and lets it go. The caller then asks with
//! `evolve.next` what there is to say, until it hears how the run ended. That is the
//! last it hears of the number.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

use neat_core::{Creature, JsonValue};
use serde::Serialize;

use super::mutation::squash_draws;
use super::search::{gpu, usage};
use super::{Answer, Request, line, object};
use crate::Error;
use crate::colour::Colours;
use crate::episodes::{Player, Trial};
use crate::evolve::events::Note;
use crate::evolve::{
    Ask, Ended, Evolution, Failure, Judge, Operators, Setup, Verdict, training_refusal,
};
use crate::ffi::{describe, failure};
use crate::mutation::operator;
use crate::options::{Host, Value};

/// The number of the last run, and the runs that somebody still asks after.
static RUNS: Mutex<(u64, BTreeMap<u64, Arc<Evolution>>)> = Mutex::new((0, BTreeMap::new()));

fn runs<A>(look: impl FnOnce(&mut (u64, BTreeMap<u64, Arc<Evolution>>)) -> A) -> A {
    look(&mut RUNS.lock().unwrap_or_else(PoisonError::into_inner))
}

fn run(request: &Request) -> Result<(u64, Arc<Evolution>), Error> {
    let number = request.count("run")? as u64;
    let run = runs(|runs| runs.1.get(&number).cloned());
    let run = run.ok_or_else(|| Error::invalid(format!("there is no run {number}")))?;
    Ok((number, run))
}

/// Says why a run that trains `trainPerGen` creatures in each generation and measures
/// them with `costName` cannot start, if it cannot.
pub(super) fn check(request: &Request) -> Answer {
    let refusal = training_refusal(
        request.count("trainPerGen")? as u64,
        request.text("costName")?,
    );
    let refusal = refusal.map_or(JsonValue::Null, |(reason, message)| {
        object([
            ("reason", JsonValue::String(reason.to_owned())),
            ("message", JsonValue::String(message)),
        ])
    });
    Ok(vec![("refusal", refusal)])
}

/// Starts to evolve the first creature of `lines` on the data in `data`, with the
/// other ones in its population. Answers with the number of the `run`. Without `data`
/// the caller has the creatures play `episodes`: `evolve.next` tells which and with which
/// seeds, and `evolve.scored` takes what came of it. Older packages leave `episodes` out,
/// and choose the seeds themselves.
///
/// It takes the `options` as they were written, with the names of the operators to
/// `mutate` with, the only `squashDraws` if there are any, and the `dna` to try. Of the
/// machine it needs the `cores`, the environment in `env` and the `library` that the
/// program for the GPU is beside. Its time counts from `start`.
pub(super) fn start(request: &Request, lines: &[&str]) -> Answer {
    let creatures = lines.iter().map(|text| {
        Creature::from_json(text)
            .map_err(|cause| Error::invalid(format!("the creature cannot be read: {cause}")))
    });
    let mut creatures = creatures.collect::<Result<Vec<_>, _>>()?.into_iter();
    let first = creatures.next();
    let first = first.ok_or_else(|| Error::invalid("the request has no creature"))?;

    let operators = request.names("mutate")?;
    let operators = operators.iter().map(|name| operator(name));
    let squashes = request.optional("squashDraws");
    let dna = request.array("dna")?.iter().map(Value::from_json);
    let setup = Setup {
        options: request.options(),
        host: Host {
            cores: request.number("cores")? as u64,
            env: request.environment()?,
            debug: request.truthy("debug"),
        },
        judge: match request.optional("data") {
            Some(_) => Judge::Data(request.path("data")?.to_path_buf()),
            None if request.truthy("episodes") => Judge::Episodes(Player::Caller),
            None => Judge::Caller,
        },
        operators: Operators {
            operators: operators.collect::<Result<_, _>>()?,
            squashes: squashes.map(|_| squash_draws(request)).transpose()?,
        },
        dna: dna.collect(),
        gpu: gpu(request)?,
        start: request.number("start")?,
        colours: Colours(request.truthy("colours")),
        // The caller has read those options, and sends what they say by itself.
        creatures: Ok(Vec::new()),
    };
    let run = Evolution::start(setup, first, creatures.collect())?;
    let number = runs(|runs| {
        runs.0 += 1;
        runs.1.insert(runs.0, Arc::new(run));
        runs.0
    });
    Ok(vec![("run", JsonValue::Number(number as f64))])
}

/// Waits as long as `waitMs` for something that the `run` has to say.
///
/// Answers with its `notes` in order: each is a line for the log, or an `event`. Once
/// it has ended there is an `outcome` too, or a `failure`, and unless no generation was
/// complete the best `creature` with its `score`. A run without data may also have a
/// `generation` of `candidates` to score, each with its `uuid` and its `creature`, and
/// the `seeds` of the episodes that each of them plays.
///
/// The caller may tell in `usage` what the process holds.
pub(super) fn next(request: &Request) -> Answer {
    let wait = request.milliseconds("waitMs")?;
    let usage = request.optional("usage").map(|_| usage(request));
    let (number, run) = run(request)?;
    let (notes, ended) = run.next(wait, usage.transpose()?);
    let mut asked = None;
    let notes = notes.into_iter().filter_map(|note| match note {
        Note::Line(said) => Some(line(said)),
        Note::Event(event) => Some(object([("event", written(&event))])),
        Note::Ask(ask) => {
            asked = Some(ask);
            None
        }
    });
    let mut answer = vec![("notes", JsonValue::Array(notes.collect()))];
    if let Some(Ask {
        generation,
        creatures,
        seeds,
    }) = asked
    {
        let creatures = creatures.iter().map(|(uuid, creature)| {
            Ok(object([
                ("uuid", JsonValue::String(uuid.to_string())),
                ("creature", text(creature)?),
            ]))
        });
        let creatures = creatures.collect::<Result<_, Error>>()?;
        answer.push(("generation", JsonValue::Number(f64::from(generation))));
        answer.push(("candidates", JsonValue::Array(creatures)));
        let seeds = seeds.into_iter().map(|seed| JsonValue::Number(seed.into()));
        answer.push(("seeds", JsonValue::Array(seeds.collect())));
    }
    if let Some(Ended { result, best }) = ended {
        runs(|runs| runs.1.remove(&number));
        answer.push(match result {
            Ok(outcome) => ("outcome", written(&outcome)),
            Err(cause) => {
                let cause = match &cause {
                    Failure::Error(error) => describe(error),
                    Failure::Panic(message) => failure("panic", message, vec![]),
                };
                ("failure", JsonValue::parse(&cause).expect("it is JSON"))
            }
        });
        if let Some((best, score)) = best {
            let best = text(&best)?;
            answer.push(("score", JsonValue::Number(score)));
            answer.push(("creature", best));
        }
    }
    Ok(answer)
}

fn text(creature: &Creature) -> Result<JsonValue, Error> {
    let text = creature.to_json().map(JsonValue::String);
    text.map_err(|cause| Error::invalid(format!("the creature is not sound: {}", cause.message)))
}

/// Takes the `trials` of the `candidates` of a `generation` of the `run`, in their order:
/// a list for each, with the `reward` and the `steps` of each episode. The reward is
/// `null` for an episode that the creature cannot play. The run may not wait for them any
/// more.
///
/// Older packages give `verdicts` in their place. Each has an `error`, or `null` for a
/// creature that is of no use, and may have `tags` for the creature.
pub(super) fn scored(request: &Request) -> Answer {
    let verdicts = if request.optional("trials").is_some() {
        let played = request.array("trials")?.iter().map(trials);
        played.collect::<Result<Vec<_>, Error>>()?
    } else {
        let verdicts = request.array("verdicts")?.iter().map(verdict);
        verdicts.collect::<Result<_, Error>>()?
    };
    let generation = request.count("generation")? as u32;
    let taken = match run(request) {
        Ok((_, run)) => run.scored(generation, verdicts)?,
        Err(_) => false,
    };
    Ok(vec![("taken", JsonValue::Bool(taken))])
}

fn trials(played: &JsonValue) -> Result<Verdict, Error> {
    let played = played.as_array();
    let played = played.ok_or_else(|| Error::invalid("the trials of a creature are no list"))?;
    let trials = played.iter().map(|trial| {
        let trial = trial.as_object().map(Request);
        let trial = trial.ok_or_else(|| Error::invalid("a trial is not an object"))?;
        let reward = trial.optional("reward").map(|reward| {
            let reward = reward.as_number();
            reward.ok_or_else(|| Error::invalid("the reward of a trial is not a number"))
        });
        Ok(Trial {
            reward: reward.transpose()?.unwrap_or(f64::NEG_INFINITY),
            steps: trial.count("steps")? as u32,
        })
    });
    Ok(Verdict::of_trials(trials.collect::<Result<_, Error>>()?))
}

fn verdict(verdict: &JsonValue) -> Result<Verdict, Error> {
    let verdict = verdict.as_object().map(Request);
    let verdict = verdict.ok_or_else(|| Error::invalid("a verdict is not an object"))?;
    let mut tags = Vec::new();
    if verdict.optional("tags").is_some() {
        for (name, value) in verdict.object("tags")?.iter() {
            let value = value.as_str();
            let value =
                value.ok_or_else(|| Error::invalid(format!("the tag '{name}' is not a text")))?;
            tags.push((name.to_string(), value.to_owned()));
        }
    }
    let error = match verdict.optional("error") {
        Some(_) => verdict.number("error")?,
        None => f64::INFINITY,
    };
    Ok(Verdict {
        error,
        tags,
        trials: Vec::new(),
    })
}

/// Ends the `run` as failed, as the caller cannot score its creatures, and `why`. There
/// may be no such run any more.
pub(super) fn fail(request: &Request) -> Answer {
    let why = request.text("why")?;
    if let Ok((_, run)) = run(request) {
        run.fail(why);
    }
    Ok(vec![])
}

/// Asks the `run` to end after this generation. There may be no such run any more.
pub(super) fn stop(request: &Request) -> Answer {
    if let Ok((_, run)) = run(request) {
        run.stop();
    }
    Ok(vec![])
}

fn written(value: &impl Serialize) -> JsonValue {
    let text = serde_json::to_string(value).expect("it has names and numbers only");
    JsonValue::parse(&text).expect("it is JSON")
}

#[cfg(test)]
mod tests;
