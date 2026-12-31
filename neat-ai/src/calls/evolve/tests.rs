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
    let line = notes
        .iter()
        .find(|note| note.get("text").is_some())
        .unwrap();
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
    assert!(
        unread.starts_with("the creature cannot be read: "),
        "{unread}"
    );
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

#[test]
fn a_run_without_data_asks_the_caller_for_scores() {
    let data = TempDir::new().unwrap();
    let (mut request, creature) = asked(data.path(), &json!({"iterations": 2}));
    request.as_object_mut().unwrap().remove("data");
    let run = &ask(&format!("{request}\n{creature}"))[0]["run"];
    let next = json!({"call": "evolve.next", "run": run, "waitMs": 60_000}).to_string();
    let mut generations = Vec::new();
    let last = loop {
        let answer = ask(&next);
        let head = &answer[0];
        if head.get("outcome").is_some() {
            break answer;
        }
        let Some(generation) = head.get("generation") else {
            continue;
        };
        let candidates = head["candidates"].as_array().unwrap();
        assert_eq!(
            answer.len(),
            1 + candidates.len(),
            "each creature has a line"
        );
        assert!(answer[1..].iter().all(|creature| creature["input"] == 3));
        let verdicts: Vec<_> = (0..candidates.len())
            .map(|place| match place {
                0 => json!({"error": null}),
                _ => json!({"error": place, "tags": {"meanReward": "12.5"}}),
            })
            .collect();
        let scored = json!({
            "call": "evolve.scored", "run": run, "generation": generation, "verdicts": verdicts,
        });
        assert_eq!(ask(&scored.to_string())[0]["taken"], true);
        generations.push(generation.as_u64().unwrap());
    };
    assert_eq!(generations, [1, 2]);
    assert_eq!(last[0]["outcome"]["error"], 1.0);
    let tags = last[1]["tags"].as_array().unwrap();
    assert!(
        tags.contains(&json!({"name": "meanReward", "value": "12.5"})),
        "{tags:?}"
    );

    // The run is over, and nobody minds.
    let late = json!({"call": "evolve.scored", "run": run, "generation": 2, "verdicts": []});
    assert_eq!(ask(&late.to_string())[0]["taken"], false);
    ask(&json!({"call": "evolve.fail", "run": run, "why": "too late"}).to_string());
}

#[test]
fn a_caller_can_say_that_it_cannot_score() {
    let data = TempDir::new().unwrap();
    let (mut request, creature) = asked(data.path(), &json!({"iterations": 2}));
    request.as_object_mut().unwrap().remove("data");
    let run = &ask(&format!("{request}\n{creature}"))[0]["run"];
    ask(&json!({"call": "evolve.fail", "run": run, "why": "no simulator"}).to_string());
    let (_, last) = read(run.as_u64().unwrap());
    let failure = last[0]["failure"]["message"].as_str().unwrap();
    assert!(failure.contains("no simulator"), "{failure}");
    assert_eq!(last.len(), 1, "no generation was complete");
}

#[test]
fn a_run_of_episodes_says_which_ones_the_caller_plays() {
    let data = TempDir::new().unwrap();
    let options = json!({
        "iterations": 2, "seed": 9, "episodesPerCreature": 2, "statistics": true,
    });
    let (mut request, creature) = asked(data.path(), &options);
    let fields = request.as_object_mut().unwrap();
    fields.remove("data");
    fields.insert("episodes".to_owned(), json!(true));
    let run = &ask(&format!("{request}\n{creature}"))[0]["run"];
    let next = json!({"call": "evolve.next", "run": run, "waitMs": 60_000}).to_string();
    let (mut seeds, mut events) = (Vec::new(), Vec::new());
    let last = loop {
        let answer = ask(&next);
        let head = &answer[0];
        events.extend(head["notes"].as_array().unwrap().iter().filter_map(|note| {
            let event = note.get("event")?;
            let kind = event["kind"].as_str()?;
            ["episode_trials", "evolverl_milestone"]
                .contains(&kind)
                .then(|| event.clone())
        }));
        if head.get("outcome").is_some() {
            break answer;
        }
        let Some(generation) = head.get("generation") else {
            continue;
        };
        // The first one cannot play, and the others are the better the later they are.
        let trials = |place: usize| match place {
            0 => json!([{"reward": null, "steps": 0}, {"reward": null, "steps": 0}]),
            _ => {
                let reward = place as f64 - 50.0;
                json!([{"reward": reward, "steps": 4}, {"reward": reward + 2.0, "steps": 6}])
            }
        };
        let candidates = head["candidates"].as_array().unwrap().len();
        let trials: Vec<_> = (0..candidates).map(trials).collect();
        let scored = json!({
            "call": "evolve.scored", "run": run, "generation": generation, "trials": trials,
        });
        assert_eq!(ask(&scored.to_string())[0]["taken"], true);
        seeds.push((head["seeds"].clone(), candidates));
    };
    let [(first, count), (second, others)] = &seeds[..] else {
        panic!("{seeds:?}")
    };
    // The error is what the mean reward falls short of 0.
    let error_of_the_last = |count: usize| 50.0 - count as f64;
    let least = error_of_the_last(*count.max(others));
    assert_eq!(last[0]["outcome"]["error"], least);
    assert_eq!(first.as_array().unwrap().len(), 2);
    assert_ne!(first, second);

    let trial = &events[0];
    assert_eq!(
        (&trial["kind"], &trial["generation"]),
        (&json!("episode_trials"), &json!(1))
    );
    // Nothing is told of the one that cannot play.
    assert_eq!(trial["trialRewards"], json!([-49, -47]));
    assert_eq!(
        (&trial["meanReward"], &trial["stdReward"], &trial["error"]),
        (&json!(-48), &json!(1), &json!(48))
    );
    let milestones = events
        .iter()
        .filter(|event| event["kind"] == "evolverl_milestone");
    let milestones: Vec<_> = milestones.collect();
    let told: Vec<_> = milestones
        .iter()
        .map(|one| one["generation"].as_u64())
        .collect();
    assert_eq!(told, [Some(1), Some(2)]);
    let steps = milestones[0]["meanEpisodeSteps"].as_f64().unwrap();
    let all = *count as f64;
    assert!((steps - 5.0 * (all - 1.0) / all).abs() < 1e-9, "{steps}");
}
