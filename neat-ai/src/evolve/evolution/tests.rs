use std::path::Path;
use std::time::Instant;

use neat_core::JsonValue;
use tempfile::TempDir;

use super::*;
use crate::discovery::search::now;
use crate::evolve::events::Happening;
use crate::evolve::recorded;

const LONG: Duration = Duration::from_secs(60);

/// The recorded run with some more options, given as JSON.
fn asked(data: &Path, more: &str) -> (Setup, Creature) {
    let recorded::Input { options, creature } = recorded::input(data);
    let mut options = options.as_object().unwrap().clone();
    let more = JsonValue::parse(more).unwrap();
    for (name, value) in more.as_object().unwrap().iter() {
        options.insert(name, value.clone());
    }
    let setup = Setup {
        options: Value::from_json(&JsonValue::Object(options)),
        host: recorded::host(),
        data: data.to_path_buf(),
        operators: Operators::usual(),
        dna: Vec::new(),
        gpu: Gpu::Missing("none in a test".to_owned()),
        start: now(),
        colours: Colours(false),
    };
    (setup, Creature::from_json(&creature).unwrap())
}

fn started(data: &Path, more: &str) -> Evolution {
    let (setup, first) = asked(data, more);
    Evolution::start(setup, first, Vec::new()).unwrap()
}

/// Why it does not start.
fn refusal(data: &Path, more: &str) -> Error {
    let (setup, first) = asked(data, more);
    Evolution::start(setup, first, Vec::new()).unwrap_err()
}

/// Reads a run to its end.
fn read(evolution: &Evolution) -> (Vec<Note>, Ended) {
    let since = Instant::now();
    let mut all = Vec::new();
    while since.elapsed() < LONG {
        let (notes, ended) = evolution.next(LONG, None);
        all.extend(notes);
        if let Some(ended) = ended {
            return (all, ended);
        }
    }
    panic!("it does not end: {all:?}")
}

fn generations(notes: &[Note]) -> Vec<u32> {
    let of = |note: &Note| match note {
        Note::Event(event) => match &event.what {
            Happening::GenerationComplete(generation) => Some(generation.generation),
            _ => None,
        },
        Note::Line(_) => None,
    };
    notes.iter().filter_map(of).collect()
}

#[test]
fn a_run_is_read_to_its_end() {
    let data = TempDir::new().unwrap();
    let evolution = started(data.path(), r#"{"iterations": 3}"#);
    let (notes, ended) = read(&evolution);
    assert_eq!(generations(&notes), [1, 2, 3]);
    let outcome = ended.result.unwrap();
    assert_eq!(outcome.generation, 3);
    let (best, score) = ended.best.unwrap();
    assert_eq!(score, outcome.score);
    assert_eq!(best.structure().output, 2);

    // Nobody is told twice, or has to wait for what does not come any more.
    let since = Instant::now();
    let (notes, ended) = evolution.next(LONG, None);
    assert!(notes.is_empty() && ended.is_none());
    assert!(since.elapsed() < LONG / 2);
}

#[test]
fn a_seed_gives_the_same_run_again() {
    let best = |seed: u32| {
        let data = TempDir::new().unwrap();
        let more = format!(r#"{{"iterations": 3, "seed": {seed}}}"#);
        let (_, ended) = read(&started(data.path(), &more));
        let (best, score) = ended.best.unwrap();
        (best.to_json().unwrap(), score)
    };
    let first = best(7);
    assert_eq!(best(7), first);
    assert_ne!(best(8), first);
}

#[test]
fn a_run_ends_when_it_is_asked_to() {
    let data = TempDir::new().unwrap();
    let evolution = started(data.path(), r#"{"iterations": 1000000}"#);
    while generations(&evolution.next(LONG, None).0).is_empty() {}
    evolution.stop();
    let (_, ended) = read(&evolution);
    assert!(ended.result.unwrap().generation < 1_000_000);
    assert!(ended.best.is_some());
}

#[test]
fn a_run_that_fails_still_has_its_best_creature() {
    let data = TempDir::new().unwrap();
    let evolution = started(data.path(), r#"{"iterations": 1000000}"#);
    while generations(&evolution.next(LONG, None).0).is_empty() {}
    std::fs::remove_dir_all(data.path()).unwrap();
    std::fs::write(data.path(), "").unwrap();
    let (_, ended) = read(&evolution);
    let failure = ended.result.unwrap_err();
    assert!(matches!(&failure, Failure::Error(Error::Data { .. })), "{failure:?}");
    assert!(ended.best.is_some());
    std::fs::remove_file(data.path()).unwrap();
}

#[test]
fn what_was_changed_in_the_options_is_told() {
    let data = TempDir::new().unwrap();
    let cap = r#"{"maxMemoryMB": 100, "estimatedMemoryPerWorkerMB": 60}"#;
    let more = format!(r#"{{"threads": 4, "workerThreadCap": {cap}}}"#);
    let evolution = started(data.path(), &more);
    let [warning] = evolution.warnings() else {
        panic!("{:?}", evolution.warnings())
    };
    assert!(warning.contains("capped from 4 to 1"), "{warning}");
    read(&evolution);
}

#[test]
fn a_run_that_cannot_go_well_does_not_start() {
    let data = TempDir::new().unwrap();
    let refusal = |more| refusal(data.path(), more);
    let is_option = |error| matches!(error, Error::Option { .. });
    assert!(is_option(refusal(r#"{"populationSize": "many"}"#)));

    let weights = refusal(r#"{"outputWeights": [1, 1, 1], "costName": "MSE"}"#);
    assert!(weights.to_string().starts_with("outputWeights: "), "{weights}");
    assert!(is_option(weights));

    let trained = refusal(r#"{"trainPerGen": 2, "costName": "HINGE"}"#);
    let Error::Training(message) = trained else {
        panic!("{trained:?}")
    };
    assert!(message.starts_with("trainPerGen is 2, "), "{message}");
    assert!(message.contains("set trainPerGen: 0"), "{message}");

    let (setup, first) = asked(data.path(), "{}");
    let data = data.path().join("nowhere");
    let missing = Evolution::start(Setup { data, ..setup }, first, Vec::new());
    assert!(matches!(missing.unwrap_err(), Error::Data { .. }));
}

#[test]
fn only_a_run_that_trains_needs_a_cost_that_the_trainer_knows() {
    assert_eq!(training_refusal(0, "HINGE"), None);
    assert_eq!(training_refusal(3, "MSE"), None);
    assert!(training_refusal(3, "HINGE").is_some());
}
