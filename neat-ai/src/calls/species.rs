//! The calls that sort creatures into species.
//!
//! The caller has the creatures, and the species of a generation are kept here
//! under the name that it gives as `genus`. How they do over the generations of a
//! run is kept under its `history`.

use neat_core::{JsonObject, JsonValue};

use super::kept::Kept;
use super::{Answer, Request, object};
use crate::Error;
use crate::options::SpeciesStagnation;
use crate::species::{Build, Genus, History, Species, Statistics};

static GENERA: Kept<Genus> = Kept::new();
static HISTORIES: Kept<History> = Kept::new();

/// Answers with the `speciesKey` that a creature of the `build` has.
pub(super) fn likeness(request: &Request) -> Answer {
    let key = build(request)?.likeness().key();
    Ok(vec![("speciesKey", JsonValue::String(key))])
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

/// Shares so many `places` among the species of a `genus` that was measured, with the
/// `least` for each. Answers with the `places` under the key of each species.
pub(super) fn places(request: &Request) -> Answer {
    let [places, least] = ["places", "least"].map(|name| request.count(name));
    let (places, least) = (places? as u64, least? as u64);
    GENERA.with(request, "genus", |genus| {
        let places = genus.places(places, least).into_iter();
        Ok(shared(places.map(|(key, count)| (key.to_string(), count))))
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
        enabled: stagnation.truthy("enabled"),
        halt_window: stagnation.count("haltWindow")? as u64,
        extinction_window: stagnation.count("extinctionWindow")? as u64,
    };
    let mut places = shares(request)?;
    HISTORIES.with(request, "history", |history| {
        history.share(&mut places, &stagnation);
        Ok(())
    })?;
    Ok(shared(places))
}

/// The `genus` as it is now.
pub(super) fn genus(request: &Request) -> Result<Genus, Error> {
    GENERA.with(request, "genus", |genus| Ok(genus.clone()))
}

/// The `places` that each species has, by its key.
pub(super) fn shares(request: &Request) -> Result<Vec<(String, u64)>, Error> {
    let places = request.object("places")?;
    let places = places.iter().map(|(key, _)| {
        let count = Request(places).count(key)?;
        Ok((key.to_string(), count as u64))
    });
    places.collect()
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

fn shared(places: impl IntoIterator<Item = (String, u64)>) -> Vec<(&'static str, JsonValue)> {
    let places = places.into_iter();
    let places = places.map(|(key, places)| (key, JsonValue::Number(places as f64)));
    let places = JsonObject::from_pairs(places);
    vec![("places", JsonValue::Object(places))]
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
pub(super) fn scores(request: &Request) -> Result<Vec<f64>, Error> {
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
