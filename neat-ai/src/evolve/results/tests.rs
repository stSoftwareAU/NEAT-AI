use std::path::Path;
use std::time::Duration;

use neat_core::js_json::JsonValue;

use super::*;
use crate::colour::Colours;
use crate::discovery::scoring::Score;
use crate::evolve::events::Note;
use crate::evolve::member::tests::small;
use crate::evolve::recorded::{get, number, text};

fn list<'a>(from: &'a JsonValue, name: &str) -> &'a [JsonValue] {
    get(from, name).as_array().unwrap()
}

fn creature(from: &JsonValue, name: &str) -> Option<Creature> {
    let creature = from.as_object().unwrap().get(name)?.to_string();
    Some(Creature::from_json(&creature).unwrap())
}

fn trained(from: &JsonValue) -> Trained {
    Trained {
        id: text(from, "id").to_owned(),
        error: get(from, "error").as_number().unwrap_or(f64::NAN),
        ms: number(from, "durationMs"),
        creature: creature(from, "creature").unwrap(),
        backtracked: creature(from, "backtracked"),
        forward: creature(from, "forward"),
        compact: creature(from, "compact"),
    }
}

/// The recorded names of the outcomes are those of the work itself. A run gives
/// them its own.
fn found(from: &JsonValue) -> Found {
    let creature = creature(from, "improvedCreature");
    let given = |name: &str| from.as_object().unwrap().get(name);
    let ended = given("analysisOutcome").and_then(JsonValue::as_str);
    let outcome = if given("heapAbortedAtExtensionBoundary").is_some() {
        Discovered::HeapCriticalSkip
    } else if creature.is_some() {
        Discovered::Improved
    } else if ended.is_some_and(|ended| ended != "completed") {
        Discovered::AnalysisIncomplete
    } else {
        Discovered::NoChange
    };
    Found {
        id: text(from, "id").to_owned(),
        outcome,
        candidates: 0,
        ms: number(from, "durationMs"),
        creature,
    }
}

/// A replay in which `creature` was better. One without a `key` was made of two
/// changes together.
fn replayed(key: Option<&str>, creature: Option<Creature>) -> replay::Outcome {
    let entry = |key: &str| {
        let entry = format!(r#"{{"key":"{key}","changeType":"add-synapses"}}"#);
        JsonValue::parse(&entry)
            .unwrap()
            .as_object()
            .unwrap()
            .clone()
    };
    let entries = key.map_or_else(|| vec![entry("a"), entry("b")], |key| vec![entry(key)]);
    let score = |error: f64| Score {
        error,
        score: 1.0 - error,
    };
    let tried = creature.map(|creature| Tried {
        entries,
        creature,
        score: score(0.1),
    });
    replay::Outcome {
        original: Some(score(0.5)),
        tried: tried.into_iter().collect(),
        ..replay::Outcome::default()
    }
}

fn exported(creature: &Creature) -> JsonValue {
    JsonValue::parse(&creature.to_json().unwrap()).unwrap()
}

#[test]
fn results_join_as_they_did_in_typescript() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test/fixtures/evolution/completed-results/cases.json");
    let cases = JsonValue::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    for case in list(&cases, "cases") {
        let name = text(case, "name");
        let replays = list(case, "replay").iter().map(|from| {
            let key = from.as_object().unwrap().get("key");
            replayed(key.and_then(JsonValue::as_str), creature(from, "creature"))
        });
        let results = Results {
            trained: list(case, "training").iter().map(trained).collect(),
            found: list(case, "discovery").iter().map(found).collect(),
            replayed: replays.collect(),
        };
        let champion = Member::new(creature(case, "fittest").unwrap());
        let notes = Notes::default();
        let merged = results.merge(&champion, &notes);

        let expected = get(case, "expected");
        if expected.as_object().unwrap().get("refused").is_some() {
            let message = merged.unwrap_err().to_string();
            assert!(message.contains("invalid creature"), "{name}: {message}");
            continue;
        }
        let merged = merged.unwrap();
        let creatures = merged.creatures.iter().map(|one| exported(one.creature()));
        let wanted = list(expected, "creatures").iter();
        let wanted = wanted.map(|one| exported(&Creature::from_json(&one.to_string()).unwrap()));
        assert_eq!(
            creatures.collect::<Vec<_>>(),
            wanted.collect::<Vec<_>>(),
            "{name}"
        );

        let trainings = list(expected, "training").iter();
        let trainings =
            trainings.map(|one| (text(one, "id").to_owned(), number(one, "durationMs")));
        assert_eq!(merged.trainings, trainings.collect::<Vec<_>>(), "{name}");
        let names = |of: &str| {
            let names = list(expected, of)
                .iter()
                .map(|one| one.as_str().unwrap().to_owned());
            names.collect::<Vec<_>>()
        };
        assert_eq!(merged.discoveries, names("discoveryIDs"), "{name}");
        assert_eq!(merged.replays, names("replayKeys"), "{name}");

        let events = notes
            .read(Duration::ZERO)
            .into_iter()
            .filter_map(|note| match note {
                Note::Event(event) => Some(event.what),
                Note::Line(_) | Note::Ask(_) => None,
            });
        let events = events.map(|what| {
            let what = serde_json::to_string(&what).unwrap();
            let what = JsonValue::parse(&what).unwrap();
            (
                text(&what, "outcome").to_owned(),
                number(&what, "elapsedMs"),
            )
        });
        let wanted = list(expected, "discoveryEvents").iter();
        let wanted = wanted.map(|one| (text(one, "outcome").to_owned(), number(one, "elapsedMs")));
        assert_eq!(
            events.collect::<Vec<_>>(),
            wanted.collect::<Vec<_>>(),
            "{name}"
        );
    }
}

/// What a run says when these replays join.
fn said(verbose: bool, replayed: replay::Outcome) -> Vec<String> {
    let notes = Notes::new(verbose, Colours(false));
    let results = Results {
        replayed: vec![replayed],
        ..Results::default()
    };
    results.merge(&Member::new(small(1.0)), &notes).unwrap();
    let notes = notes.read(Duration::ZERO).into_iter();
    notes
        .map(|note| match note {
            Note::Line(line) => line.text,
            other => panic!("{other:?}"),
        })
        .collect()
}

#[test]
fn a_replay_is_summed_up() {
    let mut empty = replayed(None, None);
    empty.archived = 2;
    empty.already_applied = 3;
    empty.not_applicable = 4;
    empty.timed_out = true;
    assert_eq!(
        said(true, empty),
        [
            "[Neat] Discovery replay: no improvement found (evaluated: 0, pruned: 2, \
             already-applied: 3, not-applicable: 4, (timed out))"
        ]
    );
    let better = || replayed(Some("synapse"), Some(small(2.0)));
    let improved = "[Neat] Discovery replay: add-synapses improved score by 0.400000 \
                    (evaluated: 1, singles: 1)";
    assert_eq!(said(false, better()), [improved]);
    let uuid = Member::new(small(2.0)).uuid()[..8].to_owned();
    assert_eq!(
        said(true, better()),
        [
            improved,
            "[Neat] Successful replay candidates:",
            "  - [single] add-synapses: synapse (+0.400000)",
            &format!(
                "[Neat] Added replayed creature {uuid} to population (score improvement: 0.4000)"
            ),
        ]
    );
}
