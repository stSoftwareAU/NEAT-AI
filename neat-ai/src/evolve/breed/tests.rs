use std::collections::HashSet;

use neat_core::Creature;
use neat_core::creature::compile_creature;
use neat_core::creature_validate::ValidateOptions;
use serde_json::{Value, json};

use super::*;
use crate::colour::Colours;
use crate::evolve::mutate::{Mutator, Operators};
use crate::evolve::recorded::{Recorded, config};
use crate::evolve::stock::Stock;

fn stock() -> Stock {
    let mut stock = Stock::default();
    for member in Recorded::read().ranked() {
        stock.add(&member);
    }
    stock.measure().unwrap();
    stock
}

fn breed(threads: usize, go_on: &dyn Fn() -> bool) -> Option<Brood> {
    let config = config(r#"{"populationSize":20}"#);
    let numbers = Numbers::new(Some(5));
    let notes = Notes::new(false, Colours(false));
    let breeder = Breeder::new(&config, &numbers, threads, &notes).unwrap();
    breeder.breed(&stock(), 12, &[], go_on).unwrap()
}

#[test]
fn the_same_children_whatever_the_threads() {
    let uuids = |brood: &Brood| -> Vec<String> {
        let children = brood.children.iter();
        children.map(|child| child.uuid().to_owned()).collect()
    };
    let one = breed(1, &|| true).unwrap();
    let four = breed(4, &|| true).unwrap();
    assert_eq!(uuids(&one), uuids(&four));
    assert_eq!(one.children.len(), 12);
    let known: Vec<_> = stock()
        .members()
        .iter()
        .map(|one| one.uuid().to_owned())
        .collect();
    assert!(uuids(&one).iter().any(|uuid| !known.contains(uuid)));
    for child in &one.children {
        assert!(child.creature().validate(&Default::default()).is_ok());
        assert_eq!(child.score(), None);
        assert!(one.parents[&child.id()].is_finite());
    }
}

#[test]
fn a_run_that_is_over_breeds_nothing_more() {
    assert!(breed(2, &|| false).is_none());
}

#[test]
fn one_child_has_parents_of_a_species_or_from_anywhere() {
    let config = config(r#"{"populationSize":20,"globalBreedingRate":0}"#);
    let numbers = Numbers::new(Some(5));
    let notes = Notes::new(false, Colours(false));
    let breeder = Breeder::new(&config, &numbers, 1, &notes).unwrap();
    let (stock, mut uuids) = (stock(), Numbers::uuids(Some(1)));
    for anywhere in [false, true] {
        // Some parents have no child.
        let mut tries = (0..20).map(|_| breeder.breed_one(&stock, anywhere, &mut uuids));
        let child = tries.find_map(Result::unwrap).unwrap();
        assert!(child.creature().validate(&Default::default()).is_ok());
    }
    assert!(notes.read(std::time::Duration::ZERO).is_empty());
}

/// Two creatures that trained in different runs. They have no hidden neuron in common.
fn strangers() -> [Member; 2] {
    [
        include_str!("../../../../test/data/grq-25-1-sample.json"),
        include_str!("../../../../test/data/europa-sample.json"),
    ]
    .map(|text| Member::new(Creature::from_json(text).unwrap()))
}

/// Fails unless the creature runs forwards, can be saved and read, and has an answer.
fn assert_works(member: &Member) {
    let forwards = ValidateOptions {
        forward_only: true,
        ..ValidateOptions::default()
    };
    let creature = member.creature();
    let text = creature.to_json().unwrap();
    assert!(creature.validate(&forwards).is_ok(), "{text}");
    let read = Creature::from_json(&text).unwrap();
    assert_eq!(read.to_json().unwrap(), text);
    let structure = creature.structure();
    let mut network = compile_creature(structure).unwrap();
    let answers = network.activate(&vec![0.5; structure.input], structure.output);
    assert_eq!(answers.len(), structure.output);
    assert!(answers.iter().all(|answer| answer.is_finite()), "{text}");
}

/// The UUIDs of the hidden neurons.
fn hidden(member: &Member) -> HashSet<String> {
    let neurons = member.creature().structure().neurons.iter();
    neurons
        .filter(|neuron| neuron.neuron_type == "hidden")
        .map(|neuron| neuron.uuid.clone())
        .collect()
}

#[test]
fn strangers_have_children_that_are_no_copies() {
    let config =
        config(r#"{"geneticCompatibilityThreshold":0.3,"interSpeciesCrossoverThreshold":0.1}"#);
    let (numbers, notes) = (Numbers::new(Some(7)), Notes::new(false, Colours(false)));
    let breeder = Breeder::new(&config, &numbers, 1, &notes).unwrap();
    let [first, second] = strangers();
    for (mother, father) in [(&first, &second), (&second, &first)] {
        let before = [mother, father].map(|parent| parent.creature().to_json().unwrap());
        let parents: HashSet<_> = hidden(mother).union(&hidden(father)).cloned().collect();
        let (mut children, mut with_a_fathers_neuron) = (HashSet::new(), 0);
        for _ in 0..30 {
            let mut minted = 0;
            let mut new_uuid = || {
                minted += 1;
                format!("new-{minted}")
            };
            let random = &mut || numbers.next();
            let child = breeder.child(mother, father, random, &mut new_uuid);
            let Some(child) = child.unwrap() else {
                continue;
            };
            assert_works(&child);
            for uuid in hidden(&child) {
                let is_known = parents.contains(&uuid) || uuid.starts_with("new-");
                assert!(is_known, "a neuron {uuid} that no parent has");
            }
            let of_the_mother = hidden(mother);
            let differs = |uuid: &String| !of_the_mother.contains(uuid);
            with_a_fathers_neuron += usize::from(hidden(&child).iter().any(differs));
            assert_ne!(child.uuid(), mother.uuid());
            assert_ne!(child.uuid(), father.uuid());
            children.insert(child.uuid().to_owned());
        }
        assert!(children.len() > 5, "only {} children", children.len());
        assert!(with_a_fathers_neuron > 0);
        let after = [mother, father].map(|parent| parent.creature().to_json().unwrap());
        assert_eq!(after, before);
    }
}

/// A creature with so many inputs, one hidden neuron and one output, and a score.
fn with_inputs(inputs: usize) -> Member {
    let mut synapses: Vec<Value> = (0..inputs)
        .map(|place| {
            json!({"fromUUID": format!("input-{place}"), "toUUID": "hidden", "weight": 0.5})
        })
        .collect();
    synapses.push(json!({"fromUUID": "hidden", "toUUID": "output-0", "weight": 0.5}));
    let creature = json!({
        "input": inputs,
        "output": 1,
        "forwardOnly": true,
        "neurons": [
            {"type": "hidden", "uuid": "hidden", "bias": 0.1, "squash": "TANH"},
            {"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}
        ],
        "synapses": synapses
    });
    let mut member = Member::new(Creature::from_json(&creature.to_string()).unwrap());
    member.set_score(0.5, 0.5);
    member
}

#[test]
fn parents_that_do_not_fit_together_end_the_run_or_have_a_copy() {
    let mut stock = Stock::default();
    stock.add(&with_inputs(1));
    stock.add(&with_inputs(2));
    stock.measure().unwrap();
    for is_tolerated in [true, false] {
        let options = json!({"tolerateCorruptParents": is_tolerated, "globalBreedingRate": 1});
        let config = config(&options.to_string());
        let (numbers, notes) = (Numbers::new(Some(5)), Notes::new(false, Colours(false)));
        let breeder = Breeder::new(&config, &numbers, 1, &notes).unwrap();
        let brood = breeder.breed(&stock, 1, &[], &|| true);
        if is_tolerated {
            let child = &brood.unwrap().unwrap().children[0];
            let is_a_copy = |member: &Member| member.uuid() == child.uuid();
            assert!(stock.members().iter().any(is_a_copy));
            assert_eq!(notes.read(std::time::Duration::ZERO).len(), 1);
        } else {
            let cause = brood.unwrap_err().to_string();
            for member in stock.members() {
                assert!(cause.contains(member.uuid()), "{cause}");
            }
        }
    }
}

/// Seven inputs and three outputs is what an example game had when its creatures could
/// not be compiled (#2668).
#[test]
fn creatures_that_change_and_breed_can_always_be_compiled() {
    let config = config(r#"{"mutationRate":1,"mutationAmount":3}"#);
    let (numbers, notes) = (Numbers::new(Some(2668)), Notes::new(false, Colours(false)));
    let breeder = Breeder::new(&config, &numbers, 1, &notes).unwrap();
    let mut mutator = Mutator::new(&Operators::usual(), &config, &numbers);
    let output = |place| json!({"type": "output", "uuid": format!("output-{place}"), "bias": 0, "squash": "TANH"});
    let synapse = |place| {
        json!({
            "fromUUID": format!("input-{place}"),
            "toUUID": format!("output-{}", place % 3),
            "weight": 0.5
        })
    };
    let start = json!({
        "input": 7,
        "output": 3,
        "forwardOnly": true,
        "neurons": (0..3).map(output).collect::<Vec<_>>(),
        "synapses": (0..7).map(synapse).collect::<Vec<_>>()
    });
    let start = Member::new(Creature::from_json(&start.to_string()).unwrap());
    let mut members = [start.copy(), start.copy(), start.copy(), start];
    let (mut children, mut largest, mut new_uuids) = (0, 0, Numbers::uuids(Some(2668)));
    for turn in 0..100 {
        mutator.mutate(&mut members, &notes, &|| true).unwrap();
        members.iter().for_each(assert_works);
        let (mother, father) = (&members[turn % 4], &members[(turn + 1) % 4]);
        let random = &mut || numbers.next();
        let child = breeder.child(mother, father, random, &mut new_uuids);
        if let Some(child) = child.unwrap() {
            assert_works(&child);
            largest = largest.max(hidden(&child).len());
            children += 1;
            members[(turn + 2) % 4] = child;
        }
    }
    assert!(children > 50, "only {children} children");
    assert!(
        largest > 3,
        "no child has more than {largest} hidden neurons"
    );
}
