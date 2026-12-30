//! What one creature's error comes to, asked for as the TypeScript package does.

use std::fs;
use std::path::Path;

use serde_json::{Value, json};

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
        let expected = json!({"error": expected}).to_string();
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
    assert!(refused.contains("no .bin files"), "{refused}");
    assert!(refused.contains(&folder), "{refused}");
}
