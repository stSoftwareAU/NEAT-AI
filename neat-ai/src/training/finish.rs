//! Finishing a training: what is done to the trained creature before it goes back.
//!
//! Each step can take long on a large creature and can't be cut short, so none is
//! begun once the training is out of time. What it learnt goes back as it is then.

use std::collections::{HashMap, HashSet};
use std::fmt::Display;

use neat_core::compact_unused_tags::NewbornGraceAgeing;
use neat_core::creature::{SynapseExport, parse_synapse_type};
use neat_core::synapse_type::SynapseType;
use neat_core::{
    Creature, JsonObject, JsonValue, age_newborn_grace, synthetic_connections,
    untrained_connections,
};

use super::smaller::{Smaller, smaller};
use crate::Error;
use crate::js_text::compact;

#[cfg(test)]
mod tests;

/// The tag that says how many more trainings a new neuron is safe for.
pub(super) const GRACE: &str = "newborn-grace";

/// How many connections to try into each neuron, at most.
const MOST_TRIED: usize = 50;

/// How to finish.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Finish {
    /// Whether to try connections that the creature lacks (Issue #1923).
    pub try_connections: bool,
    /// How far from 0 a weight has to be to count as trained.
    pub plank_constant: f64,
    /// Whether what the creature gives is given back to it.
    pub feedback_loop: bool,
}

/// What a finished training gives back.
#[derive(Debug, Clone)]
pub struct Finished {
    /// The trained creature.
    pub creature: Creature,
    /// The same creature with what the best round of the training saw.
    pub trace: Creature,
    /// The smaller copy of it.
    pub smaller: Smaller,
}

/// The two ends of a connection.
type Ends = (String, String);

/// `creature` with connections that it lacks from one layer to the next, all of
/// weight 0, for a training to try. Answers which they are too.
pub(super) fn with_connections(
    creature: &JsonObject,
) -> Result<(JsonObject, HashSet<Ends>), Error> {
    let mut creature = read(&JsonValue::Object(creature.clone()))?;
    let edges = synthetic_connections(&creature, MOST_TRIED).edges;
    let mut structure = creature.structure().clone();
    let neurons = structure.neurons.iter().map(|neuron| neuron.uuid.clone());
    let inputs = (0..structure.input).map(|input| format!("input-{input}"));
    let uuids: Vec<String> = inputs.chain(neurons).collect();
    let tried = edges.into_iter();
    let tried = tried.map(|(from, to)| (uuids[from].clone(), uuids[to].clone()));
    let tried: HashSet<Ends> = tried.collect();
    let added = tried.iter().map(|(from, to)| SynapseExport {
        from_uuid: from.clone(),
        to_uuid: to.clone(),
        ..SynapseExport::default()
    });
    structure.synapses.extend(added);
    let places = uuids.iter().enumerate();
    let places: HashMap<&str, usize> = places.map(|(at, uuid)| (uuid.as_str(), at)).collect();
    structure.synapses.sort_by_key(|synapse| {
        let place = |uuid: &str| places.get(uuid).copied();
        (place(&synapse.from_uuid), place(&synapse.to_uuid))
    });
    creature.replace_structure(structure);
    let text = creature.to_json().map_err(unfit)?;
    match JsonValue::parse(&text) {
        Ok(JsonValue::Object(creature)) => Ok((creature, tried)),
        _ => Err(unfit("it is no JSON object")),
    }
}

/// Finishes a training that gave `trained` after it `tried` some connections, and
/// whose best round left `trace` if it kept one.
///
/// `draw` gives numbers from 0 up to 1. `expired` says whether time is up.
pub(super) fn finish(
    trained: &JsonValue,
    trace: Option<&JsonValue>,
    tried: &HashSet<Ends>,
    how: &Finish,
    draw: &mut dyn FnMut() -> f64,
    expired: &dyn Fn() -> bool,
) -> Result<Finished, Error> {
    let mut creature = read(trained)?;
    drop_untrained(&mut creature, tried, how.plank_constant);
    let mut trace = match trace {
        Some(trace) => {
            // What it says of a connection that has just gone, goes too.
            let mut trace = read(trace)?;
            trace.replace_structure(creature.structure().clone());
            trace
        }
        None => creature.clone(),
    };
    let mut smaller = if expired() {
        Smaller::Late
    } else {
        creature.drop_zero_weights(&[]).map_err(|cause| {
            Error::Training(format!("the connections of weight 0 can't go: {cause}"))
        })?;
        smaller(&trace, how, draw, expired)
    };
    age(&mut creature);
    age(&mut trace);
    if let Smaller::Made(smaller) = &mut smaller {
        age(smaller);
    }
    Ok(Finished {
        creature,
        trace,
        smaller,
    })
}

fn read(creature: &JsonValue) -> Result<Creature, Error> {
    Creature::from_json(&compact(creature)).map_err(unfit)
}

fn unfit(cause: impl Display) -> Error {
    Error::Training(format!("the creature in training: {cause}"))
}

/// Takes out the connections that were only `tried` and that the training left at 0.
fn drop_untrained(creature: &mut Creature, tried: &HashSet<Ends>, plank_constant: f64) {
    if tried.is_empty() {
        return;
    }
    let mut structure = creature.structure().clone();
    structure.synapses.retain(|synapse| {
        let role = parse_synapse_type(synapse.synapse_type.as_deref());
        let ends = (synapse.from_uuid.clone(), synapse.to_uuid.clone());
        let was_tried = role == SynapseType::Standard && tried.contains(&ends);
        !was_tried || untrained_connections(&[synapse.weight], plank_constant).is_empty()
    });
    creature.replace_structure(structure);
}

/// Uses up one training of the time that each new neuron is safe for (Issue #3970).
fn age(creature: &mut Creature) {
    let neurons = creature.structure().neurons.iter();
    let new = neurons.filter_map(|neuron| {
        let grace = creature.neuron_tags(&neuron.uuid)?.get(GRACE);
        match age_newborn_grace(grace) {
            NewbornGraceAgeing::Keep => None,
            NewbornGraceAgeing::Remove => Some((neuron.uuid.clone(), None)),
            NewbornGraceAgeing::Set(left) => Some((neuron.uuid.clone(), Some(left))),
        }
    });
    let new: Vec<_> = new.collect();
    for (uuid, left) in new {
        let Some(tags) = creature.neuron_tags_mut(&uuid) else {
            continue;
        };
        match left {
            Some(left) => tags.set(GRACE, &left),
            None => _ = tags.remove(GRACE),
        }
    }
}
