//! The pools, driven as the TypeScript package does. The rules of a pool are tested
//! in `crate::threads`.

use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::super::answer;

fn ask(request: &Value) -> Value {
    let answer = answer(&request.to_string()).unwrap_or_else(|error| panic!("{request}: {error}"));
    serde_json::from_str(&answer).expect("JSON")
}

fn open(threads: usize, long: usize, waiting: usize) -> u64 {
    let limits = json!({
        "call": "threads.start", "threads": threads, "long": long, "waiting": waiting,
    });
    let started = ask(&limits);
    assert_eq!(started["threads"], threads);
    assert_eq!(started["refused"], json!([]));
    started["pool"].as_u64().expect("a number")
}

fn submit(pool: u64, job: &str) -> Value {
    let request = json!({"call": "threads.submit", "pool": pool});
    let answer = answer(&format!("{request}\n{job}")).expect("an answer");
    serde_json::from_str(&answer).expect("JSON")
}

/// The lines of the next answer.
fn next(pool: u64) -> Vec<Value> {
    let request = json!({"call": "threads.next", "pool": pool, "waitMs": 60_000});
    let answer = answer(&request.to_string()).expect("an answer");
    let lines = answer.split('\n').map(serde_json::from_str);
    lines.collect::<Result<_, _>>().expect("JSON lines")
}

fn stop(pool: u64) -> Value {
    ask(&json!({"call": "threads.stop", "pool": pool, "waitMs": 60_000}))
}

fn count_of(folder: &Path) -> String {
    json!({"call": "discovery.listSuccesses", "cacheDir": folder}).to_string()
}

#[test]
fn a_job_is_any_other_call_and_its_answer_comes_as_it_is() {
    let pool = open(2, 1, 8);
    let folder = tempfile::tempdir().expect("a folder");
    fs::write(
        folder.path().join("0.bin"),
        [1.0_f32, 1.0].map(f32::to_le_bytes).concat(),
    )
    .expect("a file");
    let creature = json!({
        "input": 1, "output": 1, "forwardOnly": true,
        "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
        "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 3}],
    });
    let request = json!({"call": "scoring.error", "data": folder.path(), "costName": "MSE"});
    let job = submit(pool, &format!("{request}\n{creature}"));
    assert_eq!(next(pool), [job, json!({"error": "4", "lines": []})]);

    let job = submit(pool, &count_of(folder.path()));
    assert_eq!(next(pool), [job, json!({"entries": []})]);
    assert_eq!(next(pool), [json!({})], "nothing is left to wait for");
    assert_eq!(stop(pool), json!({"running": 0}));
}

#[test]
fn a_job_that_fails_says_what_the_call_would() {
    let pool = open(1, 1, 8);
    let job = submit(pool, r#"{"call":"nothing"}"#);
    let failure = json!({"kind": "invalid", "message": "there is no call named 'nothing'"});
    assert_eq!(next(pool), [json!({"job": job["job"], "failure": failure})]);
    stop(pool);
}

#[test]
fn a_pool_that_is_full_takes_no_more_until_a_result_is_taken() {
    let pool = open(1, 1, 1);
    let folder = tempfile::tempdir().expect("a folder");
    let job = count_of(folder.path());
    let refused = json!({"refused": "full"});
    // The thread may have taken the first already, and may be done with it too.
    let taken = (0..4).take_while(|_| submit(pool, &job) != refused).count();
    assert!((1..=3).contains(&taken), "{taken}");
    next(pool);
    while taken > 1 && next(pool) != [json!({})] {}
    assert!(submit(pool, &job)["job"].is_number());
    stop(pool);
}

#[test]
fn a_job_that_is_given_up_is_never_heard_of() {
    let pool = open(1, 1, 8);
    let folder = tempfile::tempdir().expect("a folder");
    let job = submit(pool, &count_of(folder.path()));
    let cancel = json!({"call": "threads.cancel", "pool": pool, "job": job["job"]});
    let was = ask(&cancel);
    assert!(["waiting", "running", "done"].contains(&was["was"].as_str().expect("text")));
    assert_eq!(next(pool), [json!({})]);
    // It holds its thread until it comes back.
    let place = json!({"call": "threads.place", "pool": pool, "job": job["job"]});
    let until = Instant::now() + Duration::from_secs(60);
    while ask(&place) == json!({"is": "running"}) && Instant::now() < until {
        thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(ask(&place), json!({"is": "unknown"}));
    assert_eq!(ask(&cancel), json!({"was": "unknown"}));
    assert_eq!(next(pool), [json!({})]);
    stop(pool);
}

#[test]
fn a_pool_that_was_stopped_is_gone() {
    let pool = open(1, 1, 8);
    assert_eq!(stop(pool), json!({"running": 0}));
    assert_eq!(stop(pool), json!({"running": 0}), "as often as one likes");
    let request = json!({"call": "threads.next", "pool": pool, "waitMs": 0}).to_string();
    let refused = answer(&request).expect_err("an answer").to_string();
    assert!(
        refused.contains(&format!("there is no pool {pool}")),
        "{refused}"
    );
}
