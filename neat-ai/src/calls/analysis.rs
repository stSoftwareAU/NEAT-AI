//! The calls that look through what discovery recorded.

use jiff::Timestamp;
use neat_core::JsonValue;

use super::{Answer, Request, lines, object};
use crate::Error;
use crate::discovery::squash_analysis::{BetterSquash, HarmfulNeuron, SquashAnalysis};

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
    let deadline = match request.optional("deadline") {
        Some(_) => request.number("deadline")?,
        None => f64::INFINITY,
    };
    let neurons = request.array("neurons")?.iter().map(|uuid| {
        let uuid = uuid.as_str();
        uuid.ok_or_else(|| Error::invalid("'neurons' holds something that is not text"))
    });
    let findings = SquashAnalysis {
        creature: &request.creature()?,
        activations: &activations,
        recording: request.path("recording")?,
        time_is_up: &|| Timestamp::now().as_millisecond() as f64 > deadline,
        random: &mut request.draws(),
    }
    .run(neurons.collect::<Result<Vec<_>, _>>()?)?;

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

fn better(better: BetterSquash) -> JsonValue {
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
fn harmful(neuron: HarmfulNeuron) -> JsonValue {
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
