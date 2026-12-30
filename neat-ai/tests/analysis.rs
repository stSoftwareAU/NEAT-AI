//! What NEAT-AI-Discovery is asked to analyse, against what the TypeScript that
//! this replaced asked it. `src/calls/analysis.rs` tests what becomes of the
//! output, because the analysis itself needs a GPU.

mod common;

use std::path::Path;

use common::{cases, fields, given, list, number, text};
use neat_ai::Error;
use neat_ai::discovery::analysis::NeuronAnalysis;
use neat_core::{Creature, JsonValue};
use serde_json::Value;

fn recorded_creature(cases: &JsonValue) -> Creature {
    let creature = fields(cases).get("creature").expect("a creature");
    Creature::from_json(&creature.to_string()).expect("a creature")
}

fn analysis<'a>(creature: &'a Creature, neurons: &'a [&'a str]) -> NeuronAnalysis<'a> {
    NeuronAnalysis {
        creature,
        recording: Path::new("recorded.parquet"),
        neurons,
        deadline: None,
        memory_budget_mb: None,
        cost_name: "MSE",
        gpu_lifecycle: None,
    }
}

#[test]
fn asks_what_the_typescript_asked() {
    let cases = cases("analysis");
    let creature = recorded_creature(&cases);
    for case in list(&cases, "requests") {
        let case = fields(case);
        let neurons = case.get("neurons").and_then(JsonValue::as_array);
        let neurons = neurons.expect("neurons").iter();
        let neurons: Vec<_> = neurons.filter_map(JsonValue::as_str).collect();
        let optional = |name| given(case, name).map(|value| number(Some(value)));
        let cost_name = text(case, "costName");
        let request = NeuronAnalysis {
            deadline: optional("deadline"),
            memory_budget_mb: optional("memoryBudgetMb"),
            cost_name,
            ..analysis(&creature, &neurons)
        }
        .request();

        let recorded = case.get("request").expect("a request").to_string();
        let recorded: Value = serde_json::from_str(&recorded).expect("a request");
        let mut asked = serde_json::to_value(request).expect("a request");
        let asked = asked.as_object_mut().expect("a request");
        for (name, expected) in recorded.as_object().expect("a request") {
            let asked = asked.remove(name).expect(name);
            if name == "creature" {
                same_creature(&asked, expected);
            } else {
                assert_eq!(asked, *expected, "{cost_name}: {name}");
            }
        }
        // What the TypeScript never set has to keep its default.
        assert_eq!(asked.remove("temperature"), Some(Value::from(1.0)));
        let set = asked.iter().find(|(_, value)| !value.is_null());
        assert_eq!(set, None, "{cost_name}");
    }
}

/// The creature goes over in single precision now, and its functions in
/// capitals. That is how NEAT-AI-Discovery read them before.
fn same_creature(asked: &Value, expected: &Value) {
    for (list, fact) in [("neurons", "bias"), ("synapses", "weight")] {
        let asked = asked[list].as_array().expect("a list");
        let expected = expected[list].as_array().expect("a list");
        assert_eq!(asked.len(), expected.len(), "{list}");
        for (asked, expected) in asked.iter().zip(expected) {
            for (name, expected) in expected.as_object().expect("an object") {
                let asked = &asked[name];
                if name == fact {
                    let expected = expected.as_f64().expect("a number") as f32;
                    assert_eq!(asked.as_f64(), Some(f64::from(expected)), "{list}: {name}");
                } else {
                    let same = asked.as_str().zip(expected.as_str());
                    let same = same.is_some_and(|(asked, expected)| {
                        asked == expected
                            || name == "squash" && asked.eq_ignore_ascii_case(expected)
                    });
                    assert!(same, "{list}: {name} is {asked}, not {expected}");
                }
            }
        }
    }
    assert_eq!(asked["input"], expected["input"]);
    assert_eq!(asked["output"], expected["output"]);
}

#[test]
fn an_analysis_that_fails_says_why() {
    let creature = recorded_creature(&cases("analysis"));
    let neurons = ["hid-a"];
    let analysis = analysis(&creature, &neurons);
    let output = |text| serde_json::from_str(text).expect("an output");

    let told = r#"{"success":false,"schemaVersion":"1","error":"the GPU went away"}"#;
    assert_eq!(
        analysis.findings(output(told)).expect_err("a failure"),
        Error::Analysis("the GPU went away".to_string())
    );
    let untold = r#"{"success":false,"schemaVersion":"1"}"#;
    assert_eq!(
        analysis.findings(output(untold)).expect_err("a failure"),
        Error::Analysis("analysis did not return a result".to_string())
    );
    // There is no such recording. Where there is no GPU, that is why.
    let failure = analysis.run().expect_err("a failure");
    assert!(matches!(failure, Error::Analysis(_)), "{failure:?}");
}

#[test]
fn an_analysis_that_was_cancelled_is_cut_short() {
    let creature = recorded_creature(&cases("analysis"));
    let neurons = ["hid-a"];
    let analysis = analysis(&creature, &neurons);
    let cut_short = |text| {
        let output = serde_json::from_str(text).expect("an output");
        analysis.findings(output).expect("findings").cut_short
    };
    assert!(!cut_short(r#"{"success":true,"schemaVersion":"1"}"#));
    let cancelled = r#"{"success":true,"schemaVersion":"1","cancelled":true}"#;
    assert!(cut_short(cancelled));
}
