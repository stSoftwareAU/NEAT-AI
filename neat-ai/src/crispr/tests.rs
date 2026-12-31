use serde_json::{Value, json};

use super::*;
use crate::options;

fn creature(json: &Value) -> Creature {
    Creature::from_json(&json.to_string()).expect("a creature")
}

fn hidden(uuid: &str) -> Value {
    json!({"type": "hidden", "uuid": uuid, "bias": 0.1, "squash": "TANH"})
}

fn output(number: usize) -> Value {
    json!({"type": "output", "uuid": format!("output-{number}"), "bias": 0.2, "squash": "IDENTITY"})
}

fn synapse(from: &str, to: &str, weight: f64) -> Value {
    json!({"fromUUID": from, "toUUID": to, "weight": weight})
}

/// input-0 → a → output-0
fn chain() -> Value {
    json!({
        "input": 1,
        "output": 1,
        "forwardOnly": true,
        "neurons": [hidden("a"), output(0)],
        "synapses": [synapse("input-0", "a", 0.5), synapse("a", "output-0", 0.6)],
    })
}

fn value(json: &Value) -> options::Value {
    options::Value::from_json(&JsonValue::parse(&json.to_string()).expect("JSON"))
}

fn json_of(value: &options::Value) -> Value {
    serde_json::from_str(&value.quoted()).expect("JSON")
}

fn read(dna: &Value) -> Result<Dna, Refused> {
    Dna::read(&value(dna))
}

/// Puts the DNA in with new UUIDs `new-0`, `new-1` and so on.
fn cut(into: &Value, dna: &Value) -> Result<Option<Edited>, Refused> {
    let mut made = 0;
    let mut uuid = || {
        made += 1;
        format!("new-{}", made - 1)
    };
    apply(&creature(into), None, &read(dna)?, &mut uuid)
}

/// What the creature is with the DNA in it.
fn with(into: &Value, dna: &Value) -> Value {
    let edited = cut(into, dna).expect("good DNA").expect("a change");
    let text = edited.creature.to_json().expect("a creature");
    serde_json::from_str(&text).expect("JSON")
}

fn refusal(into: &Value, dna: &Value) -> (&'static str, String) {
    let why = cut(into, dna).expect_err("the DNA is refused");
    (why.code, why.message)
}

fn uuids(creature: &Value) -> Vec<&str> {
    let neurons = creature["neurons"].as_array().expect("neurons").iter();
    neurons
        .map(|neuron| neuron["uuid"].as_str().expect("a UUID"))
        .collect()
}

/// `from>to` of every synapse, sorted.
fn ends(creature: &Value) -> Vec<String> {
    let synapses = creature["synapses"].as_array().expect("synapses").iter();
    let mut ends: Vec<_> = synapses
        .map(|synapse| {
            let end = |name| synapse[name].as_str().expect("a UUID");
            format!("{}>{}", end("fromUUID"), end("toUUID"))
        })
        .collect();
    ends.sort();
    ends
}

fn find<'a>(creature: &'a Value, from: &str, to: &str) -> &'a Value {
    let mut synapses = creature["synapses"].as_array().expect("synapses").iter();
    let found = synapses.find(|synapse| synapse["fromUUID"] == from && synapse["toUUID"] == to);
    found.unwrap_or_else(|| panic!("no synapse {from}>{to}"))
}

fn insert(neurons: &Value, synapses: &Value) -> Value {
    json!({"id": "cut", "mode": "insert", "neurons": neurons, "synapses": synapses})
}

fn append(neurons: &Value, synapses: &Value) -> Value {
    json!({"id": "cut", "mode": "append", "neurons": neurons, "synapses": synapses})
}

#[test]
fn a_new_neuron_goes_before_the_outputs_by_its_own_name() {
    let dna = insert(
        &json!([{"type": "hidden", "uuid": "b", "bias": 1, "squash": "TANH", "comment": "why"}]),
        &json!([synapse("a", "b", 0.3), synapse("b", "output-0", 0.4)]),
    );
    let changed = with(&chain(), &dna);

    assert_eq!(uuids(&changed), ["a", "b", "output-0"]);
    assert_eq!(
        ends(&changed),
        ["a>b", "a>output-0", "b>output-0", "input-0>a"]
    );
    assert_eq!(
        changed["neurons"][1]["tags"],
        json!([{"name": "CRISPR", "value": "cut"}, {"name": "comment", "value": "why"}])
    );
    let tags = changed["tags"].as_array().expect("tags");
    assert!(tags.contains(&json!({"name": "CRISPR-DNA", "value": "cut"})));
    let before = identity(&creature(&chain()));
    assert!(tags.contains(&json!({"name": "CRISPR-SOURCE", "value": before})));
}

#[test]
fn a_change_is_made_once() {
    let dna = insert(&json!([]), &json!([synapse("input-0", "output-0", 0.3)]));
    let changed = with(&chain(), &dna);

    assert!(cut(&changed, &dna).expect("good DNA").is_none());
    let mut next = dna.clone();
    next["id"] = json!("next");
    assert!(cut(&changed, &next).expect("good DNA").is_some());
}

#[test]
fn an_inserted_synapse_takes_the_place_of_the_old_one() {
    let mut before = chain();
    before["synapses"][0]["tags"] = json!([{"name": "kept", "value": "yes"}]);
    before["synapses"][1]["frozen"] = json!(true);
    let dna = insert(&json!([]), &json!([synapse("a", "output-0", 0.9)]));
    let changed = with(&before, &dna);

    assert_eq!(ends(&changed), ends(&before));
    let new = find(&changed, "a", "output-0");
    assert_eq!(new["weight"], 0.9);
    assert_eq!(new.get("frozen"), None);
    let old = find(&changed, "input-0", "a");
    assert_eq!(old["tags"], json!([{"name": "kept", "value": "yes"}]));
}

#[test]
fn an_inserted_neuron_that_is_there_already_stays_as_it_is() {
    let dna = insert(
        &json!([{"type": "hidden", "uuid": "a", "bias": 9, "squash": "RELU"}]),
        &json!([synapse("input-0", "output-0", 0.3)]),
    );
    let changed = with(&chain(), &dna);

    assert_eq!(changed["neurons"][0]["bias"], 0.1);
    assert_eq!(uuids(&changed), ["a", "output-0"]);
}

#[test]
fn numbers_name_neurons_as_the_caller_does() {
    let dna = read(&insert(
        &json!([{"type": "hidden", "id": 8001, "bias": 1, "squash": "TANH"}]),
        &json!([
            {"fromId": 0, "toId": 8001, "weight": 0.3},
            {"fromId": 7, "toId": 8001, "weight": 0.2},
            {"fromId": 8001, "toId": -1, "weight": 0.4},
        ]),
    ));
    let before = creature(&chain());
    let mut uuid = || "new".to_string();
    let edited = apply(
        &before,
        Some(&[7.0, -1.0]),
        &dna.expect("good DNA"),
        &mut uuid,
    );
    let edited = edited.expect("good DNA").expect("a change");

    assert_eq!(edited.ids, [("new".to_string(), 8001.0)]);
    let text = edited.creature.to_json().expect("a creature");
    let changed: Value = serde_json::from_str(&text).expect("JSON");
    assert_eq!(
        ends(&changed),
        [
            "a>new",
            "a>output-0",
            "input-0>a",
            "input-0>new",
            "new>output-0"
        ]
    );
}

#[test]
fn a_creature_from_a_file_has_numbers_for_its_inputs_and_outputs() {
    let synapses = json!([{"fromId": 0, "toId": -1, "weight": 0.3}]);
    let changed = with(&chain(), &insert(&json!([]), &synapses));

    assert_eq!(find(&changed, "input-0", "output-0")["weight"], 0.3);
}

#[test]
fn new_outputs_take_over_and_the_old_ones_become_hidden() {
    let mut before = chain();
    before["neurons"][1]["tags"] = json!([{"name": "kept", "value": "yes"}]);
    before["synapses"][1]["frozen"] = json!(true);
    let dna = append(
        &json!([{"type": "output", "bias": 0, "squash": "TANH"}]),
        // From the old output, and to the new one.
        &json!([synapse("output-0", "output-0", 0.7)]),
    );
    let changed = with(&before, &dna);

    assert_eq!(uuids(&changed), ["a", "new-0", "output-0"]);
    assert_eq!(changed["neurons"][1]["type"], "hidden");
    assert_eq!(
        changed["neurons"][1]["tags"],
        json!([{"name": "kept", "value": "yes"}])
    );
    assert_eq!(changed["neurons"][2]["squash"], "TANH");
    assert_eq!(ends(&changed), ["a>new-0", "input-0>a", "new-0>output-0"]);
    assert_eq!(find(&changed, "a", "new-0")["frozen"], true);
}

#[test]
fn places_go_along_with_the_first_output_of_the_dna() {
    let dna = append(
        &json!([
            {"type": "hidden", "index": 1000, "bias": 0, "squash": "TANH"},
            {"type": "output", "index": 1001, "bias": 0, "squash": "IDENTITY"},
        ]),
        &json!([
            {"from": 0, "toRelative": 1000, "weight": 0.1},
            {"fromRelative": 1000, "toRelative": 1001, "weight": 0.2},
            {"fromRelative": 999, "toRelative": 1001, "weight": 0.3},
        ]),
    );
    let changed = with(&chain(), &dna);

    assert_eq!(uuids(&changed), ["a", "new-0", "new-1", "output-0"]);
    assert_eq!(
        ends(&changed),
        [
            "a>new-0",
            "input-0>a",
            "input-0>new-1",
            "new-0>output-0",
            "new-1>output-0"
        ]
    );
}

#[test]
fn a_name_goes_before_a_place() {
    let dna = append(
        &json!([]),
        &json!([{
            "fromUUID": "input-0", "fromRelative": 1,
            "toUUID": "output-0", "to": 1, "toRelative": 0,
            "weight": 0.3
        }]),
    );
    assert_eq!(
        find(&with(&chain(), &dna), "input-0", "output-0")["weight"],
        0.3
    );
}

#[test]
fn only_an_if_neuron_hears_another_twice() {
    let two = |squash: &str| {
        append(
            &json!([
                {"type": "output", "index": 10, "bias": 0, "squash": squash},
            ]),
            &json!([
                {"from": 0, "toRelative": 10, "weight": 1, "type": "condition"},
                {"from": 0, "toRelative": 10, "weight": 2, "type": "condition"},
                {"from": 0, "toRelative": 10, "weight": 3, "type": "positive"},
                {"fromRelative": 9, "toRelative": 10, "weight": 4, "type": "negative"},
            ]),
        )
    };
    let weights = |creature: &Value| {
        let synapses = creature["synapses"].as_array().expect("synapses").iter();
        let from_input = synapses
            .filter(|synapse| synapse["fromUUID"] == "input-0" && synapse["toUUID"] == "output-0");
        let weights = from_input.map(|synapse| synapse["weight"].as_f64().expect("a weight"));
        let mut weights: Vec<_> = weights.collect();
        weights.sort_by(f64::total_cmp);
        weights
    };
    assert_eq!(weights(&with(&chain(), &two("IF"))), [1.0, 3.0]);
}

#[test]
fn dna_without_neurons_only_adds_synapses() {
    let dna = append(
        &json!([]),
        &json!([
            synapse("a", "output-0", 0.9),
            {"from": 0, "to": 2, "weight": 0.3},
        ]),
    );
    let changed = with(&chain(), &dna);

    assert_eq!(uuids(&changed), ["a", "output-0"]);
    assert_eq!(find(&changed, "a", "output-0")["weight"], 0.6);
    assert_eq!(find(&changed, "input-0", "output-0")["weight"], 0.3);
}

#[test]
fn a_synapse_without_a_weight_does_not_stay() {
    let dna = insert(
        &json!([]),
        &json!([
            synapse("a", "output-0", 0.0),
            synapse("input-0", "output-0", 0.3)
        ]),
    );
    let changed = with(&chain(), &dna);

    assert_eq!(uuids(&changed), ["output-0"]);
    assert_eq!(ends(&changed), ["input-0>output-0"]);
}

#[test]
fn every_neuron_that_is_missing_is_named() {
    let dna = insert(
        &json!([]),
        &json!([
            synapse("b", "output-0", 0.3),
            {"fromId": 44, "toId": 9, "weight": 1},
            {"fromId": 0, "toId": 44, "weight": 1},
        ]),
    );
    assert_eq!(
        refusal(&chain(), &dna),
        (
            "MISSING_UUID",
            "Unresolvable UUID references: 9, 44, b".to_string()
        )
    );
}

#[test]
fn a_place_outside_the_creature_is_refused() {
    let to = |to: f64| append(&json!([]), &json!([{"from": 0, "to": to, "weight": 0.3}]));
    for place in [3.0, -1.0, 1.5] {
        let message = format!("Invalid connection (to): {place}");
        assert_eq!(
            refusal(&chain(), &to(place)),
            ("INVALID_CONNECTION", message)
        );
    }
}

#[test]
fn a_forward_only_creature_takes_no_way_back() {
    let dna = insert(&json!([]), &json!([synapse("output-0", "a", 0.3)]));
    let (code, message) = refusal(&chain(), &dna);

    assert_eq!(code, "INVALID_CONNECTION");
    assert!(message.contains("output-0"), "{message}");
    let mut recurrent = chain();
    recurrent["forwardOnly"] = json!(false);
    let changed = with(&recurrent, &dna);
    assert_eq!(find(&changed, "output-0", "a")["weight"], 0.3);
}

#[test]
fn a_neuron_that_nothing_hears_does_not_stay() {
    let dna = insert(
        &json!([{"type": "hidden", "uuid": "b", "bias": 1, "squash": "TANH"}]),
        &json!([synapse("input-0", "b", 0.4)]),
    );
    assert_eq!(uuids(&with(&chain(), &dna)), ["a", "output-0"]);
}

#[test]
fn a_reserved_name_is_not_given_to_a_hidden_neuron() {
    for name in ["input-7", "output-3", ""] {
        let dna = insert(
            &json!([{"type": "hidden", "uuid": name, "id": 5, "bias": 1, "squash": "TANH"}]),
            &json!([
                {"fromId": 0, "toId": 5, "weight": 0.3},
                {"fromId": 5, "toId": -1, "weight": 0.4},
            ]),
        );
        let changed = with(&chain(), &dna);
        assert_eq!(uuids(&changed), ["a", "new-0", "output-0"], "{name}");
    }
}

#[test]
fn dna_can_go_on_from_dna_after_a_file() {
    let first = insert(
        &json!([{"type": "hidden", "uuid": "b", "bias": 1, "squash": "TANH"}]),
        &json!([synapse("input-0", "b", 0.3), synapse("b", "output-0", 0.4)]),
    );
    let mut second = insert(&json!([]), &json!([synapse("a", "b", 0.3)]));
    second["id"] = json!("second");
    let changed = with(&with(&chain(), &first), &second);

    assert_eq!(find(&changed, "a", "b")["weight"], 0.3);
}

#[test]
fn what_is_wrong_with_dna_is_said() {
    let synapse = json!({"fromId": 0, "toId": 1, "weight": 1});
    let of = |neuron: Value| insert(&json!([neuron]), &json!([synapse]));
    let cases = [
        (json!(null), "DNA must be a non-null object"),
        (json!({"id": " "}), "DNA 'id' must be a non-empty string"),
        (
            json!({"id": "x", "mode": "swap"}),
            r#"DNA 'mode' must be "insert" or "append", got: "swap""#,
        ),
        (json!({"id": "x"}), "DNA 'synapses' must be an array"),
        (
            json!({"id": "x", "neurons": 1}),
            "DNA 'neurons' must be an array",
        ),
        (
            of(json!(null)),
            "Neuron at index 0 must be a non-null object — neuron: null",
        ),
        (
            of(json!({"squash": "TANH"})),
            r#"Neuron at index 0: 'type' must be "output" or "hidden", got: undefined — neuron: {"squash":"TANH"}"#,
        ),
        (
            of(json!({"type": "output"})),
            r#"Neuron at index 0: insert-mode DNA must not contain output neurons — neuron: {"type":"output"}"#,
        ),
        (
            of(json!({"type": "hidden"})),
            r#"Neuron at index 0: 'squash' must be a non-empty string — neuron: {"type":"hidden"}"#,
        ),
        (
            of(json!({"type": "hidden", "squash": "TANH"})),
            r#"Neuron at index 0: 'bias' must be a finite number — neuron: {"squash":"TANH","type":"hidden"}"#,
        ),
        (
            insert(&json!([]), &json!([{"fromId": 0}])),
            r#"Synapse at index 0: 'weight' must be a finite number — synapse: {"fromId":0}"#,
        ),
        (
            insert(&json!([]), &json!([{"from": 0, "weight": 1}])),
            r#"Synapse at index 0: insert-mode DNA must not use 'from' (static index); use 'fromId' instead — synapse: {"from":0,"weight":1}"#,
        ),
        (
            insert(&json!([]), &json!([{"toRelative": 0, "weight": 1}])),
            r#"Synapse at index 0: insert-mode DNA must not use 'toRelative'; use 'toId' instead — synapse: {"toRelative":0,"weight":1}"#,
        ),
        (
            insert(&json!([]), &json!([{"fromId": 0, "weight": 1}])),
            r#"Synapse at index 0: insert-mode synapse must have a target ('toId' or 'toUUID') — synapse: {"fromId":0,"weight":1}"#,
        ),
        (
            append(&json!([]), &json!([{"toId": 0, "weight": 1}])),
            r#"Synapse at index 0: append-mode synapse must have at least one source reference ('from', 'fromId', 'fromRelative', or 'fromUUID') — synapse: {"toId":0,"weight":1}"#,
        ),
    ];
    for (dna, message) in cases {
        let why = read(&dna).expect_err(message);
        assert_eq!((why.code, why.message.as_str()), ("INVALID_DNA", message));
    }
}

#[test]
fn aliases_stand_for_names() {
    let dna = json!({
        "neurons": [{"id": 1, "uuid": "x"}],
        "synapses": [{"fromId": 1, "toId": 2, "fromUUID": "x", "toUUID": "y"}],
    });
    let renamed = |aliases: Value| json_of(&rename(&value(&dna), &value(&aliases)));

    assert_eq!(renamed(json!({})), dna);
    assert_eq!(
        renamed(json!({"x": "z"})),
        json!({
            "neurons": [{"id": 1, "uuid": "z"}],
            "synapses": [{"fromId": 1, "toId": 2, "fromUUID": "z", "toUUID": "y"}],
        })
    );
    assert_eq!(
        renamed(json!({"1": 7, "2": 8})),
        json!({
            "neurons": [{"id": 7, "uuid": "x"}],
            "synapses": [{"fromId": 7, "toId": 8, "fromUUID": "x", "toUUID": "y"}],
        })
    );
}

#[test]
fn old_dna_is_brought_up_to_date() {
    let old = json!({"id": "x", "mode": "replace", "nodes": [1], "connections": [2]});
    let new = json!({"id": "x", "mode": "append", "neurons": [1], "synapses": [2]});
    assert_eq!(json_of(&upgrade(&value(&old))), new);
    assert_eq!(json_of(&upgrade(&value(&new))), new);
    let kept = json!({"mode": "insert", "synapses": []});
    assert_eq!(json_of(&upgrade(&value(&kept))), kept);
}
