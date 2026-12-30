//! Runs, driven as the TypeScript package does. How a run goes is tested in
//! `crate::evolve`.

use std::path::Path;

use serde_json::{Value, json};
use tempfile::TempDir;

use super::super::answer;
use crate::evolve::recorded::{Input, input};

/// The lines of an answer.
fn ask(request: &str) -> Vec<Value> {
    let answer = answer(request).unwrap_or_else(|error| panic!("{request}: {error}"));
    let lines = answer.split('\n').map(serde_json::from_str);
    lines.collect::<Result<_, _>>().expect("JSON lines")
}

/// A request to start the recorded run with some more options, and the creature that
/// goes with it.
fn asked(data: &Path, more: &Value) -> (Value, String) {
    let Input { options, creature } = input(data);
    let mut options: Value = serde_json::from_str(&options.to_string()).unwrap();
    let options_of = options.as_object_mut().unwrap();
    options_of.extend(more.as_object().unwrap().clone());
    let request = json!({
        "call": "evolve.start", "options": options, "cores": 4, "env": {}, "debug": false,
        "data": data, "mutate": ["ADD_NODE", "MOD_WEIGHT"], "dna": [],
        "gpuReason": "none in a test", "start": crate::discovery::search::now(), "colours": false,
    });
    (request, creature)
}

fn start(data: &Path, more: &Value) -> u64 {
    let (request, creature) = asked(data, more);
    let started = ask(&format!("{request}\n{creature}\n{creature}"));
    started[0]["run"].as_u64().expect("a number")
}

/// Asks until the run is over: all of its notes, and the last answer.
fn read(run: u64) -> (Vec<Value>, Vec<Value>) {
    let request = json!({
        "call": "evolve.next", "run": run, "waitMs": 60_000,
        "usage": {"heapUsed": 1, "heapTotal": 2, "heapLimit": 100, "rss": 3, "external": 0, "machine": 1000},
    });
    let mut all = Vec::new();
    loop {
        let answer = ask(&request.to_string());
        all.extend(answer[0]["notes"].as_array().unwrap().iter().cloned());
        if answer[0].get("outcome").is_some() || answer[0].get("failure").is_some() {
            return (all, answer);
        }
    }
}

fn failure(request: &str) -> String {
    answer(request).unwrap_err().to_string()
}

#[test]
fn a_run_tells_what_it_does_and_gives_its_best_creature() {
    let data = TempDir::new().unwrap();
    let run = start(data.path(), &json!({"iterations": 2, "log": 1}));
    let (notes, last) = read(run);

    let events = notes.iter().filter_map(|note| note.get("event"));
    let generations: Vec<_> = events
        .filter(|event| event["kind"] == "generation_complete")
        .map(|event| event["generation"].as_u64().unwrap())
        .collect();
    assert_eq!(generations, [1, 2]);
    let line = notes.iter().find(|note| note.get("text").is_some()).unwrap();
    assert!(line["level"].is_string(), "{line}");

    let outcome = &last[0]["outcome"];
    assert_eq!(outcome["generation"], 2);
    assert_eq!(outcome["score"], last[0]["score"]);
    assert_eq!(last.len(), 2, "the creature has a line of its own");
    assert_eq!(last[1]["input"], 3);

    // Nobody asks after it any more.
    let request = json!({"call": "evolve.next", "run": run, "waitMs": 0});
    let gone = format!("there is no run {run}");
    assert_eq!(failure(&request.to_string()), gone);
}

#[test]
fn a_run_can_be_asked_to_end() {
    let data = TempDir::new().unwrap();
    let run = start(data.path(), &json!({"iterations": 1_000_000}));
    let stop = json!({"call": "evolve.stop", "run": run}).to_string();
    ask(&stop);
    let (_, last) = read(run);
    assert!(last[0]["outcome"].is_object());
    // It may have ended just before somebody asks.
    ask(&stop);
}

#[test]
fn a_failure_is_told_as_that_of_any_other_call() {
    let data = TempDir::new().unwrap();
    let run = start(data.path(), &json!({"iterations": 1_000_000}));
    std::fs::remove_file(data.path().join("0.bin")).unwrap();
    std::fs::remove_dir(data.path()).unwrap();
    std::fs::write(data.path(), "").unwrap();
    let (_, last) = read(run);
    assert_eq!(last[0]["failure"]["kind"], "data", "{}", last[0]);
    std::fs::remove_file(data.path()).unwrap();
}

#[test]
fn a_request_that_makes_no_sense_starts_nothing() {
    let data = TempDir::new().unwrap();
    let (request, creature) = asked(data.path(), &json!({}));
    assert_eq!(failure(&request.to_string()), "the request has no creature");
    let unread = failure(&format!("{request}\n{{}}"));
    assert!(unread.starts_with("the creature cannot be read: "), "{unread}");
    let mut unknown = request;
    unknown["mutate"] = json!(["ADD_NOISE"]);
    let unknown = failure(&format!("{unknown}\n{creature}"));
    assert!(unknown.contains("ADD_NOISE"), "{unknown}");
}

#[test]
fn whether_a_run_can_train_is_known_before_it_starts() {
    let check = |train: u32, cost: &str| {
        let request = json!({"call": "evolve.check", "trainPerGen": train, "costName": cost});
        ask(&request.to_string())[0]["refusal"].clone()
    };
    assert_eq!(check(1, "MSE"), Value::Null);
    let refusal = check(1, "HINGE");
    assert!(refusal["reason"].is_string(), "{refusal}");
    assert!(refusal["message"].as_str().unwrap().contains("trainPerGen"));
}
