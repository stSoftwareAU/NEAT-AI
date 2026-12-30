use std::sync::Arc;
use std::time::Duration;

use neat_core::JsonValue;
use tempfile::TempDir;

use super::*;
use crate::colour::Colours;
use crate::evolve::events::{Note, Notes};
use crate::evolve::recorded::{self, Recorded, differences, get, text};

/// A run with the population that was recorded.
fn started(folder: &TempDir) -> State {
    let (given, first) = recorded::given(folder.path());
    let notes = Arc::new(Notes::new(false, Colours(false)));
    let mut run = State::new(given, notes).unwrap();
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    run
}

fn parsed(value: &impl serde::Serialize) -> JsonValue {
    JsonValue::parse(&serde_json::to_string(value).unwrap()).unwrap()
}

/// The creature as JSON. The order of the weights in its memetic record means
/// nothing, so they are sorted.
fn written(creature: &Creature) -> JsonValue {
    let mut creature = creature.clone();
    if let Some(record) = creature.memetic() {
        let mut record = record.clone();
        let mut weights = get(&JsonValue::Object(record.clone()), "weights")
            .as_array()
            .unwrap()
            .to_vec();
        weights.sort_by_key(ToString::to_string);
        record.insert("weights", JsonValue::Array(weights));
        creature.set_memetic(record).unwrap();
    }
    JsonValue::parse(&creature.to_json().unwrap()).unwrap()
}

#[test]
fn the_first_generation_is_the_recorded_one() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let recorded = Recorded::read();
    let step = run.step(&|| true).unwrap().unwrap();

    let events = run.notes.read(Duration::ZERO).into_iter();
    let events: Vec<_> = events
        .filter_map(|note| match note {
            Note::Event(event) => Some(event.what),
            Note::Line(_) | Note::Ask(_) => None,
        })
        .collect();
    let [
        Happening::SpeciesAdjusted {
            species_summary, ..
        },
    ] = &events[..]
    else {
        panic!("{events:?}");
    };
    let expected = recorded.list("species");
    assert_eq!(species_summary.len(), expected.len());
    for (species, expected) in species_summary.iter().zip(expected) {
        let mut expected = expected.as_object().unwrap().clone();
        expected.remove("creatures");
        let found = differences(&parsed(species), &JsonValue::Object(expected));
        assert_eq!(found, Vec::<String>::new());
    }

    let champion = get(&recorded.expected, "champion");
    assert_eq!(step.fittest.uuid(), text(champion, "uuid"));

    let expected = recorded.list("nextPopulation");
    let uuids: Vec<_> = run.members.iter().map(Member::uuid).collect();
    let recorded: Vec<_> = expected.iter().map(|one| text(one, "uuid")).collect();
    assert_eq!(uuids, recorded);
    for (place, (member, expected)) in run.members.iter().zip(expected).enumerate() {
        let expected = Creature::from_json(&get(expected, "creature").to_string()).unwrap();
        let found = differences(&written(member.creature()), &written(&expected));
        assert_eq!(found, Vec::<String>::new(), "creature {place}");
    }
}

fn uuids(run: &State) -> Vec<String> {
    let members = run.members.iter();
    members.map(|member| member.uuid().to_owned()).collect()
}

/// What the run has said, as text.
fn said(run: &State) -> String {
    let mut text = String::new();
    for note in run.notes.read(Duration::ZERO) {
        if let Note::Line(line) = note {
            text += &line.text;
            text.push('\n');
        }
    }
    text
}

#[test]
fn a_run_gets_better_and_keeps_its_size() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let mut scores = Vec::new();
    for generation in 1..=8 {
        let step = run.step(&|| true).unwrap().unwrap();
        assert_eq!(run.generation, generation);
        assert!(run.members.len() <= 20, "{}", run.members.len());
        let unique: std::collections::BTreeSet<_> = uuids(&run).into_iter().collect();
        assert_eq!(unique.len(), run.members.len());
        assert!(step.average < step.fittest.rank());
        scores.push(step.fittest.rank());
    }
    assert!(scores.is_sorted(), "{scores:?}");
    assert!(scores[0] < scores[7], "{scores:?}");
}

#[test]
fn a_generation_that_is_given_up_changes_nothing() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    run.step(&|| true).unwrap().unwrap();
    let before = uuids(&run);
    let best = run.fittest.clone().unwrap();
    said(&run);
    assert!(run.step(&|| false).unwrap().is_none());
    assert_eq!(uuids(&run), before);
    assert_eq!(run.fittest.as_ref().unwrap().uuid(), best.uuid());
    assert!(said(&run).contains("Generation 2 abandoned past the hard deadline while fitness"));
}

#[test]
fn a_generation_given_up_late_keeps_the_creatures_and_their_scores() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    // The more often it is asked before it is told to stop, the later that comes.
    for asked in [5, 20, 60, 120, 200] {
        let mut before = uuids(&run);
        let left = std::cell::Cell::new(asked);
        let go_on = || {
            left.set(left.get() - 1);
            left.get() > 0
        };
        let step = run.step(&go_on).unwrap();
        if step.is_some() {
            continue;
        }
        let mut after = uuids(&run);
        before.sort();
        after.sort();
        assert_eq!(after, before, "asked {asked} times");
        assert!(said(&run).contains("abandoned past the hard deadline"));
        // The run could go on from here.
        assert!(run.step(&|| true).unwrap().is_some());
    }
}

#[test]
fn a_piece_of_dna_joins_the_population_once() {
    let folder = TempDir::new().unwrap();
    let mut run = started(&folder);
    let dna = |text: &str| crispr::Dna::read(&crate::options::Value::from_json(&parse(text)));
    let good = r#"{"id": "more", "mode": "insert", "neurons": [
        {"type": "hidden", "id": 7, "uuid": "more-hidden", "bias": 0.5, "squash": "TANH"}
    ], "synapses": [
        {"fromUUID": "input-0", "toUUID": "more-hidden", "weight": 0.25},
        {"fromUUID": "more-hidden", "toUUID": "output-0", "weight": 0.5}
    ]}"#;
    run.dna = vec![
        super::super::state::Piece {
            name: "broken".to_owned(),
            dna: dna(r#"{"id": "broken", "mode": "sideways", "synapses": []}"#),
        },
        super::super::state::Piece {
            name: "more".to_owned(),
            dna: dna(good),
        },
    ];
    run.step(&|| true).unwrap().unwrap();
    let said = said(&run);
    assert!(said.contains("CRISPR 'broken' skipped ("), "{said}");
    let last = run.members.last().unwrap();
    assert!(
        last.tag("CRISPR-DNA")
            .is_some_and(|dna| dna.contains("more")),
        "{said}"
    );
}

fn parse(text: &str) -> JsonValue {
    JsonValue::parse(text).unwrap()
}
