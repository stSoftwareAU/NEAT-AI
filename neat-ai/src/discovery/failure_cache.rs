//! The candidates that made a creature no better, one small file each.
//!
//! Later runs look here first and skip what already failed. A file is found by
//! its name (see [`super::cache_key`]). Everything inside it is for people who
//! want to know why the candidate failed.

use std::fs;
use std::io::{ErrorKind, Write as _};
use std::path::Path;

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use super::cache_key::{Candidate, WIRE_SCHEMA_VERSION, build_cache_key, cache_file_path};
use crate::Error;
use crate::js_text::pretty;

/// How the name of a file ends while it is still being written.
pub(super) const UNFINISHED: &str = ".tmp";

/// A candidate that failed, with what is worth writing down about it.
#[derive(Debug, Clone, Copy)]
pub struct Failure<'a> {
    /// The candidate.
    pub candidate: Candidate<'a>,
    /// The creature it started from, in the export format.
    pub base: Option<&'a JsonObject>,
    /// The scores and errors. Fields added here are written as they are.
    pub metadata: &'a JsonObject,
    /// The version of the NEAT-AI-Discovery library that proposed it.
    pub discovery_version: Option<&'a str>,
    /// The candidate as that library is told about it.
    pub rust_request: Option<&'a JsonValue>,
}

/// Whether `candidate` failed before.
///
/// A file that is not there is a miss. A file that is there but cannot be read,
/// or holds something else, is an error: it is neither.
pub fn is_cached(cache_dir: &Path, candidate: &Candidate) -> Result<bool, Error> {
    if !is_kept(candidate)? {
        return Ok(false);
    }
    let path = cache_file_path(cache_dir, candidate)?;
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(false),
        Err(cause) => return Err(Error::file(&path, "cannot read the cached failure", cause)),
    };
    let entry = JsonValue::parse(&text)
        .map_err(|cause| Error::file(&path, "the cached failure is not JSON", cause))?;
    let version = entry
        .as_object()
        .and_then(|fields| fields.get("wireSchemaVersion"));
    if version.and_then(JsonValue::as_number) != Some(f64::from(WIRE_SCHEMA_VERSION)) {
        let found = version.map_or_else(|| "none".into(), crate::js_text::compact);
        return Err(Error::file(
            &path,
            "the cached failure has the wrong wireSchemaVersion",
            format!("expected {WIRE_SCHEMA_VERSION}, found {found}"),
        ));
    }
    Ok(true)
}

/// Writes `failure` to the cache and returns what the file holds, or nothing
/// when its kind of change is not kept.
///
/// The file appears whole or not at all, also when two processes write it at
/// once.
pub fn record(
    cache_dir: &Path,
    failure: &Failure,
    now: Timestamp,
) -> Result<Option<JsonObject>, Error> {
    if !is_kept(&failure.candidate)? {
        return Ok(None);
    }
    let path = cache_file_path(cache_dir, &failure.candidate)?;
    let entry = entry(failure, now)?;
    write_whole(&path, &pretty(&JsonValue::Object(entry.clone())))?;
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

fn entry(failure: &Failure, now: Timestamp) -> Result<JsonObject, Error> {
    let change = failure.candidate.change;
    let mut entry = JsonObject::default();
    entry.insert("wireSchemaVersion", number(f64::from(WIRE_SCHEMA_VERSION)));
    entry.insert("key", string(&build_cache_key(&failure.candidate)?));
    copy(change, "type", &mut entry, "changeType");
    copy(change, "description", &mut entry, "description");
    for (name, value) in failure.metadata.iter() {
        entry.insert(name, value.clone());
    }
    entry.insert("timestamp", string(&now.to_string()));
    if let Some(version) = failure.discovery_version.filter(|text| !text.is_empty()) {
        entry.insert("discoveryVersion", string(version));
    }
    if let Some(request) = failure.rust_request {
        entry.insert("rustRequest", request.clone());
        if let Some(fields) = request.as_object() {
            copy(fields, "synapseDetails", &mut entry, "synapseDetails");
        }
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

/// Writes `text` beside `path` under another name, then gives it its own.
fn write_whole(path: &Path, text: &str) -> Result<(), Error> {
    let fail = |cause| Error::file(path, "cannot write the cached failure", cause);
    let folder = path.parent().expect("a cache file is in a folder");
    fs::create_dir_all(folder).map_err(fail)?;

    let mut builder = tempfile::Builder::new();
    builder.prefix(".").suffix(UNFINISHED);
    // The other processes that share the cache have to be able to read it. The
    // umask still applies.
    #[cfg(unix)]
    builder.permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666));
    let mut file = builder.tempfile_in(folder).map_err(fail)?;
    file.write_all(text.as_bytes()).map_err(fail)?;
    file.persist(path)
        .map_err(|unfinished| fail(unfinished.error))?;
    Ok(())
}

fn copy(from: &JsonObject, name: &str, to: &mut JsonObject, new_name: &str) {
    if let Some(value) = from.get(name) {
        to.insert(new_name, value.clone());
    }
}

fn number(value: f64) -> JsonValue {
    JsonValue::Number(value)
}

fn string(value: &str) -> JsonValue {
    JsonValue::String(value.to_string())
}
