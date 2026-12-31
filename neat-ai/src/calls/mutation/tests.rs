use serde_json::{Value, json};

use super::super::answer;
use super::*;
use crate::error::Refusal;

fn ask(call: &str, run: &str, more: &Value) -> Result<Value, Error> {
    let mut request = json!({"call": format!("mutation.{call}"), "mutations": run, "seed": 1});
    let fields = request.as_object_mut().expect("fields");
    fields.extend(more.as_object().expect("fields").clone());
    // A creature has a line of its own, there and back.
    let creature = fields.remove("creature");
    let creature = creature.map_or(String::new(), |creature| format!("\n{creature}"));
    let text = answer(&format!("{request}{creature}"))?;
    let mut lines = text
        .lines()
        .map(|line| serde_json::from_str(line).expect("JSON"));
    let mut answer: Value = lines.next().expect("an answer");
    if let Some(creature) = lines.next() {
        answer["creature"] = creature;
    }
    Ok(answer)
}

fn options(operators: &[&str]) -> Value {
    json!({
        "mutation": operators,
        "feedbackLoop": false,
        "skipConnectionRate": 0,
        "mutationAmount": 1,
        "focusList": [],
        "focusRate": 0,
        "structuralWeightScale": 1,
        "structuralNewbornGraceRounds": 0,
        "skipMinRunLength": 2,
        "weightRegularisation": {"maxAbsoluteWeight": 50},
        "deepChainSquashBias": 0,
        "deepChainMinLength": 3,
    })
}

/// Starts a run with these operators, changed by `more` options.
fn start(run: &str, operators: &[&str], more: &Value) {
    let mut options = options(operators);
    let fields = options.as_object_mut().expect("options");
    fields.extend(more.as_object().expect("options").clone());
    ask("start", run, &json!({ "options": options })).expect("it starts");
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

fn turn(run: &str, more: &Value) -> Result<Value, Error> {
    let mut request = json!({"id": 1, "creature": creature()});
    let fields = request.as_object_mut().expect("fields");
    fields.extend(more.as_object().expect("fields").clone());
    ask("turn", run, &request)
}

#[test]
fn a_run_changes_creatures_until_it_ends() {
    start("whole", &["MOD_BIAS"], &json!({}));
    let chosen = ask("choose", "whole", &json!({"count": 3, "rate": 1}));
    assert_eq!(chosen, Ok(json!({"chosen": [2, 1, 0]})));

    let turn = turn("whole", &json!({"score": -1})).expect("a turn");
    assert_eq!(turn["mutated"], true);
    assert_eq!(turn["forwardOnly"], true);
    assert_eq!(turn["lines"], json!([]));
    let bias = |place: usize| turn["creature"]["neurons"][place]["bias"].as_f64();
    assert_ne!([bias(0), bias(1)], [Some(0.1), Some(0.2)]);

    let scores = json!({"scores": [{"id": 1, "score": "-0.5", "ms": 3}]});
    ask("scored", "whole", &scores).expect("it hears");
    ask("cool", "whole", &json!({"species": 1})).expect("it cools");
    let report = ask("finish", "whole", &json!({"survivors": [1]})).expect("a report");
    let operator = &report["report"]["operators"]["MOD_BIAS"];
    assert_eq!([&operator["applied"], &operator["accepted"]], [1, 1]);

    ask("end", "whole", &json!({})).expect("it ends");
    assert!(!RUNS.has("whole"));
    let late = ask("choose", "whole", &json!({"count": 1, "rate": 1}));
    assert_eq!(
        late,
        Err(Error::invalid("these mutations have not started"))
    );
    ask("end", "whole", &json!({})).expect("it ends twice");
}

#[test]
fn a_caller_can_choose_the_changes() {
    start("planned", &["MOD_BIAS"], &json!({}));
    let plan =
        json!({"plan": [{"operator": "ADD_NODE"}, {"operator": "MOD_WEIGHT", "focus": [1]}]});
    let grown = turn("planned", &plan).expect("a turn");
    assert_eq!(
        grown["creature"]["neurons"].as_array().map(Vec::len),
        Some(3)
    );

    let mut forward = creature();
    forward["forwardOnly"] = json!(true);
    let repaired = turn("planned", &json!({"plan": [], "creature": forward}));
    let untouched = json!({"mutated": false, "forwardOnly": true, "lines": []});
    assert_eq!(repaired, Ok(untouched));

    let unknown = json!({"plan": [{"operator": "GROW"}]});
    assert!(turn("planned", &unknown).is_err());
    ask("end", "planned", &json!({})).expect("it ends");
}

#[test]
fn a_creature_that_may_look_back_is_left_to() {
    start("back", &["ADD_BACK_CONN"], &json!({"feedbackLoop": true}));
    let looped = turn("back", &json!({})).expect("a turn");
    assert_eq!(looped["forwardOnly"], false);
    let mut forward = creature();
    forward["forwardOnly"] = json!(true);
    let refused = turn("back", &json!({ "creature": forward }));
    let is_refused = matches!(
        refused,
        Err(Error::Option {
            why: Refusal::Other,
            ..
        })
    );
    assert!(is_refused, "{refused:?}");
    ask("end", "back", &json!({})).expect("it ends");
}

#[test]
fn only_the_squashes_given_are_drawn() {
    let request = json!({
        "options": options(&["MOD_SQUASH"]),
        "squashDraws": [["SINE", 1]],
        "keepOutputSquash": true,
    });
    ask("start", "squashes", &request).expect("it starts");
    let turn = turn("squashes", &json!({})).expect("a turn");
    let squash = |place: usize| &turn["creature"]["neurons"][place]["squash"];
    assert_eq!([squash(0), squash(1)], ["SINE", "IDENTITY"]);

    let broken = json!({"options": options(&["MOD_SQUASH"]), "squashDraws": [["SINE"]]});
    assert!(ask("start", "squashes", &broken).is_err());
    ask("end", "squashes", &json!({})).expect("it ends");
}

#[test]
fn chance_can_take_a_change_back() {
    let cold = json!({"enabled": true, "initialTemperature": 1e-300, "minTemperature": 1e-301});
    start("chance", &["MOD_BIAS"], &json!({ "mcmc": cold }));
    let mut large = creature();
    large["neurons"][0]["bias"] = json!(5);
    let request = json!({"byChance": true, "creature": large});
    let mut turns = (0..40).map(|_| turn("chance", &request).expect("a turn"));
    let taken_back = turns
        .find(|turn| turn["mutated"] == false)
        .expect("one that costs more");
    assert_eq!(taken_back.get("creature"), None);
    let line = taken_back["lines"][0]["text"].as_str().expect("a line");
    assert!(line.starts_with("[MCMC] Mutation rejected"), "{line}");
    ask("end", "chance", &json!({})).expect("it ends");
}
