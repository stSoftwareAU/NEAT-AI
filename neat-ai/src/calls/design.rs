//! The calls that give neurons another squash.

use neat_core::{JsonObject, JsonValue};

use super::construction::file;
use super::cycle::scorer;
use super::scoring::{Rules, count};
use super::search::control;
use super::{Answer, Request, lines, object};
use crate::Error;
use crate::design::knowledge::{self, Knowledge};
use crate::design::{Calls, Design, Failure, Improvement, Scan, substitute};
use crate::discovery::scoring::Evaluate;
use crate::js_text::number;

/// Tries the squash `target` on the hidden neurons of `creature`, and writes those
/// creatures to `folder` that score better than `bestScore`.
///
/// `run` is the caller's name for it, and `discovery.look` has what it logs and how
/// far it is. In all of these answers a score is text, for JSON has no word for one
/// that is not finite.
///
/// With `outputs` the output neurons get their turn too, and after `enoughAfter` it
/// ends once it has an improvement. With `rustScorer`, which has the settings of the
/// scorer that is a program of its own as in the calls that score, that scores the
/// creatures, `batch` of them in each call.
pub(super) fn scan(request: &Request) -> Answer {
    let scan = Scan {
        creature: request.creature()?,
        target: request.text("target")?.to_string(),
        outputs: request.truthy("outputs"),
        alternatives: request.names("alternatives")?,
        folder: request.path("folder")?.to_path_buf(),
        epsilon: request.number("epsilon")?,
        most: request.count("most")?,
        threads: request.count("threads")?,
        time: request.milliseconds("time")?,
        enough_after: match request.optional("enoughAfter") {
            Some(_) => Some(request.milliseconds("enoughAfter")?),
            None => None,
        },
        seed: request.seed(),
    };
    let found = if request.optional("rustScorer").is_some() {
        let rules = Rules::read(request)?;
        let program = rules.program(&scan.creature)?;
        let size = request.count("batch")?;
        by(request, &program, |design| {
            scan.run_together(design, &program, size)
        })?
    } else {
        with(request, |design| scan.run(design))?
    };
    let improvements = found.improvements.iter().map(improvement);
    let failures = found.failures.iter().map(failure);
    Ok(vec![
        ("improvements", JsonValue::Array(improvements.collect())),
        ("tested", JsonValue::Number(found.tested as f64)),
        ("failed", JsonValue::Number(found.failed as f64)),
        ("errors", JsonValue::Array(failures.collect())),
        ("timedOut", JsonValue::Bool(found.timed_out)),
        ("hadEnough", JsonValue::Bool(found.had_enough)),
        ("unscored", count(found.unscored)),
        ("scorerCalls", calls(&found.calls)),
    ])
}

/// Puts the `improvements` of a scan into one creature. Without any, the answer has
/// only a `message`. `rustScorer` is as for [`scan`].
pub(super) fn combine(request: &Request) -> Answer {
    let creature = request.creature()?;
    let improvements = request.list("improvements", |improvement| {
        Ok(Improvement {
            uuid: improvement.text("uuid")?.to_string(),
            squash: improvement.text("squash")?.to_string(),
            score: improvement.score("score")?,
            path: improvement.path("path")?.to_path_buf(),
            message: improvement.text("message")?.to_string(),
        })
    })?;
    let combine = |design: &Design| design.combine(&creature, &improvements);
    let (combined, message) = if request.optional("rustScorer").is_some() {
        let rules = Rules::read(request)?;
        by(request, &rules.program(&creature)?, combine)?
    } else {
        with(request, combine)?
    };
    let mut answer = vec![("message", JsonValue::String(message))];
    if let Some(combined) = combined {
        answer.push(("creature", file(&combined)?));
    }
    Ok(answer)
}

/// Gives each neuron in `squashes` the squash that is there under its UUID, and
/// scores the outcome.
pub(super) fn change(request: &Request) -> Answer {
    let creature = request.creature()?;
    let squashes = known(request, "squashes")?;
    let changes = squashes.iter().map(|(uuid, squash)| (&**uuid, &**squash));
    let (changed, found) = with(request, |design| design.change(&creature, changes))?;
    Ok(vec![
        ("creature", file(&changed)?),
        ("score", score(found.score)),
        ("error", score(found.error)),
    ])
}

/// Gives the neuron `uuid` another `squash`.
pub(super) fn give_squash(request: &Request) -> Answer {
    let mut creature = request.creature()?;
    let (uuid, squash) = (request.text("uuid")?, request.text("squash")?);
    substitute(&mut creature, uuid, squash).map_err(|cause| {
        Error::invalid(format!(
            "Cannot substitute squash on neuron {uuid}: {cause}"
        ))
    })?;
    Ok(vec![("creature", file(&creature)?)])
}

/// Drops what the `local` and `hive` knowledge say of other neurons than `neurons`,
/// and adds what the hive does not have. Each has squashes by UUID.
pub(super) fn clean_knowledge(request: &Request) -> Answer {
    let neurons = known(request, "neurons")?;
    let (mut local, mut hive) = (known(request, "local")?, known(request, "hive")?);
    let log = knowledge::clean(&neurons, &mut local, &mut hive);
    Ok(vec![
        ("local", squashes(local)),
        ("hive", squashes(hive)),
        ("lines", lines(log)),
    ])
}

/// Which hidden neurons may take the squash that is `known` to suit them and have
/// another, with the one that does.
pub(super) fn neurons_to_test(request: &Request) -> Answer {
    let found = knowledge::to_test(&request.creature()?, &known(request, "known")?);
    Ok(vec![("squashes", squashes(found))])
}

fn with<T>(request: &Request, work: impl FnOnce(&Design) -> Result<T, Error>) -> Result<T, Error> {
    let scorer = scorer(request.text("costName")?, request.path("data")?, request)?;
    by(request, &scorer, work)
}

/// Does `work` with what `evaluator` says of the creatures.
fn by<T>(
    request: &Request,
    evaluator: &dyn Evaluate,
    work: impl FnOnce(&Design) -> Result<T, Error>,
) -> Result<T, Error> {
    work(&Design {
        evaluator,
        control: &control(request.text("run")?),
        cost_of_growth: request.number("costOfGrowth")?,
        best_score: request.score("bestScore")?,
    })
}

/// Squashes by UUID. One that is `null` is not known, which is an empty name here.
fn known(request: &Request, name: &str) -> Result<Knowledge, Error> {
    let squashes = request.object(name)?.iter().map(|(uuid, squash)| {
        let squash = match squash {
            JsonValue::Null => "",
            squash => squash.as_str()?,
        };
        Some((uuid.to_string(), squash.to_string()))
    });
    let squashes: Option<_> = squashes.collect();
    squashes.ok_or_else(|| Error::invalid(format!("a squash in '{name}' is not text")))
}

fn squashes(known: Knowledge) -> JsonValue {
    let known = known.into_iter();
    let known = known.map(|(uuid, squash)| (uuid, JsonValue::String(squash)));
    JsonValue::Object(JsonObject::from_pairs(known))
}

fn improvement(found: &Improvement) -> JsonValue {
    let path = found.path.to_string_lossy();
    object([
        ("uuid", JsonValue::String(found.uuid.clone())),
        ("squash", JsonValue::String(found.squash.clone())),
        ("score", score(found.score)),
        ("path", JsonValue::String(path.into_owned())),
        ("message", JsonValue::String(found.message.clone())),
    ])
}

fn calls(calls: &Calls) -> JsonValue {
    let fell_back = calls.fell_back.iter().map(|(why, times)| {
        object([
            ("reason", JsonValue::String(why.clone())),
            ("calls", count(*times)),
        ])
    });
    object([
        ("made", count(calls.made)),
        ("ms", JsonValue::Number(calls.time.as_secs_f64() * 1000.0)),
        ("hosted", count(calls.hosted)),
        ("fallbacks", JsonValue::Array(fell_back.collect())),
    ])
}

fn failure(failure: &Failure) -> JsonValue {
    let stage = if failure.is_alternative {
        "alternative"
    } else {
        "target"
    };
    object([
        ("uuid", JsonValue::String(failure.uuid.clone())),
        ("squash", JsonValue::String(failure.squash.clone())),
        ("stage", JsonValue::String(stage.to_string())),
        ("message", JsonValue::String(failure.cause.to_string())),
    ])
}

pub(super) fn score(score: f64) -> JsonValue {
    JsonValue::String(number(score))
}
