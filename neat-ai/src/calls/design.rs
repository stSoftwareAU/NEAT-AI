//! The calls that give neurons another squash.

use neat_core::{JsonObject, JsonValue};

use super::construction::file;
use super::cycle::scorer;
use super::search::control;
use super::{Answer, Request, lines, object};
use crate::Error;
use crate::design::knowledge::{self, Knowledge};
use crate::design::{Design, Failure, Improvement, Scan, substitute};
use crate::js_text::number;

/// Tries the squash `target` on the hidden neurons of `creature`, and writes those
/// creatures to `folder` that score better than `bestScore`.
///
/// `run` is the caller's name for it, and `discovery.look` has what it logs and how
/// far it is. In all of these answers a score is text, for JSON has no word for one
/// that is not finite.
pub(super) fn scan(request: &Request) -> Answer {
    let scan = Scan {
        creature: request.creature()?,
        target: request.text("target")?.to_string(),
        alternatives: request.names("alternatives")?,
        folder: request.path("folder")?.to_path_buf(),
        epsilon: request.number("epsilon")?,
        most: request.count("most")?,
        threads: request.count("threads")?,
        time: request.milliseconds("time")?,
        seed: request.seed(),
    };
    let found = with(request, |design| scan.run(design))?;
    let improvements = found.improvements.iter().map(improvement);
    let failures = found.failures.iter().map(failure);
    Ok(vec![
        ("improvements", JsonValue::Array(improvements.collect())),
        ("tested", JsonValue::Number(found.tested as f64)),
        ("failed", JsonValue::Number(found.failed as f64)),
        ("errors", JsonValue::Array(failures.collect())),
        ("timedOut", JsonValue::Bool(found.timed_out)),
    ])
}

/// Puts the `improvements` of a scan into one creature. Without any, the answer has
/// only a `message`.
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
    let (combined, message) = with(request, |design| design.combine(&creature, &improvements))?;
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
    work(&Design {
        evaluator: &scorer,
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
