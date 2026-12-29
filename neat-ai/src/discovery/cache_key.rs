//! The name a candidate change is filed under.
//!
//! Two candidates that would do much the same to a creature get the same name,
//! so that one which failed is not tried again. Files with these names are
//! already on disk, so every character of a name matters.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use icu_collator::Collator;
use neat_core::{JsonObject, JsonValue};
use sha1::{Digest, Sha1};

use super::weight_exponent::weight_exponent;
use crate::Error;
use crate::js_text::compact;

/// The version of the format that candidates and cache files share. It starts
/// every name, so a file of another version is never found.
///
/// Must equal `DISCOVERY_WIRE_SCHEMA_VERSION` in
/// `src/discovery/DiscoveryWireFormat.ts`.
pub const WIRE_SCHEMA_VERSION: u32 = 2;

/// The longest name, without `.json`. File systems stop at 255 bytes.
const MAX_KEY_LENGTH: usize = 200;

/// The characters of a [`hash`].
const HASH_LENGTH: usize = 40;

/// A change that discovery proposed, and the creature it leads to.
#[derive(Debug, Clone, Copy)]
pub struct Candidate<'a> {
    /// What was changed: `type`, `description` and the details of that type.
    pub change: &'a JsonObject,
    /// The creature with the change made, in the export format.
    pub creature: &'a JsonObject,
}

impl<'a> Candidate<'a> {
    /// The kind of change, such as `add-neurons`.
    pub fn change_type(&self) -> Result<&'a str, Error> {
        change_type(self.change)
    }
}

/// The kind of `change`, such as `add-neurons`.
pub(super) fn change_type(change: &JsonObject) -> Result<&str, Error> {
    let change_type = change.get("type").and_then(JsonValue::as_str);
    change_type.ok_or_else(|| Error::invalid("a discovery candidate needs a change type"))
}

/// The neuron that `change` removes, if it removes one.
pub(super) fn removed_neuron(change: &JsonObject) -> Option<&JsonValue> {
    ["removalCandidate", "harmfulNeuronCandidate"]
        .iter()
        .find_map(|name| present(object(change, name)?, "neuronUuid"))
}

/// The name of the cache file for `candidate`, without `.json`.
pub fn build_cache_key(candidate: &Candidate) -> Result<String, Error> {
    let change = candidate.change;
    let change_type = candidate.change_type()?;
    let detail = match change_type {
        "coordinated-structural" => match operations(change) {
            Some(operations) => coordinated_hash(operations)?,
            None => structure(candidate)?,
        },
        "add-neurons" => match object(change, "neuronDetails") {
            Some(details) => added_neuron(details)?,
            None => structure(candidate)?,
        },
        "remove-low-impact" | "remove-neuron" => match removed_neuron(change) {
            Some(uuid) => text(uuid),
            None => structure(candidate)?,
        },
        "remove-synapse" => {
            let details = object(change, "synapseDetails").ok_or_else(|| {
                Error::invalid(
                    "remove-synapse candidate missing synapseDetails - this indicates a bug",
                )
            })?;
            let from = text_or(details, "fromNeuronUuid", "?");
            format!("{from}_{}", text_or(details, "toNeuronUuid", "?"))
        }
        _ => structure(candidate)?,
    };
    Ok(file_name(&format!(
        "v{WIRE_SCHEMA_VERSION}_{change_type}_{detail}"
    )))
}

/// Where the cache file for `candidate` lives under `cache_dir`.
pub fn cache_file_path(cache_dir: &Path, candidate: &Candidate) -> Result<PathBuf, Error> {
    let key = build_cache_key(candidate)?;
    let folder = cache_dir.join(candidate.change_type()?);
    Ok(folder.join(format!("{key}.json")))
}

fn operations(change: &JsonObject) -> Option<&[JsonValue]> {
    object(change, "coordinatedStructuralCandidate")?
        .get("operations")?
        .as_array()
}

/// A hash of the list of operations. A weight or bias counts by its power of
/// ten only, so the small drift between generations keeps the same name.
fn coordinated_hash(operations: &[JsonValue]) -> Result<String, Error> {
    let mut list = String::from("coordinated:");
    for (index, operation) in operations.iter().enumerate() {
        if index > 0 {
            list.push('|');
        }
        list.push_str(&operation_text(operation));
    }
    Ok(hash(&list))
}

/// The SHA-1 of `text` in hexadecimal.
pub(super) fn hash(text: &str) -> String {
    let mut hash = String::with_capacity(HASH_LENGTH);
    for byte in Sha1::digest(text.as_bytes()) {
        write!(hash, "{byte:02x}").expect("a String takes any text");
    }
    hash
}

fn operation_text(operation: &JsonValue) -> String {
    let JsonValue::Object(fields) = operation else {
        return compact(operation);
    };
    let field = |name: &str| text_or(fields, name, "?");
    match fields.get("type").and_then(JsonValue::as_str) {
        Some("removeSynapse") => format!(
            "removeSynapse:{}->{}",
            field("fromNeuronUuid"),
            field("toNeuronUuid")
        ),
        Some("addSynapse") => format!(
            "addSynapse:{}->{}:w{}",
            field("fromNeuronUuid"),
            field("toNeuronUuid"),
            exponent_or_unknown(fields, "weight")
        ),
        Some("addNeuron") => format!(
            "addNeuron:{}:type{}:s{}:b{}:before{}",
            field("neuronUuid"),
            field("neuronType"),
            field("squash"),
            exponent_or_unknown(fields, "bias"),
            text_or(fields, "insertBeforeNeuronUuid", "-")
        ),
        Some("removeNeuron") => format!("removeNeuron:{}", field("neuronUuid")),
        Some("changeSquash") => {
            format!("changeSquash:{}:s{}", field("neuronUuid"), field("squash"))
        }
        Some("setBias") => format!(
            "setBias:{}:b{}",
            field("neuronUuid"),
            exponent_or_unknown(fields, "bias")
        ),
        _ => compact(operation),
    }
}

fn added_neuron(details: &JsonObject) -> Result<String, Error> {
    Ok(format!(
        "{}_{}_{}_{}_{}_{}",
        text_or(details, "fromNeuronUuid", "?"),
        text_or(details, "toNeuronUuid", "?"),
        text_or(details, "squash", ""),
        exponent(details, "incomingWeight")?,
        exponent(details, "outgoingWeight")?,
        exponent(details, "bias")?
    ))
}

/// Every hidden and output neuron and every synapse of the candidate's
/// creature, in the order of JavaScript's `localeCompare`.
fn structure(candidate: &Candidate) -> Result<String, Error> {
    let collator = Collator::try_new(Default::default(), Default::default())
        .map_err(|cause| Error::invalid(format!("no alphabetical order: {cause}")))?;
    let mut parts = Vec::new();

    let mut neurons: Vec<(String, &JsonObject)> = objects(candidate.creature, "neurons")?
        .into_iter()
        .filter(|neuron| {
            matches!(
                neuron.get("type").and_then(JsonValue::as_str),
                Some("hidden" | "output")
            )
        })
        .map(|neuron| (text_or(neuron, "uuid", ""), neuron))
        .collect();
    neurons.sort_by(|a, b| collator.compare(&a.0, &b.0));
    for (_, neuron) in neurons {
        parts.push(format!(
            "n:{}:{}:{}",
            text_or(neuron, "uuid", "?"),
            text_or(neuron, "squash", "undefined"),
            exponent(neuron, "bias")?
        ));
    }

    let mut synapses: Vec<(String, &JsonObject)> = objects(candidate.creature, "synapses")?
        .into_iter()
        .map(|synapse| {
            let from = text_or(synapse, "fromUUID", "?");
            let to = text_or(synapse, "toUUID", "?");
            (format!("{from}->{to}"), synapse)
        })
        .collect();
    synapses.sort_by(|a, b| collator.compare(&a.0, &b.0));
    for (ends, synapse) in synapses {
        parts.push(format!("s:{ends}:{}", exponent(synapse, "weight")?));
    }

    Ok(parts.join("|"))
}

/// `value` with everything but letters, digits, `-` and `.` as single
/// underscores, none at either end. One longer than [`MAX_KEY_LENGTH`] is cut to
/// it and ends with a hash of all of `value`, because two large creatures often
/// start alike (Issue #4518).
fn file_name(value: &str) -> String {
    let mut name = String::with_capacity(value.len());
    for character in value.chars() {
        if character.is_ascii_alphanumeric() || character == '-' || character == '.' {
            name.push(character);
        } else if !name.ends_with('_') {
            name.push('_');
        }
    }
    let trimmed = name.trim_matches('_');
    if trimmed.len() <= MAX_KEY_LENGTH {
        return trimmed.to_string();
    }
    let start = trimmed[..MAX_KEY_LENGTH - HASH_LENGTH - 1].trim_end_matches('_');
    format!("{start}_{}", hash(value))
}

pub(super) fn exponent(fields: &JsonObject, name: &str) -> Result<String, Error> {
    match fields.get(name).and_then(JsonValue::as_number) {
        Some(value) if value.is_finite() => Ok(format!("e{}", weight_exponent(value))),
        _ => Err(Error::invalid(format!(
            "a discovery candidate has a {name} that is not a number: {}",
            fields.get(name).map_or_else(|| "missing".into(), compact)
        ))),
    }
}

fn exponent_or_unknown(fields: &JsonObject, name: &str) -> String {
    exponent(fields, name).unwrap_or_else(|_| "?".into())
}

/// The field `name`, unless it is missing or null.
pub(super) fn present<'a>(fields: &'a JsonObject, name: &str) -> Option<&'a JsonValue> {
    fields
        .get(name)
        .filter(|value| !matches!(value, JsonValue::Null))
}

fn object<'a>(fields: &'a JsonObject, name: &str) -> Option<&'a JsonObject> {
    fields.get(name)?.as_object()
}

pub(super) fn objects<'a>(
    fields: &'a JsonObject,
    name: &str,
) -> Result<Vec<&'a JsonObject>, Error> {
    fields
        .get(name)
        .and_then(JsonValue::as_array)
        .and_then(|items| items.iter().map(JsonValue::as_object).collect())
        .ok_or_else(|| Error::invalid(format!("a creature needs a list of {name}")))
}

pub(super) fn text(value: &JsonValue) -> String {
    match value {
        JsonValue::String(text) => text.clone(),
        other => compact(other),
    }
}

fn text_or(fields: &JsonObject, name: &str, otherwise: &str) -> String {
    present(fields, name).map_or_else(|| otherwise.to_string(), text)
}
