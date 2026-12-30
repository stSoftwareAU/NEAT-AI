//! The calls that sort creatures into species.
//!
//! The caller has the creatures, and the species of a generation are kept here
//! under the name that it gives as `genus`. How they do over the generations of a
//! run is kept under its `history`.

use neat_core::{JsonObject, JsonValue};

use super::kept::Kept;
use super::{Answer, Request, fields, object};
use crate::Error;
use crate::options::SpeciesStagnation;
use crate::species::{Build, Genus, History, Species, Statistics};

static GENERA: Kept<Genus> = Kept::new();
static HISTORIES: Kept<History> = Kept::new();

/// Answers with the `speciesKey` that a creature of the `build` has, and with what
/// that is made of.
pub(super) fn likeness(request: &Request) -> Answer {
    let likeness = build(request)?.likeness();
    Ok(vec![
        ("speciesKey", JsonValue::String(likeness.key())),
        ("neurons", JsonValue::Number(likeness.neurons as f64)),
        (
            "connectivity",
            JsonValue::Number(likeness.connectivity as f64),
        ),
        ("squashes", JsonValue::String(likeness.squashes)),
    ])
}

/// Answers with the `statistics` of a species whose members have the `scores`.
pub(super) fn statistics(request: &Request) -> Answer {
    let statistics = Statistics::of(&scores(request)?);
    Ok(vec![(
        "statistics",
        JsonValue::Object(fields(numbers(&statistics))),
    )])
}

/// Adds the creature `uuid` of the `build` to the `genus`. Answers with its
/// `speciesKey`.
pub(super) fn add(request: &Request) -> Answer {
    let (uuid, build) = (request.text("uuid")?, build(request)?);
    GENERA.with(request, "genus", |genus| {
        let key = genus.add(uuid, &build).key.clone();
        Ok(vec![("speciesKey", JsonValue::String(key))])
    })
}

/// Takes the statistics of the `genus` from the `scores` of its creatures, in the
/// order that they were added. Answers with each of its `species`.
pub(super) fn measure(request: &Request) -> Answer {
    let scores = scores(request)?;
    GENERA.with(request, "genus", |genus| {
        genus.measure(&scores)?;
        let species = genus.species().iter().map(|species| {
            let key = [("speciesKey", JsonValue::String(species.key.clone()))];
            object(key.into_iter().chain(numbers(&species.statistics)))
        });
        Ok(vec![("species", JsonValue::Array(species.collect()))])
    })
}

/// Answers with the `speciesKey` of the species that is nearest in size to the
/// creature `uuid` of so many `neurons`, but is not its own.
pub(super) fn closest(request: &Request) -> Answer {
    let (uuid, neurons) = (request.text("uuid")?, request.count("neurons")?);
    GENERA.with(request, "genus", |genus| {
        let closest = genus.closest(uuid, neurons);
        let key = closest.map(|Species { key, .. }| JsonValue::String(key.clone()));
        Ok(vec![("speciesKey", key.unwrap_or(JsonValue::Null))])
    })
}

/// Takes a `genus` that was measured into the `history`.
pub(super) fn follow(request: &Request) -> Answer {
    HISTORIES.with(request, "history", |history| {
        GENERA.with(request, "genus", |genus| {
            history.follow(genus);
            Ok(vec![])
        })
    })
}

/// Moves `places`, a number under the key of each species, from the species that
/// have stopped improving to the others. `stagnation` is that option of evolution.
pub(super) fn share(request: &Request) -> Answer {
    let stagnation = Request(request.object("stagnation")?);
    let stagnation = SpeciesStagnation {
        enabled: stagnation.flag("enabled"),
        halt_window: stagnation.count("haltWindow")? as u64,
        extinction_window: stagnation.count("extinctionWindow")? as u64,
    };
    let places = request.object("places")?;
    let places = places.iter().map(|(key, _)| {
        let count = Request(places).count(key)?;
        Ok((key.to_string(), count as u64))
    });
    let mut places = places.collect::<Result<Vec<_>, Error>>()?;
    HISTORIES.with(request, "history", |history| {
        history.share(&mut places, &stagnation);
        Ok(())
    })?;
    let places = places
        .into_iter()
        .map(|(key, places)| (key, JsonValue::Number(places as f64)));
    Ok(vec![(
        "places",
        JsonValue::Object(JsonObject::from_pairs(places)),
    )])
}

/// Drops a `genus` or a `history`.
pub(super) fn end(request: &Request) -> Answer {
    if request.optional("genus").is_some() {
        GENERA.end(request, "genus")?;
    } else {
        HISTORIES.end(request, "history")?;
    }
    Ok(vec![])
}

fn build(request: &Request) -> Result<Build, Error> {
    let build = Request(request.object("build")?);
    let squashes = build.object("squashes")?;
    let squashes = squashes.iter().map(|(squash, _)| {
        let count = Request(squashes).count(squash)?;
        Ok((squash.to_string(), count))
    });
    Ok(Build {
        neurons: build.count("neurons")?,
        outputs: build.count("outputs")?,
        synapses: build.count("synapses")?,
        squashes: squashes.collect::<Result<_, Error>>()?,
    })
}

/// The `scores`. One that is not finite may be null.
fn scores(request: &Request) -> Result<Vec<f64>, Error> {
    let scores = request.array("scores")?.iter();
    Ok(scores
        .map(|score| score.as_number().unwrap_or(f64::NAN))
        .collect())
}

/// A number that is not finite is null.
fn numbers(statistics: &Statistics) -> [(&'static str, JsonValue); 4] {
    [
        ("size", statistics.size as f64),
        ("bestRawFitness", statistics.best),
        ("meanRawFitness", statistics.mean),
        ("adjustedFitness", statistics.adjusted),
    ]
    .map(|(name, number)| (name, JsonValue::Number(number)))
}

#[cfg(test)]
mod tests;
