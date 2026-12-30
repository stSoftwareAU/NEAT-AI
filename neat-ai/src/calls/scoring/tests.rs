//! What one creature's error comes to, asked for as the TypeScript package does.

use std::fs;
use std::path::Path;

use serde_json::{Value, json};

use crate::Error;
use crate::calls::{answer, answer_while};

/// Half of the input comes out.
fn creature() -> Value {
    json!({
        "input": 1, "output": 1, "forwardOnly": true,
        "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
        "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 0.5}],
    })
}

/// A folder where the creature's outputs are 1 and 2, and 0 and 4 were wanted.
fn data() -> tempfile::TempDir {
    let folder = tempfile::tempdir().expect("a folder");
    let records = [2.0_f32, 0.0, 4.0, 4.0];
    let records: Vec<u8> = records
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect();
    fs::write(folder.path().join("0.bin"), records).expect("a file");
    folder
}

fn request(data: &Path, cost: &str) -> String {
    let request = json!({"call": "scoring.error", "data": data, "costName": cost});
    format!("{request}\n{}", creature())
}

#[test]
fn an_error_is_the_mean_over_the_records() {
    let data = data();
    for (cost, expected) in [("MSE", "2.5"), ("MAE", "1.5")] {
        let expected = json!({"error": expected, "lines": []}).to_string();
        assert_eq!(answer(&request(data.path(), cost)), Ok(expected), "{cost}");
    }
}

#[test]
fn a_scoring_ends_when_it_is_told_to() {
    let data = data();
    let stopped = answer_while(&request(data.path(), "MSE"), &|| false);
    let stopped = stopped.expect_err("an answer").to_string();
    assert!(stopped.contains("the scoring was stopped"), "{stopped}");
}

#[test]
fn a_folder_without_training_data_is_named() {
    let empty = tempfile::tempdir().expect("a folder");
    let refused = answer(&request(empty.path(), "MSE")).expect_err("an answer");
    let refused = refused.to_string();
    let folder = empty.path().display().to_string();
    assert!(refused.contains("no .bin training data files"), "{refused}");
    assert!(refused.contains(&folder), "{refused}");
}

/// Gives its input times `weight`.
fn candidate(weight: f64) -> Value {
    let mut creature = creature();
    creature["synapses"][0]["weight"] = weight.into();
    creature
}

/// Asks about creatures with these weights, named "0" and so on.
fn generation(fields: Value, weights: &[f64], go_on: &dyn Fn() -> bool) -> Result<Value, Error> {
    let data = data();
    let uuids = (0..weights.len()).map(|at| json!({"uuid": at.to_string()}));
    let mut request = json!({
        "call": "scoring.generation", "creature": null, "data": data.path(), "costName": "MSE",
        "candidates": uuids.collect::<Vec<_>>(), "scored": [], "costOfGrowth": 0,
        "elitism": 2, "threads": 2,
    });
    for (name, value) in fields.as_object().expect("fields") {
        request[name] = value.clone();
    }
    let mut lines = vec![request.to_string()];
    lines.extend(weights.iter().map(|&weight| candidate(weight).to_string()));
    let answer = answer_while(&lines.join("\n"), go_on)?;
    Ok(serde_json::from_str(&answer).expect("JSON"))
}

#[test]
fn a_generation_is_scored_in_the_order_it_came() {
    let answer = generation(json!({}), &[0.5, 1.0, 0.0], &|| true).expect("an answer");
    let scores = answer["scores"].as_array().expect("scores");
    let errors: Vec<_> = scores.iter().map(|score| &score["error"]).collect();
    assert_eq!(errors, ["2.5", "2", "8"]);
    for scored in scores {
        assert!(scored["ms"].as_f64().is_some_and(|ms| ms >= 0.0));
        assert_eq!(scored["givenUpAfter"], Value::Null);
        let score: f64 = scored["score"]
            .as_str()
            .expect("text")
            .parse()
            .expect("a number");
        assert!(score.is_finite());
    }
    let expected = json!({
        "records": 2, "race": null, "calls": 0, "byProgram": 0, "byLibrary": 3, "lines": [],
    });
    for (name, expected) in expected.as_object().expect("fields") {
        assert_eq!(&answer[name], expected, "{name}");
    }
    assert!(answer["libraryMs"].as_f64().is_some_and(|ms| ms > 0.0));
}

#[test]
fn a_neuron_or_synapse_costs_what_the_request_says() {
    let score = |cost: f64| {
        let answer = generation(json!({"costOfGrowth": cost}), &[1.0], &|| true);
        let score = answer.expect("an answer")["scores"][0]["score"].clone();
        score
            .as_str()
            .expect("text")
            .parse::<f64>()
            .expect("a number")
    };
    assert!(score(0.1) < score(0.0));
}

#[test]
fn a_generation_ends_when_it_is_told_to() {
    let stopped = generation(json!({}), &[1.0; 50], &|| false).expect_err("an answer");
    assert!(stopped.to_string().contains("the scoring was stopped"));
}

#[cfg(unix)]
#[test]
fn the_program_and_the_race_follow_the_request() {
    let program = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/scorer/rust_scorer.sh"
    );
    let env = json!({"FAKE_ERRORS": "0=0.1 1=0.9 2=0.2 3=0.95", "FAKE_RECORDS": "2"});
    let fields = json!({
        "rustScorer": {"enabled": true, "binaryPath": program, "env": env},
        "racing": {"enabled": true, "confidence": 0.99, "errorRange": 0.1},
        "scored": [{"uuid": "9", "score": "-0.5"}, {"uuid": "8", "score": "-Infinity"}],
        "temporary": std::env::temp_dir(),
    });
    let answer = generation(fields, &[1.0; 4], &|| true).expect("an answer");
    let given_up = answer["scores"].as_array().expect("scores").iter();
    let given_up: Vec<_> = given_up
        .map(|scored| scored["givenUpAfter"].clone())
        .collect();
    assert_eq!(given_up, [json!(null), json!(1), json!(null), json!(1)]);
    let race = json!({
        "abandoned": 2, "raced": 4, "meanAbandonFraction": 0.5, "recordsSavedFraction": 0.25,
    });
    assert_eq!(answer["race"], race);
    assert_eq!(
        (&answer["calls"], &answer["byProgram"]),
        (&json!(1), &json!(4))
    );
    assert_eq!(answer["lines"].as_array().expect("lines").len(), 2);
}

#[cfg(unix)]
#[test]
fn one_creature_can_go_to_the_program_too() {
    let data = data();
    let program = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/scorer/rust_scorer.sh"
    );
    let request = json!({
        "call": "scoring.error", "data": data.path(), "costName": "MSE",
        // `batch` is about a whole generation.
        "rustScorer": {
            "enabled": true, "binaryPath": program, "batch": false,
            "env": {"FAKE_ERRORS": "creature=0.125"},
        },
    });
    let expected = json!({"error": "0.125", "lines": []}).to_string();
    let says = |request| answer(&format!("{request}\n{}", creature()));
    assert_eq!(says(request.clone()), Ok(expected.clone()));

    // What the options leave out may come from the environment.
    let mut request = request;
    request["rustScorer"] = json!({"env": {"FAKE_ERRORS": "creature=0.125"}});
    assert_ne!(says(request.clone()), Ok(expected.clone()));
    request["env"] = json!({
        "NEAT_AI_RUST_SCORER_ENABLED": "1",
        "NEAT_AI_RUST_SCORER_BINARY_PATH": program,
    });
    assert_eq!(says(request.clone()), Ok(expected.clone()));
    request["rustScorer"]["enabled"] = json!(false);
    assert_ne!(says(request), Ok(expected));
}
