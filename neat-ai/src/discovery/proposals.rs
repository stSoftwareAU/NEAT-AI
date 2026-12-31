//! What NEAT-AI-Discovery proposes, in the form that the changes are made from and
//! that the callers are told.

use neat_ai_discovery::{
    CandidateNeuronJson, CandidateSynapseJson, CoordinatedStructuralCandidateJson,
};
use neat_core::{JsonObject, JsonValue};
use serde::Serialize;

/// What there is to tell of a synapse or neuron to add, besides the neurons
/// that it joins.
const FACTS: &[&str] = &[
    "weight",
    "incomingWeight",
    "outgoingWeight",
    "squash",
    "bias",
    "targetNeuronImpact",
    "expectedCreatureErrorReduction",
    "expectedCreatureScoreGain",
    "improvedCount",
    "totalCount",
    "comment",
    "targetNeuronStats",
];

/// Changes that only help `together`.
pub(crate) fn coordinated(together: &CoordinatedStructuralCandidateJson) -> JsonValue {
    let mut together = as_json(together);
    together.insert("type", JsonValue::String("coordinated_structural".into()));
    JsonValue::Object(together)
}

/// A synapse to add, or one that does harm.
pub(crate) fn synapse(synapse: &CandidateSynapseJson) -> JsonValue {
    joining(&synapse.from_neuron_uuid, &synapse.to_neuron_uuid, synapse)
}

/// A neuron to add.
pub(crate) fn neuron(neuron: &CandidateNeuronJson) -> JsonValue {
    joining(
        &neuron.source_neuron_uuid,
        &neuron.target_neuron_uuid,
        neuron,
    )
}

/// What there is to tell of `candidate`, which joins `from` to `to`.
fn joining(from: &str, to: &str, candidate: &impl Serialize) -> JsonValue {
    let candidate = as_json(candidate);
    let facts = FACTS.iter();
    let facts = facts.filter_map(|&name| Some((name.to_string(), candidate.get(name)?.clone())));
    let ends = [("fromNeuronUuid", from), ("toNeuronUuid", to)];
    let ends = ends.map(|(name, uuid)| (name.to_string(), JsonValue::String(uuid.to_string())));
    JsonValue::Object(JsonObject::from_pairs(ends.into_iter().chain(facts)))
}

/// `candidate` as NEAT-AI-Discovery writes it. Going by way of text gives a
/// number in single precision its shortest form, 0.1 and not
/// 0.10000000149011612.
fn as_json(candidate: &impl Serialize) -> JsonObject {
    let text = serde_json::to_string(candidate).expect("a candidate has no map in it");
    match JsonValue::parse(&text) {
        Ok(JsonValue::Object(candidate)) => candidate,
        _ => unreachable!("a candidate is written as an object"),
    }
}
