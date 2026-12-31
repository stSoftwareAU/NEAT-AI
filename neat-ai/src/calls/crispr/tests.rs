use serde_json::{Value, json};

use super::super::answer;

/// What a call says, and the creature that it hands back.
fn ask(call: &str, fields: &Value, creature: Option<&Value>) -> (Value, Option<Value>) {
    let mut request = json!({"call": format!("crispr.{call}"), "seed": 1});
    let all = request.as_object_mut().expect("fields");
    all.extend(fields.as_object().expect("fields").clone());
    let creature = creature.map_or(String::new(), |creature| format!("\n{creature}"));
    let text = answer(&format!("{request}{creature}")).expect("an answer");
    let mut lines = text
        .lines()
        .map(|line| serde_json::from_str(line).expect("JSON"));
    (lines.next().expect("an answer"), lines.next())
}

fn creature() -> Value {
    json!({
        "input": 1,
        "output": 1,
        "neurons": [
            {"type": "hidden", "uuid": "a", "bias": 0.1, "squash": "TANH"},
            {"type": "output", "uuid": "output-0", "bias": 0.2, "squash": "IDENTITY"}
        ],
        "synapses": [
            {"fromUUID": "input-0", "toUUID": "a", "weight": 0.5},
            {"fromUUID": "a", "toUUID": "output-0", "weight": 0.6}
        ]
    })
}

fn dna() -> Value {
    json!({
        "id": "more",
        "mode": "insert",
        "neurons": [{"type": "hidden", "id": 77, "uuid": "b", "bias": 0.3, "squash": "TANH"}],
        "synapses": [
            {"fromUUID": "input-0", "toUUID": "b", "weight": 0.7},
            {"fromId": 41, "toUUID": "b", "weight": 0.8},
            {"fromUUID": "b", "toUUID": "output-0", "weight": 0.9}
        ]
    })
}

#[test]
fn dna_is_put_into_a_creature() {
    let fields = json!({"dna": dna(), "ids": [41, -1]});
    let (said, changed) = ask("apply", &fields, Some(&creature()));
    let changed = changed.expect("a creature");
    assert_eq!(changed["neurons"][1]["uuid"], "b");
    assert_eq!(changed["synapses"].as_array().expect("synapses").len(), 5);
    assert_eq!(said, json!({"ids": {"b": 77}}));

    // It is in there now.
    let (said, again) = ask("apply", &fields, Some(&changed));
    assert_eq!((&said["skipped"], again), (&Value::Null, None));
}

#[test]
fn dna_that_cannot_be_used_is_skipped() {
    // Nothing says which neuron 41 is.
    let (said, changed) = ask("apply", &json!({"dna": dna()}), Some(&creature()));
    assert_eq!(changed, None);
    assert!(said["skipped"]["code"].is_string(), "{said}");
    let message = said["skipped"]["message"].as_str().expect("a reason");
    assert!(message.contains("41"), "{message}");

    let (said, _) = ask("apply", &json!({}), Some(&creature()));
    assert_eq!(said["skipped"]["code"], "INVALID_DNA");
}

#[test]
fn dna_is_checked_without_a_creature() {
    assert_eq!(
        ask("check", &json!({"dna": dna()}), None).0["refused"],
        Value::Null
    );
    let (said, _) = ask("check", &json!({"dna": {"mode": "insert"}}), None);
    assert_eq!(said["refused"]["code"], "INVALID_DNA");
}

#[test]
fn dna_comes_back_changed() {
    let fields = json!({"dna": dna(), "aliases": {"b": "c"}});
    let (said, _) = ask("rename", &fields, None);
    assert_eq!(said["dna"]["synapses"][2]["fromUUID"], "c");
    let old = json!({"dna": {"id": "old", "mode": "insert", "neurons": [
        {"type": "hidden", "uuid": "b", "bias": 0, "squash": "INVERSE"}
    ], "synapses": []}});
    let (said, _) = ask("upgrade", &old, None);
    assert_eq!(said["dna"]["id"], "old");
    assert_eq!(said["dna"]["neurons"][0]["uuid"], "b");
}
