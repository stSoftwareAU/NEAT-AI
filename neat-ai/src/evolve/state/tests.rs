use std::cell::Cell;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use neat_core::SynapseType;
use tempfile::TempDir;

use super::*;
use crate::colour::Colours;
use crate::evolve::events::Note;
use crate::evolve::recorded::{self, Recorded, get, text};

fn started(folder: &TempDir) -> (State, Creature) {
    let (given, first) = recorded::given(folder.path());
    let notes = Arc::new(Notes::new(false, Colours(false)));
    (State::new(given, notes).unwrap(), first)
}

#[test]
fn a_run_starts_out_with_the_recorded_population() {
    let folder = TempDir::new().unwrap();
    let (mut run, first) = started(&folder);
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    let recorded = Recorded::read();
    let expected = recorded.list("population");
    assert_eq!(run.members.len(), expected.len());
    for (place, (member, expected)) in run.members.iter().zip(expected).enumerate() {
        assert_eq!(member.uuid(), text(expected, "uuid"), "creature {place}");
        let expected = get(expected, "creature").to_string();
        let expected = Creature::from_json(&expected).unwrap();
        assert_eq!(
            member.creature().to_json().unwrap(),
            expected.to_json().unwrap(),
            "creature {place}"
        );
    }
}

/// What the run has said, as text.
fn said(run: &State) -> String {
    let notes = run.notes.read(Duration::ZERO).into_iter();
    let lines = notes.filter_map(|note| match note {
        Note::Line(line) => Some(line.text + "\n"),
        Note::Event(_) | Note::Ask(_) => None,
    });
    lines.collect()
}

fn tagged(creature: &Creature, tags: &[(&str, &str)]) -> Creature {
    let mut creature = creature.clone();
    for (name, value) in tags {
        creature.tags_mut().set(name, value);
    }
    creature
}

#[test]
fn a_warm_up_goes_on_where_the_furthest_creature_was() {
    let at = |generation| [("currentGeneration", generation)];
    for (of_first, others, current, source) in [
        (None, vec!["10", "20"], 20.0, "population"),
        (Some("42"), vec!["7"], 42.0, "primary-seed"),
        (Some("42"), vec![], 42.0, "primary-seed"),
        (None, vec![], 0.0, "none"),
    ] {
        let folder = TempDir::new().unwrap();
        let (mut run, first) = started(&folder);
        let others = others.iter().map(|&generation| {
            let mut other = tagged(&first, &at(generation));
            other
                .set_bias("output-0", generation.parse().unwrap())
                .unwrap();
            other
        });
        let others = others.collect();
        let mut first = tagged(&first, &[("warmupGenerations", "1440")]);
        if let Some(generation) = of_first {
            first = tagged(&first, &at(generation));
        }
        assert!(run.populate(first, others, &|| true).unwrap());
        assert_eq!(run.warmup.current, current);
        let line = format!(
            "warm-up: resumed currentGeneration={current} / warmupGenerations=1440 \
             (lock active, source={source})\n"
        );
        assert_eq!(said(&run), line);
    }
}

#[test]
fn a_run_without_a_warm_up_starts_at_nothing() {
    let folder = TempDir::new().unwrap();
    let (mut run, first) = started(&folder);
    let others = vec![tagged(&first, &[("currentGeneration", "7")])];
    assert!(run.populate(first, others, &|| true).unwrap());
    assert_eq!(run.warmup, Warmup::default());
    assert_eq!(said(&run), "");
}

/// Whether the first creature still has its connection without weight.
fn has_zero_weight(run: &State) -> bool {
    let synapses = &run.members[0].creature().structure().synapses;
    synapses.iter().any(|synapse| synapse.weight == 0.0)
}

fn without_a_weight(first: &Creature) -> Creature {
    let mut first = first.clone();
    let synapse = first.structure().synapses[0].clone();
    let role = SynapseType::Standard;
    first
        .set_weight(&synapse.from_uuid, &synapse.to_uuid, role, 0.0)
        .unwrap();
    first
}

#[test]
fn connections_without_weight_are_dropped_at_the_start() {
    let folder = TempDir::new().unwrap();
    let (mut run, first) = started(&folder);
    let first = without_a_weight(&first);
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    assert!(!has_zero_weight(&run));
}

#[test]
fn connections_without_weight_stay_until_the_warm_up_ends() {
    let folder = TempDir::new().unwrap();
    let (mut run, first) = started(&folder);
    let first = tagged(&without_a_weight(&first), &[("warmupGenerations", "2")]);
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    assert!(has_zero_weight(&run));
    run.warmup.current = 2.0;
    run.drop_zero_weights().unwrap();
    assert!(has_zero_weight(&run));
    run.warmup.current = 3.0;
    run.drop_zero_weights().unwrap();
    assert!(!has_zero_weight(&run));
}

#[test]
fn a_population_is_full_and_has_each_creature_once() {
    let folder = TempDir::new().unwrap();
    let (mut run, first) = started(&folder);
    let mut other = first.clone();
    other.set_bias("output-0", 0.5).unwrap();
    let given = [Member::new(first.clone()), Member::new(other.clone())];
    let others = vec![other.clone(), other];
    assert!(run.populate(first, others, &|| true).unwrap());
    assert_eq!(run.members.len(), 20);
    let uuids: BTreeSet<_> = run.members.iter().map(Member::uuid).collect();
    assert_eq!(uuids.len(), 20);
    for member in &given {
        assert!(uuids.contains(member.uuid()));
    }
    for member in &run.members {
        let creature = member.creature();
        let structure = creature.structure();
        assert!(structure.forward_only);
        assert_eq!((structure.input, structure.output), (3, 2));
        Creature::from_json(&creature.to_json().unwrap()).unwrap();
    }
}

#[test]
fn a_run_that_is_told_to_stop_has_no_population() {
    // The later it is told, the further it had come.
    for asked in [0, 3, 10] {
        let folder = TempDir::new().unwrap();
        let (mut run, first) = started(&folder);
        let left = Cell::new(asked);
        let go_on = || left.replace(left.get() - 1) > 0;
        assert!(!run.populate(first, Vec::new(), &go_on).unwrap());
        assert_eq!(run.members.len(), 0);
    }
}
