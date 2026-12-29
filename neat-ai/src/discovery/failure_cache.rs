//! The candidates that made a creature no better, one small file each.
//!
//! Later runs look here first and skip what already failed. A file is found by
//! its name (see [`super::cache_key`]). Everything inside it is for people who
//! want to know why the candidate failed.

use std::path::Path;

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use super::cache_entry::{Attempt, copy, number, read_current, string, write};
use super::cache_key::{Candidate, cache_file_path};
use crate::Error;

/// Whether `candidate` failed before.
///
/// A file that is not there is a miss. A file that is there but cannot be read,
/// or holds something else, is an error: it is neither.
pub fn is_cached(cache_dir: &Path, candidate: &Candidate) -> Result<bool, Error> {
    if !is_kept(candidate)? {
        return Ok(false);
    }
    Ok(read_current(&cache_file_path(cache_dir, candidate)?)?.is_some())
}

/// Writes `failure` to the cache and returns what the file holds, or nothing
/// when its kind of change is not kept.
///
/// The file appears whole or not at all, also when two processes write it at
/// once.
pub fn record(
    cache_dir: &Path,
    failure: &Attempt,
    now: Timestamp,
) -> Result<Option<JsonObject>, Error> {
    if !is_kept(&failure.candidate)? {
        return Ok(None);
    }
    let path = cache_file_path(cache_dir, &failure.candidate)?;
    let entry = entry(failure, now)?;
    write(&path, &entry)?;
    Ok(Some(entry))
}

/// Whether failures of this kind of change are remembered.
///
/// A combination of changes that each worked depends on the creature of the
/// day, so remembering its failure could rule out a sensible retry for good.
/// `combo-successful` is the exception: its name holds the whole structure it
/// leads to, so only the very same result is skipped.
fn is_kept(candidate: &Candidate) -> Result<bool, Error> {
    let change_type = candidate.change_type()?;
    Ok(!change_type.starts_with("combo-") || change_type == "combo-successful")
}

fn entry(failure: &Attempt, now: Timestamp) -> Result<JsonObject, Error> {
    let change = failure.candidate.change;
    let mut entry = failure.entry(&now.to_string())?;
    if let Some(fields) = failure.rust_request.and_then(JsonValue::as_object) {
        copy(fields, "synapseDetails", &mut entry, "synapseDetails");
    }
    copy(
        change,
        "expectedErrorReduction",
        &mut entry,
        "expectedErrorReduction",
    );
    copy(change, "sampleSize", &mut entry, "sampleSize");

    let metadata = |name: &str| failure.metadata.get(name).and_then(JsonValue::as_number);
    if let (Some(before), Some(after)) = (metadata("originalError"), metadata("error")) {
        entry.insert("actualErrorReduction", number(before - after));
    }
    if let Some(base) = failure.base {
        if let Some(details) = prediction_details(change) {
            entry.insert("predictionDetails", JsonValue::Object(details));
        }
        if let Some(target) = target_neuron(change, base) {
            entry.insert("targetNeuronInfo", JsonValue::Object(target));
        }
    }
    Ok(entry)
}

/// What discovery expected of the change, for the kinds that say so.
fn prediction_details(change: &JsonObject) -> Option<JsonObject> {
    let mut details = JsonObject::default();
    match change.get("type")?.as_str()? {
        "add-neurons" => {
            let neuron = change.get("neuronDetails")?.as_object()?;
            for name in ["incomingWeight", "outgoingWeight", "bias", "squash"] {
                copy(neuron, name, &mut details, name);
            }
        }
        "add-synapses" => copy(change, "sampleSize", &mut details, "totalCount"),
        _ => return None,
    }
    Some(details)
}

/// The neuron that the change feeds into, as it is in `base`.
fn target_neuron(change: &JsonObject, base: &JsonObject) -> Option<JsonObject> {
    let details = match change.get("type")?.as_str()? {
        "add-neurons" => change.get("neuronDetails"),
        "add-synapses" => change.get("synapseCandidate"),
        _ => None,
    };
    let uuid = details?.as_object()?.get("toNeuronUuid")?.as_str()?;
    let squash = neuron_squash(base, uuid)?;
    Some(JsonObject::from_pairs([
        ("uuid".to_string(), string(uuid)),
        ("squash".to_string(), string(squash)),
    ]))
}

/// The squash of the neuron named `uuid`. Constants and inputs have none and
/// pass their value on. Inputs are not listed in an exported creature: they are
/// `input-0` up to its `input` count.
fn neuron_squash<'a>(creature: &'a JsonObject, uuid: &str) -> Option<&'a str> {
    const UNCHANGED: &str = "IDENTITY";
    let neurons = creature.get("neurons").and_then(JsonValue::as_array)?;
    let listed = neurons
        .iter()
        .filter_map(JsonValue::as_object)
        .find(|neuron| neuron.get("uuid").and_then(JsonValue::as_str) == Some(uuid));
    if let Some(neuron) = listed {
        let squash = neuron.get("squash").and_then(JsonValue::as_str);
        return Some(squash.unwrap_or(UNCHANGED));
    }
    let inputs = creature.get("input").and_then(JsonValue::as_number)?;
    let index: u32 = uuid.strip_prefix("input-")?.parse().ok()?;
    (f64::from(index) < inputs && uuid == format!("input-{index}")).then_some(UNCHANGED)
}
