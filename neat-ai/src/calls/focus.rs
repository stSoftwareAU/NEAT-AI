//! The call that chooses the neurons an analysis looks at.

use std::collections::{HashMap, HashSet};

use jiff::Timestamp;
use neat_ai_discovery::RemovalCandidateJson;
use neat_core::JsonValue;

use super::{Answer, Request, lines, object};
use crate::discovery::focus::{Focus, FocusSelection};
use crate::discovery::focus_trace::Trace;

/// Chooses `count` of the neurons in a recording, and writes down how in
/// `folder`.
///
/// `recordedErrors` has the absolute error of each neuron, by UUID. `retry` is
/// how many choices were made before, if this is not the first.
pub(super) fn select_focus_neurons(request: &Request) -> Answer {
    let errors = request.object("recordedErrors")?.iter();
    let errors = errors.map(|(uuid, error)| {
        // JSON has null for what is not a number. The neuron then has no error.
        (uuid, error.as_number().unwrap_or_default())
    });
    let errors: HashMap<_, _> = errors.collect();
    let retry = match request.optional("retry") {
        Some(_) => Some(request.count("retry")?),
        None => None,
    };
    let cost_of_growth = request.number("costOfGrowth")?;
    let mut focus = FocusSelection {
        creature: &request.creature()?,
        recording: request.path("recording")?,
        recorded_errors: &errors,
        tried: &HashSet::new(),
        count: request.count("count")?,
        cost_of_growth,
        random: &mut request.draws(),
    }
    .run()?;

    Trace {
        folder: request.path("folder")?,
        discovery_id: request.text("discoveryID")?,
        cost_of_growth,
        retry,
        now: Timestamp::now(),
    }
    .note(&mut focus);
    Ok(answer(focus))
}

fn answer(focus: Focus) -> Vec<(&'static str, JsonValue)> {
    let method = focus.method;
    let weighed = method.is_weighed();
    let neurons = focus.chosen.iter().map(|&at| {
        let uuid = focus.viable[at].neuron_uuid.clone();
        let mut fields = vec![("uuid", JsonValue::String(uuid))];
        if weighed {
            fields.push(("weight", JsonValue::Number(focus.weights[at])));
        }
        object(fields)
    });
    let neurons = JsonValue::Array(neurons.collect());
    let mut answer = vec![
        ("mode", JsonValue::String(method.mode().to_string())),
        ("reason", JsonValue::String(method.reason().to_string())),
        ("neurons", neurons),
    ];
    if weighed {
        answer.extend([
            ("totalWeight", JsonValue::Number(focus.total_weight())),
            (
                "weightConcentrationRatio",
                JsonValue::Number(focus.concentration()),
            ),
        ]);
    }
    let removals = focus.removals.into_iter().map(removal).collect();
    answer.extend([
        ("removals", JsonValue::Array(removals)),
        ("lines", lines(focus.log)),
    ]);
    answer
}

pub(super) fn removal(removal: RemovalCandidateJson) -> JsonValue {
    object([
        ("neuronUuid", JsonValue::String(removal.neuron_uuid)),
        (
            "totalError",
            JsonValue::Number(f64::from(removal.total_error)),
        ),
        ("impact", JsonValue::Number(f64::from(removal.impact))),
        ("reason", JsonValue::String(removal.reason)),
        (
            "meanActivation",
            JsonValue::Number(f64::from(removal.mean_activation)),
        ),
    ])
}
