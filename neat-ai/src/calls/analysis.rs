//! The calls that look through what discovery recorded.

use jiff::Timestamp;
use neat_ai_discovery::{
    CandidateNeuronJson, CandidateSynapseJson, CoordinatedStructuralCandidateJson,
};
use neat_core::{JsonObject, JsonValue};
use serde::Serialize;

use super::{Answer, Request, lines, object};
use crate::Error;
use crate::discovery::analysis::{Findings, NeuronAnalysis, Pass};
use crate::discovery::squash_analysis::{BetterSquash, HarmfulNeuron, SquashAnalysis};

/// What the caller is told of a synapse or neuron to add, besides the neurons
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

/// Looks for synapses and neurons that improve what `neurons` give.
///
/// `deadline` is in milliseconds since 1970. Without one there is all the time
/// in the world. Without a `memoryBudgetMb` the analysis uses what it needs, and
/// without a `gpuLifecycle` it runs in this process. A list that would be empty
/// is left out of the answer.
pub(super) fn analyse_neurons(request: &Request) -> Answer {
    let deadline = request.deadline()?;
    let memory_budget_mb = match request.optional("memoryBudgetMb") {
        Some(_) => Some(request.number("memoryBudgetMb")?),
        None => None,
    };
    let gpu_lifecycle = match request.optional("gpuLifecycle") {
        Some(_) => Some(request.count("gpuLifecycle")? as u64),
        None => None,
    };
    let findings = NeuronAnalysis {
        creature: &request.creature()?,
        recording: request.path("recording")?,
        neurons: &uuids(request, "neurons")?,
        deadline: deadline.is_finite().then_some(deadline),
        memory_budget_mb,
        cost_name: request.text("costName")?,
        gpu_lifecycle,
    }
    .run()?;
    Ok(tell(findings))
}

fn tell(findings: Findings) -> Vec<(&'static str, JsonValue)> {
    let mut answer = vec![
        ("cutShort", JsonValue::Bool(findings.cut_short)),
        ("lines", lines(findings.log)),
    ];
    let mut list = |name, candidates: Vec<JsonValue>| {
        if !candidates.is_empty() {
            answer.push((name, JsonValue::Array(candidates)));
        }
    };
    let synapses = findings.helpful_synapses.iter();
    list("helpfulSynapses", synapses.map(synapse).collect());
    let neurons = findings.helpful_neurons.iter();
    list("helpfulNeurons", neurons.map(neuron).collect());
    let together = findings.coordinated.iter().map(coordinated);
    list("coordinatedStructuralCandidates", together.collect());
    let harmful = findings.harmful_synapse.iter();
    answer.extend(harmful.map(|harmful| ("harmfulSynapse", synapse(harmful))));
    answer.extend(findings.synapses.map(|went| ("synapses", pass(went))));
    answer.extend(findings.neurons.map(|went| ("neurons", pass(went))));
    answer
}

pub(super) fn coordinated(together: &CoordinatedStructuralCandidateJson) -> JsonValue {
    let mut together = as_json(together);
    together.insert("type", JsonValue::String("coordinated_structural".into()));
    JsonValue::Object(together)
}

pub(super) fn synapse(synapse: &CandidateSynapseJson) -> JsonValue {
    joining(&synapse.from_neuron_uuid, &synapse.to_neuron_uuid, synapse)
}

pub(super) fn neuron(neuron: &CandidateNeuronJson) -> JsonValue {
    joining(
        &neuron.source_neuron_uuid,
        &neuron.target_neuron_uuid,
        neuron,
    )
}

/// The list of UUIDs that the request has under `name`.
pub(super) fn uuids<'a>(request: &'a Request<'_>, name: &str) -> Result<Vec<&'a str>, Error> {
    let uuids = request.array(name)?.iter().map(|uuid| {
        let uuid = uuid.as_str();
        uuid.ok_or_else(|| Error::invalid(format!("'{name}' holds something that is not text")))
    });
    uuids.collect()
}

fn pass(went: Pass) -> JsonValue {
    let mut fields = vec![];
    fields.extend(went.gpu_used.map(|used| ("gpuUsed", JsonValue::Bool(used))));
    if let Some((found, returned)) = went.candidates {
        fields.extend([
            ("candidatesFound", JsonValue::Number(found as f64)),
            ("candidatesReturned", JsonValue::Number(returned as f64)),
        ]);
    }
    object(fields)
}

/// What the caller is told of `candidate`, which joins `from` to `to`.
fn joining(from: &str, to: &str, candidate: &impl Serialize) -> JsonValue {
    let candidate = as_json(candidate);
    let facts = FACTS.iter();
    let facts = facts.filter_map(|&name| Some((name, candidate.get(name)?.clone())));
    let ends = [("fromNeuronUuid", from), ("toNeuronUuid", to)];
    let ends = ends.map(|(name, uuid)| (name, JsonValue::String(uuid.to_string())));
    object(ends.into_iter().chain(facts))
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

/// Looks for better activation functions for `neurons`, and for the neurons
/// that are beyond help.
///
/// `activations` may hold nulls, for what is not a number. `deadline` is in
/// milliseconds since 1970. Without one there is all the time in the world.
pub(super) fn analyse_squashes(request: &Request) -> Answer {
    let activations = request.array("activations")?.iter();
    let activations: Vec<_> = activations
        .map(|activation| activation.as_number().unwrap_or(f64::NAN))
        .collect();
    let deadline = request.deadline()?;
    let findings = SquashAnalysis {
        creature: &request.creature()?,
        activations: &activations,
        recording: request.path("recording")?,
        time_is_up: &|| Timestamp::now().as_millisecond() as f64 > deadline,
        random: &mut request.draws(),
    }
    .run(uuids(request, "neurons")?)?;

    Ok(vec![
        (
            "candidates",
            JsonValue::Array(findings.better.into_iter().map(better).collect()),
        ),
        (
            "harmful",
            JsonValue::Array(findings.harmful.into_iter().map(harmful).collect()),
        ),
        ("cutShort", JsonValue::Bool(findings.cut_short)),
        ("lines", lines(findings.log)),
    ])
}

pub(super) fn better(better: BetterSquash) -> JsonValue {
    object([
        ("neuronUuid", JsonValue::String(better.neuron_uuid)),
        ("previousSquash", JsonValue::String(better.previous_squash)),
        ("squash", JsonValue::String(better.squash.to_string())),
        (
            "expectedCreatureScoreGain",
            JsonValue::Number(better.expected_gain),
        ),
        ("improvedError", JsonValue::Number(better.improved_error)),
        ("currentError", JsonValue::Number(better.current_error)),
    ])
}

/// Nobody has worked out what the creature gains without the neuron, so the
/// gain is 0. It is the error that has it removed.
pub(super) fn harmful(neuron: HarmfulNeuron) -> JsonValue {
    object([
        ("neuronUuid", JsonValue::String(neuron.neuron_uuid)),
        ("errorMagnitude", JsonValue::Number(neuron.error)),
        ("expectedCreatureScoreGain", JsonValue::Number(0.0)),
        ("sampleCount", JsonValue::Number(neuron.records as f64)),
        (
            "averageActivation",
            JsonValue::Number(neuron.average_activation),
        ),
    ])
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use neat_core::Creature;

    use super::*;

    /// NEAT-AI-Discovery's analysis needs a GPU, so its output comes from a file.
    /// Next to it is what the TypeScript that this replaced made of it.
    #[test]
    fn an_answer_says_what_the_typescript_said() {
        const CASES: &str = include_str!("../../../test/fixtures/discovery/analysis/cases.json");
        let cases = JsonValue::parse(CASES).expect("the recorded cases");
        let cases = cases.as_object().expect("an object");
        let creature = cases.get("creature").expect("a creature").to_string();
        let creature = Creature::from_json(&creature).expect("a creature");
        let answers = cases.get("answers").and_then(JsonValue::as_array);
        for case in answers.expect("the recorded answers") {
            let mut case = case.as_object().expect("a case").clone();
            let name = case.remove("name").expect("a name");
            let neurons = case.remove("focus").expect("focus");
            let neurons = neurons.as_array().expect("neurons").iter();
            let neurons: Vec<_> = neurons.filter_map(JsonValue::as_str).collect();
            let output = case.remove("output").expect("an output").to_string();
            let analysis = NeuronAnalysis {
                creature: &creature,
                recording: Path::new("recorded.parquet"),
                neurons: &neurons,
                deadline: None,
                memory_budget_mb: None,
                cost_name: "MSE",
                gpu_lifecycle: None,
            };
            let output = serde_json::from_str(&output).expect("an output");
            let findings = analysis.findings(output).expect("findings");
            let answer = object(tell(findings));
            assert_eq!(sorted(&answer), sorted(&JsonValue::Object(case)), "{name}");
        }
    }

    /// The same whatever order the fields are in.
    fn sorted(value: &JsonValue) -> serde_json::Value {
        serde_json::from_str(&value.to_string()).expect("JSON")
    }
}
