//! What discovery expected of a failed candidate against what it did, for
//! someone reading the log.

use neat_core::{JsonObject, JsonValue};

use crate::Error;
use crate::js_text::{pretty, to_precision};

/// The lines to log for `entry`, a cache entry written for a candidate that
/// failed.
pub fn lines(entry: &JsonObject) -> Result<Vec<String>, Error> {
    let rule = "=".repeat(80);
    let score = |name: &str| {
        entry
            .get(name)
            .and_then(JsonValue::as_number)
            .ok_or_else(|| Error::invalid(format!("a failed candidate needs a {name}")))
    };
    let text = |name: &str| {
        entry
            .get(name)
            .and_then(JsonValue::as_str)
            .unwrap_or("undefined")
    };
    let delta = score("scoreDelta")?;
    let verdict = if delta > 0.0 { "IMPROVED" } else { "DEGRADED" };

    let mut lines = vec![
        rule.clone(),
        "[PREDICTION TRACE] Candidate evaluation details".into(),
        rule.clone(),
        format!("Change Type: {}", text("changeType")),
        format!("Description: {}", text("description")),
        String::new(),
        "--- Score Comparison ---".into(),
        format!(
            "Original Score:    {}",
            to_precision(score("originalScore")?, 8)
        ),
        format!(
            "Candidate Score:   {}",
            to_precision(score("candidateScore")?, 8)
        ),
        format!("Score Delta:       {} ({verdict})", to_precision(delta, 8)),
        String::new(),
    ];
    for (name, title) in [
        ("predictionDetails", "--- Rust Prediction Details ---"),
        ("targetNeuronInfo", "--- Target Neuron Info ---"),
    ] {
        if let Some(details) = entry.get(name) {
            lines.extend([title.into(), pretty(details), String::new()]);
        }
    }
    lines.push(rule);
    Ok(lines)
}
