use std::fs;
use std::path::Path;
use std::sync::Arc;

use neat_core::{Creature, JsonValue};
use tempfile::TempDir;

use super::*;
use crate::evolve::corpus::Corpus;
use crate::evolve::heavy::tests::means;
use crate::evolve::member::tests::small;
use crate::evolve::recorded::config;
use crate::options::Environment;

/// Options with a cache of successes in `folder`, and `more` of them.
fn options(folder: &Path, more: &str) -> String {
    let folder = folder.display();
    format!(
        r#"{{"costName":"MSE","discoveryCacheDir":"{folder}",
        "discoverySuccessCacheDir":"{folder}/successes"{more}}}"#
    )
}

fn now() -> f64 {
    system_epoch_ms() as f64
}

/// The minutes that a replay gets, or none when there is to be none.
fn minutes(more: &str, minutes: Option<f64>, hard_deadline: Option<f64>) -> Option<Option<f64>> {
    let folder = TempDir::new().unwrap();
    let options = options(folder.path(), more);
    let means = means(&folder, &options, Environment::default());
    let source = Member::new(small(1.0));
    let order = means.replay_of(&source, minutes, hard_deadline, || Some(1))?;
    assert_eq!(order.cache, folder.path().join("successes"));
    assert_eq!(order.seed, Some(1));
    Some(order.minutes)
}

#[test]
fn a_replay_gets_the_time_that_is_left() {
    // At most five minutes, unless the options say.
    assert_eq!(minutes("", None, None), Some(Some(5.0)));
    assert_eq!(minutes("", Some(30.0), None), Some(Some(5.0)));
    assert_eq!(minutes("", Some(3.0), None), Some(Some(3.0)));
    let ten = r#","discoveryReplayTimeoutMinutes":10"#;
    assert_eq!(minutes(ten, Some(30.0), None), Some(Some(10.0)));
    let endless = r#","discoveryReplayTimeoutMinutes":0"#;
    assert_eq!(minutes(endless, Some(30.0), None), Some(Some(30.0)));
    assert_eq!(minutes(endless, None, None), Some(None));
}

#[test]
fn there_is_no_replay_without_the_time_for_one() {
    assert_eq!(minutes("", Some(0.9), None), None);
    assert_eq!(minutes("", Some(1.0), None), Some(Some(1.0)));
    let least = r#","discoveryReplayMinTimeMinutes":3"#;
    assert_eq!(minutes(least, Some(2.0), None), None);
    assert_eq!(minutes(least, Some(3.0), None), Some(Some(3.0)));
    assert_eq!(minutes("", None, Some(now() - 1.0)), None);
    assert!(minutes("", None, Some(now() + 60_000.0)).is_some());
}

#[test]
fn there_is_no_replay_without_a_cache() {
    let folder = TempDir::new().unwrap();
    let source = Member::new(small(1.0));
    let whole = r#"{"discoverySuccessCacheDir":"successes"}"#;
    for options in ["{}", whole] {
        let means = means(&folder, options, Environment::default());
        let drawn = || panic!("a seed was drawn for nothing");
        assert!(means.replay_of(&source, None, None, drawn).is_none());
    }
}

/// A creature that has something in the cache, which goes into `folder` with data to
/// score on.
fn remembered(folder: &Path) -> (Member, Arc<Corpus>) {
    let cases = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/discovery/replay/replays.jsonl"
    );
    let cases = fs::read_to_string(cases).unwrap();
    let case = JsonValue::parse(cases.lines().next().unwrap()).unwrap();
    let case = case.as_object().unwrap();
    for (name, entry) in case.get("files").unwrap().as_object().unwrap().iter() {
        let file = folder.join("successes").join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, entry.to_string()).unwrap();
    }
    let data = folder.join("data");
    fs::create_dir(&data).unwrap();
    let values = (0..64_u8).flat_map(|at| {
        let input = [1.0, 2.0, 3.0, 4.0].map(|by| (f32::from(at) * by).sin());
        input.into_iter().chain([input[0] - input[2]])
    });
    let bytes: Vec<u8> = values.flat_map(f32::to_le_bytes).collect();
    fs::write(data.join("0.bin"), bytes).unwrap();
    let creature = case.get("creature").unwrap().to_string();
    (
        Member::new(Creature::from_json(&creature).unwrap()),
        Arc::new(Corpus::open(&data, 4, 1).unwrap()),
    )
}

#[test]
fn a_replay_scores_what_helped_before() {
    let folder = TempDir::new().unwrap();
    let (source, corpus) = remembered(folder.path());
    let data = TempDir::new().unwrap();
    let options = options(folder.path(), r#","discoveryReplayVerifyScores":true"#);
    let means = Means {
        corpus: Some(corpus),
        ..means(&data, &options, Environment::default())
    };
    let order = means.replay_of(&source, Some(5.0), None, || Some(1));
    let control = Control::default();
    let outcome = means
        .replay(means.corpus.as_ref().unwrap(), &order.unwrap(), &control)
        .unwrap();
    assert!(!outcome.tried.is_empty());
    assert!(!outcome.timed_out);
    let original = outcome.original.expect("a score to compare with");
    assert!(original.error > 0.0 && original.score < 0.0, "{original:?}");
}

#[test]
fn a_replay_ends_at_its_deadline() {
    let folder = TempDir::new().unwrap();
    let (source, corpus) = remembered(folder.path());
    let data = TempDir::new().unwrap();
    let mut means = means(&data, "{}", Environment::default());
    means.corpus = Some(corpus);
    means.config = Arc::new(config(&options(folder.path(), "")));
    let order = means.replay_of(&source, None, None, || None).unwrap();
    let order = Order {
        hard_deadline: Some(now() - 1.0),
        ..order
    };
    let outcome = means
        .replay(means.corpus.as_ref().unwrap(), &order, &Control::default())
        .unwrap();
    assert!(outcome.timed_out);
}
