//! The calls that choose who lives on and who breeds.
//!
//! A creature is named by its place among those that the caller gave, or in the genus
//! by how many joined it before. The pairs of a generation are kept here under the
//! name that the caller gives as `breeding`.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use neat_core::JsonValue;
use neat_core::crossover::BreedOptions;

use super::kept::Kept;
use super::species::{genus, scores, shares};
use super::{Answer, Request};
use crate::Error;
use crate::breeding::{self, Breeding, Candidates, Fitness, Hidden, Pair, Rules, Survivors};
use crate::options::{CompatibilityGating, FitnessSharing, Mcmc, SelectionPressure};
use crate::random::Numbers;

static BREEDINGS: Kept<Option<(Breeding, Numbers)>> = Kept::new();

/// Ranks a generation by its `scores`. Answers with the `order`, best first, the
/// `average` and how many of the best are `elitists` and are `toTrain`. `elitism` and
/// `trainPerGen` are those options of evolution, and `first` is for a run's first
/// generation.
pub(super) fn survivors(request: &Request) -> Answer {
    let survivors = Survivors::of(&scores(request)?)?;
    let elitists = survivors.elitists(request.count("elitism")?, request.truthy("first"));
    let to_train = survivors.to_train(request.count("trainPerGen")?);
    let order = survivors.order().iter().map(|&place| number(place));
    Ok(vec![
        ("order", JsonValue::Array(order.collect())),
        ("average", JsonValue::Number(survivors.average())),
        ("elitists", number(elitists.len())),
        ("toTrain", number(to_train.len())),
    ])
}

/// Makes the `creature` that is a child of the two `parents`, the mother first. The
/// answer has none when they have none this time. `options` say how they are crossed,
/// and `motherScore` is for what a child remembers.
///
/// `crossMs` is how long that took, and `readMs` how long it took to read the parents.
pub(super) fn child(request: &Request) -> Answer {
    let start = Instant::now();
    let parents = request.list("parents", |parent| parent.creature())?;
    let [mother, father] = parents.as_slice() else {
        return Err(Error::invalid("a child has two parents"));
    };
    let options = Request(request.object("options")?);
    let options = BreedOptions {
        genetic_compatibility_threshold: options.number("geneticCompatibilityThreshold")?,
        inter_species_crossover_threshold: options.number("interSpeciesCrossoverThreshold")?,
        forward_only: Some(options.truthy("forwardOnly")),
    };
    let score = request.optional("motherScore");
    let score = score.map(|_| request.score("motherScore")).transpose()?;
    let random = Numbers::new(request.seed());
    let mut uuids = Numbers::uuids(request.seed());

    let read = Instant::now();
    let child = breeding::child(
        mother,
        father,
        score,
        &options,
        &mut || random.next(),
        &mut uuids,
    )?;
    let milliseconds = |span: Duration| JsonValue::Number(span.as_secs_f64() * 1000.0);
    let mut answer = vec![
        ("readMs", milliseconds(read - start)),
        ("crossMs", milliseconds(read.elapsed())),
    ];
    if let Some(child) = child {
        let child = child.to_json();
        let child = child.map_err(|cause| Error::invalid(format!("a child is broken: {cause}")))?;
        answer.push(("creature", JsonValue::String(child)));
    }
    Ok(answer)
}

/// Starts on the pairs for `count` children of a `genus`, as it is now. `places` has
/// how many go to each species, by its key. `scores` are those of the creatures.
/// `earlier` has the `place` and the `score` of each that has none now but had one
/// before. `options` are those of evolution, and `hidden` is for a
/// `diversityBreedingRate` above 0: the `uuids` of all hidden neurons, and under
/// `neurons` a list for each creature of which of them it has.
pub(super) fn start(request: &Request) -> Answer {
    let earlier = request.list("earlier", |creature| {
        Ok((creature.count("place")?, creature.score("score")?))
    })?;
    let candidates = Candidates {
        scores: scores(request)?,
        earlier: earlier.into_iter().collect::<HashMap<_, _>>(),
        hidden: match request.optional("hidden") {
            Some(_) => hidden(&Request(request.object("hidden")?))?,
            None => Hidden::default(),
        },
    };
    let places = match request.optional("places") {
        Some(_) => shares(request)?,
        None => vec![],
    };
    let count = request.count("count")? as u64;
    let breeding = Breeding::new(genus(request)?, candidates, rules(request)?, count, &places)?;
    BREEDINGS.with(request, "breeding", |kept| {
        *kept = Some((breeding, Numbers::new(request.seed())));
        Ok(vec![])
    })
}

/// Answers with the `mother` and the `father` of the next child, or with nothing when
/// that was the last one. With `corrupt`, the father of the last answer could not be
/// used, and this is in place of him.
pub(super) fn next(request: &Request) -> Answer {
    let corrupt = request.truthy("corrupt");
    BREEDINGS.with(request, "breeding", |kept| {
        let Some((breeding, numbers)) = kept else {
            return Err(Error::invalid("this breeding has not started"));
        };
        let random = &mut || numbers.next();
        let pair = if corrupt {
            breeding.another(random)?
        } else {
            breeding.next(random)?
        };
        let answer = pair.map(|Pair { mother, father }| {
            vec![("mother", number(mother)), ("father", number(father))]
        });
        Ok(answer.unwrap_or_default())
    })
}

fn rules(request: &Request) -> Result<Rules, Error> {
    let given = request.options();
    let options = Request(request.object("options")?);
    let mcmc = Mcmc::read(given.get("mcmc"))?;
    let sharing = FitnessSharing::read(given.get("fitnessSharing"))?;
    Ok(Rules {
        selection: options.text("selection")?.parse()?,
        pressure: SelectionPressure::read(given.get("selectionPressure"))?,
        fitness: Fitness::of(&mcmc, &sharing),
        global_rate: options.number("globalBreedingRate")?,
        diversity_rate: options.number("diversityBreedingRate")?,
        gating: CompatibilityGating::read(given.get("compatibilityGating"))?,
    })
}

fn hidden(request: &Request) -> Result<Hidden, Error> {
    let neurons = request.array("neurons")?.iter().map(|creature| {
        let neurons = creature.as_array()?.iter();
        neurons.map(|at| Some(at.as_number()? as usize)).collect()
    });
    let neurons = neurons.collect::<Option<_>>();
    Ok(Hidden {
        uuids: request.names("uuids")?,
        neurons: neurons
            .ok_or_else(|| Error::invalid("a creature's hidden neurons are not numbers"))?,
    })
}

fn number(number: usize) -> JsonValue {
    JsonValue::Number(number as f64)
}

/// Drops a `breeding`.
pub(super) fn end(request: &Request) -> Answer {
    BREEDINGS.end(request, "breeding")?;
    Ok(vec![])
}

#[cfg(test)]
mod tests;
