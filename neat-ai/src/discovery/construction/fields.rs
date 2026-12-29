//! Reading a proposal, which is the JSON object that error analysis answered.
//!
//! A proposal goes into the change it leads to as it came, so it stays JSON.

use neat_core::{JsonObject, JsonValue};

/// The text of `name`. Empty when it is missing, which names no neuron.
pub(super) fn text<'a>(proposal: &'a JsonObject, name: &str) -> &'a str {
    proposal
        .get(name)
        .and_then(JsonValue::as_str)
        .unwrap_or_default()
}

/// The number of `name`. NaN when it is missing, which no creature takes.
pub(super) fn number(proposal: &JsonObject, name: &str) -> f64 {
    optional_number(proposal, name).unwrap_or(f64::NAN)
}

pub(super) fn optional_number(proposal: &JsonObject, name: &str) -> Option<f64> {
    proposal.get(name)?.as_number()
}

pub(super) fn object<'a>(proposal: &'a JsonObject, name: &str) -> Option<&'a JsonObject> {
    proposal.get(name)?.as_object()
}

/// The objects listed under `name`. None when it is missing.
pub(super) fn objects<'a>(proposal: &'a JsonObject, name: &str) -> Vec<&'a JsonObject> {
    let list = proposal.get(name).and_then(JsonValue::as_array);
    let list = list.unwrap_or_default().iter();
    list.filter_map(JsonValue::as_object).collect()
}

/// `fromNeuronUuid` and `toNeuronUuid`.
pub(super) fn ends(proposal: &JsonObject) -> (&str, &str) {
    (
        text(proposal, "fromNeuronUuid"),
        text(proposal, "toNeuronUuid"),
    )
}

/// The remark of whoever made the proposal, when there is one.
pub(super) fn comment(proposal: &JsonObject) -> Option<&str> {
    Some(text(proposal, "comment")).filter(|comment| !comment.is_empty())
}

/// The proposals as a JSON list.
pub(super) fn list(proposals: &[&JsonObject]) -> JsonValue {
    let proposals = proposals.iter().map(|&proposal| proposal.clone());
    JsonValue::Array(proposals.map(JsonValue::Object).collect())
}

pub(super) fn pairs<const N: usize>(fields: [(&str, JsonValue); N]) -> JsonObject {
    JsonObject::from_pairs(
        fields
            .into_iter()
            .map(|(name, value)| (name.to_string(), value)),
    )
}

pub(super) fn string(text: impl Into<String>) -> JsonValue {
    JsonValue::String(text.into())
}
