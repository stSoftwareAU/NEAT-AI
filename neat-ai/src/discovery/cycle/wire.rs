//! The part of a change that goes into the caches as `rustRequest`, from which
//! a later discovery makes the change again.

use neat_core::{JsonObject, JsonValue};

use super::{object, text};
use crate::Error;

/// The two ends of a synapse.
const ENDS: [&str; 2] = ["fromNeuronUuid", "toNeuronUuid"];

/// The details of a change, in the order of the file, and which neurons each
/// has to name.
const DETAILS: [(&str, &[&str]); 9] = [
    ("neuronDetails", &ENDS),
    ("neuronCandidate", &ENDS),
    ("coordinatedStructuralCandidate", &[]),
    ("synapseCandidate", &ENDS),
    ("squashCandidate", &["neuronUuid"]),
    ("removalCandidate", &["neuronUuid"]),
    ("harmfulNeuronCandidate", &["neuronUuid"]),
    ("harmfulSynapseCandidate", &ENDS),
    ("synapseDetails", &ENDS),
];

/// The details that `change` has.
pub(super) fn rust_request(change: &JsonObject) -> Result<JsonObject, Error> {
    let mut request = JsonObject::default();
    for (name, neurons) in DETAILS {
        let Some(details) = change.get(name).and_then(JsonValue::as_object) else {
            continue;
        };
        check(name, details, neurons)?;
        let mut details = details.clone();
        if let Some(operations) = details.get("operations").and_then(JsonValue::as_array) {
            let operations = operations.iter().map(operation).collect::<Result<_, _>>()?;
            details.insert("operations", JsonValue::Array(operations));
        }
        request.insert(name, JsonValue::Object(details));
    }
    Ok(request)
}

/// One step of a coordinated change, without what does not belong to it.
fn operation(operation: &JsonValue) -> Result<JsonValue, Error> {
    let unknown = || Error::invalid("a coordinated change has a step of an unknown kind");
    let step = operation.as_object().ok_or_else(unknown)?;
    let kind = text(step, "type").ok_or_else(unknown)?;
    let (neurons, others): (&[&str], &[&str]) = match kind {
        "removeSynapse" => (&ENDS, &[]),
        "addSynapse" | "setWeight" => (&ENDS, &["weight"]),
        "addNeuron" => (
            &["neuronUuid"],
            &["neuronType", "squash", "bias", "insertBeforeNeuronUuid"],
        ),
        "removeNeuron" => (&["neuronUuid"], &[]),
        "changeSquash" => (&["neuronUuid"], &["squash"]),
        "setBias" => (&["neuronUuid"], &["bias"]),
        _ => return Err(unknown()),
    };
    check(kind, step, neurons)?;
    if text(step, "insertBeforeNeuronUuid") == Some("") {
        return Err(nameless(kind, "insertBeforeNeuronUuid"));
    }
    let mut kept = object([("type", step.get("type").cloned())]);
    for name in neurons.iter().chain(others) {
        if let Some(value) = step.get(name) {
            kept.insert(name, value.clone());
        }
    }
    Ok(JsonValue::Object(kept))
}

fn check(what: &str, details: &JsonObject, neurons: &[&str]) -> Result<(), Error> {
    let is_there = |name: &&&str| text(details, name).is_some_and(|uuid| !uuid.is_empty());
    match neurons.iter().find(|name| !is_there(name)) {
        Some(name) => Err(nameless(what, name)),
        None => Ok(()),
    }
}

fn nameless(what: &str, name: &str) -> Error {
    Error::invalid(format!("the '{what}' of a change has no '{name}'"))
}
