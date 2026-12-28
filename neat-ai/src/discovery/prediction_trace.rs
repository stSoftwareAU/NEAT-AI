//! What discovery expected of a failed candidate against what it did, for
//! someone reading the log.

use neat_core::{JsonObject, JsonValue};

use crate::js_text::{pretty, to_precision};

/// The lines to log for `entry`, a cache entry written for a candidate that
/// failed.
pub fn lines(entry: &JsonObject) -> Vec<String> {
    let rule = "=".repeat(80);
    let number = |name: &str| entry.get(name).and_then(JsonValue::as_number);
    // JSON has no infinity, which is the score of a creature that broke down.
    let score = |name: &str| {
        number(name).map_or_else(|| "not finite".into(), |score| to_precision(score, 8))
    };
    let text = |name: &str| {
        entry
            .get(name)
            .and_then(JsonValue::as_str)
            .unwrap_or("undefined")
    };
    let improved = number("scoreDelta").is_some_and(|delta| delta > 0.0);
    let verdict = if improved { "IMPROVED" } else { "DEGRADED" };

    let mut lines = vec![
        rule.clone(),
        "[PREDICTION TRACE] Candidate evaluation details".into(),
        rule.clone(),
        format!("Change Type: {}", text("changeType")),
        format!("Description: {}", text("description")),
        String::new(),
        "--- Score Comparison ---".into(),
        format!("Original Score:    {}", score("originalScore")),
        format!("Candidate Score:   {}", score("candidateScore")),
        format!("Score Delta:       {} ({verdict})", score("scoreDelta")),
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
    lines
}
