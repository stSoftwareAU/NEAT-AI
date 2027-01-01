//! What a tuning promises, whatever the creatures and the numbers.

use neat_core::creature_validate::ValidateOptions;
use neat_core::{Creature, JsonObject, JsonValue};

use super::{Scored, StepSize, Tuner};
use crate::discovery::log::Log;
use crate::random::Numbers;

fn creature(json: &str) -> Creature {
    Creature::from_json(json).expect("a valid creature")
}

/// `count` candidates from `fittest`, tuned beside `previous`.
fn tuned(fittest: (&Creature, f64), previous: (&Creature, f64), count: usize) -> Vec<Creature> {
    let scored = |(creature, score): (&Creature, f64)| Scored {
        creature: creature.clone(),
        score,
    };
    let numbers = Numbers::new(Some(4099));
    let mut tuner = Tuner::new(scored(fittest), false, StepSize::default());
    let previous = scored(previous);
    let mut random = || numbers.next();
    let mut log = Log::default();
    let found = tuner.improve(&previous, count, false, &mut random, &|| false, &mut log);
    assert!(log.lines.is_empty(), "no candidate was refused");
    found.expect("tuning works")
}

/// Two inputs and an output with this bias, whose first weight is this.
fn small(bias: f64, weight: f64) -> Creature {
    creature(&format!(
        r#"{{"input": 2, "output": 1,
            "neurons": [
                {{"type": "output", "uuid": "output-0", "squash": "BIPOLAR_SIGMOID", "bias": {bias}}}
            ],
            "synapses": [
                {{"fromUUID": "input-0", "toUUID": "output-0", "weight": {weight}}},
                {{"fromUUID": "input-1", "toUUID": "output-0", "weight": 0.96}}
            ]}}"#
    ))
}

fn bias(creature: &Creature, uuid: &str) -> f64 {
    let mut neurons = creature.structure().neurons.iter();
    neurons.find(|n| n.uuid == uuid).expect("the neuron").bias
}

fn weight(creature: &Creature, from: &str, to: &str) -> Option<f64> {
    let mut synapses = creature.structure().synapses.iter();
    let synapse = synapses.find(|s| s.from_uuid == from && s.to_uuid == to)?;
    Some(synapse.weight)
}

fn generation(record: &JsonObject) -> f64 {
    let generation = record.get("generation").and_then(JsonValue::as_number);
    generation.expect("a generation")
}

fn ancestors(creature: &Creature) -> Vec<f64> {
    let record = creature.memetic().expect("it remembers the change");
    let ancestors = record.get("ancestry").and_then(JsonValue::as_array);
    let ancestors = ancestors.unwrap_or_default().iter();
    ancestors
        .map(|ancestor| generation(ancestor.as_object().expect("a record")))
        .collect()
}

#[test]
fn there_are_as_many_candidates_as_asked_for() {
    let (previous, fittest) = (small(-0.49, 0.99), small(0.001, 0.011));
    for count in [10, 7, 4, 3] {
        let found = tuned((&fittest, -0.4), (&previous, -0.5), count);
        assert_eq!(found.len(), count);
    }
}

#[test]
fn a_score_of_0_counts_and_nothing_comes_of_equal_ones() {
    let (previous, fittest) = (small(0.5, 0.9), small(0.6, 0.9));
    let found = |score, before| tuned((&fittest, score), (&previous, before), 5).len();
    assert!(found(0.0, -0.5) > 0);
    assert!(found(-0.0, -0.5) > 0);
    assert_eq!(found(0.0, 0.0), 0);
    assert_eq!(found(0.0, -0.0), 0);
    assert_eq!(found(f64::NAN, -0.5), 0);
    assert_eq!(found(-0.5, f64::NEG_INFINITY), 0);
}

#[test]
fn weights_are_tuned_also_when_the_squash_has_changed() {
    let whole = |squash, weight| {
        creature(&format!(
            r#"{{"input": 1, "output": 1,
                "neurons": [
                    {{"type": "output", "uuid": "output-0", "squash": "{squash}", "bias": 0.25}}
                ],
                "synapses": [
                    {{"fromUUID": "input-0", "toUUID": "output-0", "weight": {weight}}}
                ]}}"#
        ))
    };
    let (previous, fittest) = (whole("IDENTITY", 1), whole("LOGISTIC", 2));
    let found = tuned((&fittest, -0.1), (&previous, -0.2), 3);
    assert!(!found.is_empty());
    for candidate in found {
        let output = &candidate.structure().neurons[0];
        assert_eq!(output.squash.as_deref(), Some("LOGISTIC"));
        assert_eq!(output.bias, 0.25);
        assert_ne!(weight(&candidate, "input-0", "output-0"), Some(2.0));
        // It remembers the weight that the other creature had, and nothing else.
        let record = candidate.memetic().expect("it remembers the change");
        let weights = record.get("weights").and_then(JsonValue::as_array);
        let [row] = weights.expect("weights") else {
            panic!("one weight has changed")
        };
        let row = row.as_object().expect("a row");
        assert_eq!(row.get("weight").and_then(JsonValue::as_number), Some(1.0));
    }
}

/// Neurons that are in both creatures, and one that only this one has.
fn with_one_of_its_own(own: &str, changed: f64) -> Creature {
    creature(&format!(
        r#"{{"input": 2, "output": 1,
            "neurons": [
                {{"type": "hidden", "uuid": "{own}", "squash": "IDENTITY", "bias": -0.5}},
                {{"type": "hidden", "uuid": "first", "squash": "LOGISTIC", "bias": 0.1}},
                {{"type": "hidden", "uuid": "second", "squash": "LOGISTIC", "bias": {changed}}},
                {{"type": "output", "uuid": "output-0", "squash": "BIPOLAR_SIGMOID", "bias": -0.49}}
            ],
            "synapses": [
                {{"fromUUID": "input-1", "toUUID": "{own}", "weight": -0.3}},
                {{"fromUUID": "input-0", "toUUID": "first", "weight": -0.67}},
                {{"fromUUID": "first", "toUUID": "second", "weight": -0.0123}},
                {{"fromUUID": "{own}", "toUUID": "output-0", "weight": 0.4}},
                {{"fromUUID": "second", "toUUID": "output-0", "weight": 0.96}}
            ]}}"#
    ))
}

#[test]
fn what_both_creatures_agree_on_stays() {
    let previous = with_one_of_its_own("theirs", 0.3);
    let fittest = with_one_of_its_own("mine", 0.32);
    let found = tuned((&fittest, -0.4), (&previous, -0.5), 10);
    assert!(!found.is_empty());
    for candidate in found {
        assert_eq!(bias(&candidate, "first"), 0.1);
        assert_eq!(bias(&candidate, "output-0"), -0.49);
        assert_ne!(bias(&candidate, "second"), 0.32);
        assert_eq!(weight(&candidate, "input-0", "first"), Some(-0.67));
        assert_eq!(weight(&candidate, "first", "second"), Some(-0.0123));
    }
}

#[test]
fn a_synapse_that_either_creature_has_is_in_every_candidate() {
    let whole = |from, weight| {
        creature(&format!(
            r#"{{"input": 2, "output": 2,
                "neurons": [
                    {{"type": "hidden", "uuid": "left", "squash": "TANH", "bias": 0.1}},
                    {{"type": "hidden", "uuid": "right", "squash": "LOGISTIC", "bias": 0.2}},
                    {{"type": "output", "uuid": "output-0", "squash": "IF", "bias": 0.4}},
                    {{"type": "output", "uuid": "output-1", "squash": "ReLU", "bias": -0.3}}
                ],
                "synapses": [
                    {{"fromUUID": "input-0", "toUUID": "left", "weight": -0.056}},
                    {{"fromUUID": "input-0", "toUUID": "right", "weight": -0.053}},
                    {{"fromUUID": "input-1", "toUUID": "output-0", "weight": 0.03, "type": "negative"}},
                    {{"fromUUID": "left", "toUUID": "output-0", "weight": -0.03, "type": "condition"}},
                    {{"fromUUID": "right", "toUUID": "output-0", "weight": -0.09, "type": "positive"}},
                    {{"fromUUID": "{from}", "toUUID": "output-1", "weight": {weight}}},
                    {{"fromUUID": "right", "toUUID": "output-1", "weight": 0.088}}
                ]}}"#
        ))
    };
    let (fittest, previous) = (whole("input-0", 0.1), whole("input-1", -0.1));
    let found = tuned((&fittest, -0.4), (&previous, -0.5), 3);
    assert_eq!(found.len(), 3);
    for candidate in found {
        assert!(weight(&candidate, "input-0", "output-1").is_some());
        assert!(weight(&candidate, "input-1", "output-1").is_some());
    }
}

#[test]
fn a_synapse_that_would_go_backward_is_left_out() {
    // The same two neurons, the other way round.
    let whole = |first, second| {
        creature(&format!(
            r#"{{"semanticVersion": "4.0.0", "forwardOnly": true, "input": 1, "output": 1,
                "neurons": [
                    {{"type": "hidden", "uuid": "{first}", "squash": "LOGISTIC", "bias": 0}},
                    {{"type": "hidden", "uuid": "{second}", "squash": "LOGISTIC", "bias": 0}},
                    {{"type": "output", "uuid": "output-0", "squash": "LOGISTIC", "bias": 0}}
                ],
                "synapses": [
                    {{"fromUUID": "input-0", "toUUID": "{first}", "weight": 1}},
                    {{"fromUUID": "{first}", "toUUID": "{second}", "weight": 1}},
                    {{"fromUUID": "{second}", "toUUID": "output-0", "weight": 1}}
                ]}}"#
        ))
    };
    let (fittest, previous) = (whole("left", "right"), whole("right", "left"));
    let found = tuned((&fittest, 10.0), (&previous, 9.0), 3);
    assert!(!found.is_empty());
    for candidate in found {
        assert_eq!(weight(&candidate, "right", "left"), None);
        // Reading it again checks that every synapse goes forward.
        creature(&candidate.to_json().expect("it can be written"));
    }
}

#[test]
fn a_constant_that_hears_again_is_listed_after_the_other_constants() {
    // Both constants feed the output. In the other creature the first is hidden.
    let whole = |first: &str, hears: &str| {
        creature(&format!(
            r#"{{"semanticVersion": "4.0.0", "forwardOnly": true, "input": 1, "output": 1,
                "neurons": [
                    {first},
                    {{"type": "hidden", "uuid": "middle", "squash": "TANH", "bias": 0.1}},
                    {{"type": "output", "uuid": "output-0", "squash": "LOGISTIC", "bias": 0}}
                ],
                "synapses": [
                    {hears}
                    {{"fromUUID": "input-0", "toUUID": "middle", "weight": 1}},
                    {{"fromUUID": "first", "toUUID": "output-0", "weight": 0.5}},
                    {{"fromUUID": "second", "toUUID": "output-0", "weight": 0.7}},
                    {{"fromUUID": "middle", "toUUID": "output-0", "weight": 1}}
                ]}}"#
        ))
    };
    let fittest = whole(
        r#"{"type": "constant", "uuid": "first", "bias": 1},
           {"type": "constant", "uuid": "second", "bias": 1}"#,
        "",
    );
    let previous = whole(
        r#"{"type": "constant", "uuid": "second", "bias": 1},
           {"type": "hidden", "uuid": "first", "squash": "TANH", "bias": 0.3}"#,
        r#"{"fromUUID": "input-0", "toUUID": "first", "weight": 0.9},"#,
    );
    let found = tuned((&fittest, -0.4), (&previous, -0.5), 10);
    let mut hearing = 0;
    for candidate in found {
        let refused = candidate.validate(&ValidateOptions::default()).err();
        assert!(refused.is_none(), "{refused:?}");
        hearing += usize::from(weight(&candidate, "input-0", "first").is_some());
    }
    assert!(hearing > 0, "a candidate hears it again");
}

/// A creature whose output has one synapse at most, and what it remembers.
fn bare(bias: f64, synapses: &str, memetic: &str) -> Creature {
    creature(&format!(
        r#"{{"semanticVersion": "4.0.0", "forwardOnly": true, "input": 2, "output": 1,
            "neurons": [
                {{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": {bias}}}
            ],
            "synapses": [{synapses}]{memetic}}}"#
    ))
}

#[test]
fn a_synapse_that_does_nothing_is_not_taken_over() {
    let previous = bare(
        0.0,
        r#"{"fromUUID": "input-0", "toUUID": "output-0", "weight": 0}"#,
        "",
    );
    let memetic = r#", "memetic": {"generation": 2, "score": 0.1, "biases": {}, "weights": []}"#;
    let found = tuned((&bare(0.25, "", memetic), 0.2), (&previous, 0.1), 4);
    assert!(!found.is_empty());
    for candidate in found {
        assert!(
            candidate
                .structure()
                .synapses
                .iter()
                .all(|s| s.weight != 0.0)
        );
        // It is one generation on, and what was remembered before is its past.
        let record = candidate.memetic().expect("it remembers the change");
        assert_eq!(generation(record), 3.0);
        assert_eq!(ancestors(&candidate), [2.0]);
    }
}

#[test]
fn a_candidate_remembers_nothing_of_a_synapse_it_lost() {
    let whole = |bias, memetic| {
        let synapses = r#"{"fromUUID": "input-0", "toUUID": "output-0", "weight": 0},
            {"fromUUID": "input-1", "toUUID": "output-0", "weight": 1}"#;
        bare(bias, synapses, memetic)
    };
    let fittest = whole(
        0.25,
        r#", "memetic": {"generation": 1, "score": 0.1, "biases": {}, "weights": [
            {"fromUUID": "input-0", "toUUID": "output-0", "weight": 0.75}]}"#,
    );
    let found = tuned((&fittest, 0.2), (&whole(0.0, ""), 0.1), 4);
    assert!(!found.is_empty());
    for candidate in found {
        let smaller = candidate.tags().get("approach") == Some("compact");
        assert_eq!(candidate.memetic().is_none(), smaller);
        let Some(record) = candidate.memetic() else {
            continue;
        };
        let rows = record.get("weights").and_then(JsonValue::as_array);
        for row in rows.unwrap_or_default() {
            let row = row.as_object().expect("a row");
            let end = |name| row.get(name).and_then(JsonValue::as_str).expect("a name");
            assert!(weight(&candidate, end("fromUUID"), end("toUUID")).is_some());
        }
    }
}

#[test]
fn every_tuning_is_a_generation_on_and_three_are_remembered() {
    let mut previous = small(-0.49, 0.99);
    let mut fittest = small(0.001, 0.011);
    let mut pasts = vec![];
    for round in 1..=6_u8 {
        let score = -1.0 / f64::from(round);
        let found = tuned((&fittest, score), (&previous, score - 0.1), 1);
        // The first may be one that is only smaller, which remembers nothing.
        let mut whole = found.into_iter().filter(|c| c.memetic().is_some());
        let next = whole.next().expect("a tuned candidate");
        assert_eq!(generation(next.memetic().unwrap()), f64::from(round));
        pasts.push(ancestors(&next));
        previous = std::mem::replace(&mut fittest, next);
    }
    assert_eq!(pasts[0], [] as [f64; 0]);
    assert_eq!(pasts[1], [1.0]);
    assert!(pasts.iter().all(|past| past.len() <= 3), "{pasts:?}");
    assert_eq!(pasts[5].len(), 3, "{pasts:?}");
}
