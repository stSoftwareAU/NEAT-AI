//! What the end of a training does to the creature, and what it does without time.

use std::cell::Cell;
use std::collections::HashSet;

use neat_core::creature_validate::ValidateOptions;
use neat_core::{Creature, JsonObject, JsonValue};

use super::{Ends, Finish, Finished, GRACE, finish, with_connections};
use crate::training::smaller::{Smaller, sound};

const HOW: Finish = Finish {
    try_connections: false,
    plank_constant: 1e-7,
    feedback_loop: false,
};

/// What the trainer saw of a neuron that swings from 0 to 1.
const BUSY: &str = r#""count":1,"maximumActivation":1,"minimumActivation":0"#;

fn json(text: &str) -> JsonValue {
    JsonValue::parse(text).expect("JSON")
}

fn creature(neurons: &str, synapses: &str) -> JsonValue {
    json(&format!(
        r#"{{"semanticVersion":"4.0.0","forwardOnly":true,"input":1,"output":1,"neurons":[{neurons}],"synapses":[{synapses}]}}"#
    ))
}

fn neuron(uuid: &str, squash: &str, bias: f64, more: &str) -> String {
    let role = uuid.split('-').next().expect("a role");
    format!(r#"{{"type":"{role}","uuid":"{uuid}","squash":"{squash}","bias":{bias}{more}}}"#)
}

fn synapse(from: &str, to: &str, weight: f64) -> String {
    format!(r#"{{"fromUUID":"{from}","toUUID":"{to}","weight":{weight}}}"#)
}

/// `input-0` to `hidden-0` to `hidden-1` to `output-0`, with `more` on `hidden-0`.
fn chain(squash: &str, bias: f64, more: &str) -> JsonValue {
    let neurons = [
        neuron("hidden-0", squash, bias, more),
        neuron("hidden-1", "IDENTITY", 0.0, ""),
        neuron("output-0", "IDENTITY", 0.1, ""),
    ];
    let synapses = [
        synapse("input-0", "hidden-0", 0.5),
        synapse("hidden-0", "hidden-1", 0.8),
        synapse("hidden-1", "output-0", 1.0),
    ];
    creature(&neurons.join(","), &synapses.join(","))
}

/// Three neurons that change nothing, one with a second way in at weight 0.
fn chain_with_a_zero() -> JsonValue {
    let neurons = [
        neuron(
            "hidden-0",
            "IDENTITY",
            0.0,
            r#","tags":[{"name":"kept","value":"yes"}]"#,
        ),
        neuron("hidden-1", "IDENTITY", 0.0, ""),
        neuron("output-0", "IDENTITY", 0.0, ""),
    ];
    let first = synapse("input-0", "hidden-0", 1.0).replace('}', r#","frozen":true}"#);
    let synapses = [
        first,
        synapse("input-0", "hidden-1", 0.0),
        synapse("hidden-0", "hidden-1", 1.0),
        synapse("hidden-1", "output-0", 1.0),
    ];
    creature(&neurons.join(","), &synapses.join(","))
}

/// Finishes `trained`, whose best round gave `trace`, with all the time it needs.
fn finish_in_time(trained: &JsonValue, trace: Option<&JsonValue>) -> Finished {
    finish_until(trained, trace, usize::MAX)
}

/// Finishes `trained` with a clock that says no after `looks` looks at it.
fn finish_until(trained: &JsonValue, trace: Option<&JsonValue>, looks: usize) -> Finished {
    let looked = Cell::new(0);
    let expired = || {
        looked.set(looked.get() + 1);
        looked.get() > looks
    };
    let nothing = HashSet::new();
    finish(trained, trace, &nothing, &HOW, &mut || 0.0, &expired).expect("finished")
}

fn made(finished: &Finished) -> &Creature {
    match &finished.smaller {
        Smaller::Made(smaller) => smaller,
        other => panic!("expected a smaller copy, got {other:?}"),
    }
}

fn neurons(creature: &Creature) -> Vec<String> {
    let neurons = creature.structure().neurons.iter();
    let named = neurons.map(|neuron| format!("{}:{}", neuron.uuid, neuron.neuron_type));
    named.collect()
}

fn synapses(creature: &Creature) -> Vec<String> {
    let synapses = creature.structure().synapses.iter();
    let named = synapses.map(|one| format!("{}->{}@{}", one.from_uuid, one.to_uuid, one.weight));
    named.collect()
}

fn check(creature: &Creature) {
    creature
        .validate(&ValidateOptions::default())
        .expect("a sound creature");
}

#[test]
fn the_neuron_that_was_used_least_goes_from_the_smaller_copy() {
    let trace = chain("TANH", 0.3, &format!(r#","trace":{{{BUSY}}}"#));
    let trained = chain("TANH", 0.3, "");
    let finished = finish_in_time(&trained, Some(&trace));
    let smaller = made(&finished);
    assert_eq!(neurons(smaller), ["hidden-1:constant", "output-0:output"]);
    assert_eq!(synapses(smaller), ["hidden-1->output-0@1"]);
    let tag = |name| smaller.tags().get(name);
    assert_eq!(tag("approach"), Some("compact"));
    assert_eq!(tag("unused"), Some("hidden-0"));
    assert_eq!(
        (tag("old-neurons"), tag("old-synapses")),
        (Some("2"), Some("3"))
    );
    // The trained creature keeps it.
    assert_eq!(finished.creature.structure().neurons.len(), 3);
    assert_eq!(synapses(&finished.trace), synapses(&finished.creature));
}

#[test]
fn a_neuron_that_changes_nothing_goes_when_none_was_seen_to_do_little() {
    let trained = chain("IDENTITY", 0.0, "");
    let finished = finish_in_time(&trained, None);
    let smaller = made(&finished);
    assert_eq!(neurons(smaller), ["hidden-0:hidden", "output-0:output"]);
    assert_eq!(
        synapses(smaller),
        ["input-0->hidden-0@0.5", "hidden-0->output-0@0.8"]
    );
    assert_eq!(smaller.tags().get("unused"), None);
}

#[test]
fn what_a_creature_remembers_and_was_logged_as_stays_with_it() {
    let mut trained = chain("IDENTITY", 0.0, "");
    let JsonValue::Object(fields) = &mut trained else {
        panic!("an object")
    };
    let tags = r#"[{"name":"approach-logged","value":"fine"},{"name":"error","value":"0.5"}]"#;
    fields.insert("tags", json(tags));
    let memory = r#"{"generation":1,"score":0.5,"biases":{"hidden-0":1},"weights":{}}"#;
    fields.insert("memetic", json(memory));
    let finished = finish_in_time(&trained, None);
    let text = |creature: &Creature| creature.to_json().expect("JSON");
    assert!(text(&finished.creature).contains("memetic"));
    let smaller = made(&finished);
    assert!(!text(smaller).contains("memetic"));
    assert_eq!(smaller.tags().get("approach-logged"), None);
    assert_eq!(smaller.tags().get("error"), Some("0.5"));
}

#[test]
fn a_connection_left_at_zero_goes() {
    let finished = finish_in_time(&chain_with_a_zero(), None);
    assert_eq!(
        synapses(&finished.creature),
        [
            "input-0->hidden-0@1",
            "hidden-0->hidden-1@1",
            "hidden-1->output-0@1"
        ]
    );
    check(&finished.creature);
    let smaller = made(&finished);
    assert_eq!(smaller.structure().synapses.len(), 2);
    check(smaller);
}

#[test]
fn a_training_out_of_time_gives_back_what_it_learnt() {
    // However far it gets, it starts no step after the time is up.
    let enough = (0..100).find(|looks| {
        let finished = finish_until(&chain_with_a_zero(), None, *looks);
        let ended = matches!(finished.smaller, Smaller::Made(_));
        if !ended {
            assert!(matches!(finished.smaller, Smaller::Late), "{looks}");
        }
        let zeros = usize::from(*looks == 0);
        let creature = &finished.creature;
        assert_eq!(creature.structure().synapses.len(), 3 + zeros, "{looks}");
        check(creature);
        let kept = creature.neuron_tags("hidden-0").expect("tags").get("kept");
        assert_eq!(kept, Some("yes"));
        let text = creature.to_json().expect("JSON");
        assert_eq!(text.matches(r#""frozen":true"#).count(), 1, "{text}");
        ended
    });
    // At the start, before each way to make the copy, within them, and before
    // the copy is checked.
    assert!(enough.expect("a smaller copy") >= 4, "{enough:?}");
}

#[test]
fn each_training_uses_up_some_of_the_time_that_a_new_neuron_is_safe_for() {
    let graced = |left: &str| {
        let tags = format!(r#","tags":[{{"name":"{GRACE}","value":"{left}"}}]"#);
        chain("IDENTITY", 0.0, &tags)
    };
    let left = |creature: &Creature| {
        let tags = creature.neuron_tags("hidden-0").expect("the neuron");
        tags.get(GRACE).map(str::to_string)
    };
    for looks in [0, usize::MAX] {
        let finished = finish_until(&graced("2"), None, looks);
        assert_eq!(left(&finished.creature).as_deref(), Some("1"));
        assert_eq!(left(&finished.trace).as_deref(), Some("1"));
        if looks > 0 {
            assert_eq!(left(made(&finished)).as_deref(), Some("1"));
        }
    }
    let last = finish_in_time(&graced("1"), None);
    assert_eq!(left(&last.creature), None);
}

#[test]
fn a_new_neuron_is_safe_from_being_the_one_used_least() {
    let traced = |quiet: &str| {
        let busy = format!(r#","trace":{{{BUSY}}}"#);
        let neurons = [
            neuron("hidden-quiet", "TANH", 0.0, &format!("{busy}{quiet}")),
            neuron("hidden-loud", "TANH", 0.0, &busy),
            neuron("output-0", "IDENTITY", 0.0, &busy),
        ];
        let synapses = [
            synapse("input-0", "hidden-quiet", 1.0),
            synapse("input-0", "hidden-loud", 1.0),
            synapse("input-0", "output-0", 0.5),
            synapse("hidden-quiet", "output-0", 1e-6),
            synapse("hidden-loud", "output-0", 0.9),
        ];
        creature(&neurons.join(","), &synapses.join(","))
    };
    let gone = |quiet: &str| {
        let traced = traced(quiet);
        let finished = finish_in_time(&traced, Some(&traced));
        made(&finished).tags().get("unused").map(str::to_string)
    };
    let grace = format!(r#","tags":[{{"name":"{GRACE}","value":"1"}}]"#);
    assert_eq!(gone("").as_deref(), Some("hidden-quiet"));
    assert_eq!(gone(&grace).as_deref(), Some("hidden-loud"));
}

#[test]
fn a_neuron_that_was_not_seen_to_work_stays() {
    let trained = chain("TANH", 0.3, "");
    for unseen in [
        r#""count":0,"maximumActivation":1,"minimumActivation":0"#,
        r#""count":1,"maximumActivation":1,"minimumActivation":null"#,
        r#""count":1,"minimumActivation":0"#,
        r#""count":1,"maximumActivation":1,"minimumActivation":0,"totalActivation":null"#,
    ] {
        let trace = chain("TANH", 0.3, &format!(r#","trace":{{{unseen}}}"#));
        let finished = finish_in_time(&trained, Some(&trace));
        let smaller = &finished.smaller;
        assert!(matches!(smaller, Smaller::Nothing), "{unseen}: {smaller:?}");
    }
}

#[test]
fn a_copy_that_cannot_be_made_costs_nothing_else() {
    let trained = chain("TANH", 0.3, r#","tags":[{"name":"no value"}]"#);
    let finished = finish_in_time(&trained, None);
    assert!(
        matches!(finished.smaller, Smaller::Refused(_)),
        "{:?}",
        finished.smaller
    );
    assert_eq!(finished.creature.structure().synapses.len(), 3);
}

/// Two neurons that change nothing, and one that the training used little: `quiet`
/// goes on that one and `into` on the connection into it. With `slot`, a constant
/// holds that place.
fn with_a_quiet_one(slot: Option<u8>, quiet: &str, into: &str) -> JsonValue {
    let mut neurons = vec![
        neuron("hidden-first", "IDENTITY", 0.0, ""),
        neuron("hidden-second", "IDENTITY", 0.0, ""),
        neuron("hidden-next", "TANH", 0.1, ""),
        neuron("hidden-quiet", "TANH", 0.3, quiet),
        neuron("output-0", "MINIMUM", 0.0, ""),
    ];
    let mut synapses = vec![
        synapse("input-0", "hidden-first", 0.5),
        synapse("input-0", "hidden-quiet", 0.5).replace('}', &format!("{into}}}")),
        synapse("hidden-first", "hidden-second", 0.8),
        synapse("hidden-second", "hidden-next", 0.8),
        synapse("hidden-next", "output-0", 1.0),
        synapse("hidden-quiet", "output-0", 1.0),
    ];
    if let Some(slot) = slot {
        let tag = format!(r#"{{"name":"compact-unity-slot","value":"{slot}"}}"#);
        let constant = r#"{"type":"constant","uuid":"constant-0","bias":1"#;
        neurons.insert(0, format!(r#"{constant},"tags":[{tag}]}}"#));
        synapses.insert(2, synapse("constant-0", "output-0", 1.0));
    }
    creature(&neurons.join(","), &synapses.join(","))
}

#[test]
fn a_least_used_neuron_that_cannot_go_leaves_the_safe_way_open() {
    let removed = |slot: Option<u8>, frozen: &str, into: &str| {
        let trained = with_a_quiet_one(slot, frozen, into);
        let seen = format!(r#"{frozen},"trace":{{{BUSY}}}"#);
        let trace = with_a_quiet_one(slot, &seen, into);
        let finished = finish_in_time(&trained, Some(&trace));
        let smaller = made(&finished);
        check(smaller);
        smaller.tags().get("unused").map(str::to_owned)
    };
    // It can go when nothing is in its way.
    assert_eq!(removed(None, "", "").as_deref(), Some("hidden-quiet"));
    // Core can't take it out beside a constant that already stands in for another.
    assert_eq!(removed(Some(0), "", ""), None);
    let frozen = r#","frozen":true"#;
    assert_eq!(removed(None, frozen, ""), None);
    assert_eq!(removed(None, "", frozen), None);
}

#[test]
fn a_copy_that_is_no_valid_creature_is_refused() {
    let copy = |outward: &str| {
        let neurons = [
            r#"{"type":"constant","uuid":"constant-0","bias":1}"#.to_string(),
            neuron("output-0", "IDENTITY", 0.0, ""),
        ];
        let synapses = synapse("input-0", "output-0", 0.5) + outward;
        let text = creature(&neurons.join(","), &synapses).to_string();
        Creature::from_json(&text).expect("a creature")
    };
    let outward = format!(",{}", synapse("constant-0", "output-0", 1.0));
    assert!(matches!(sound(copy(&outward)), Ok(Smaller::Made(_))));
    // The constant has nowhere to go (Issue #3383).
    match sound(copy("")) {
        Err(Smaller::Refused(why)) => assert!(why.contains("no outward connections"), "{why}"),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// Two inputs and two hidden neurons, without the two connections across.
fn sparse() -> JsonObject {
    let neurons = [
        neuron("hidden-0", "TANH", 0.1, ""),
        neuron("hidden-1", "TANH", 0.2, ""),
        neuron("output-0", "IDENTITY", 0.0, ""),
    ];
    let synapses = [
        synapse("input-0", "hidden-0", 0.5),
        synapse("input-1", "hidden-1", 0.6),
        synapse("hidden-0", "output-0", 0.7),
        synapse("hidden-1", "output-0", 0.8),
    ];
    let mut sparse = creature(&neurons.join(","), &synapses.join(","));
    let JsonValue::Object(sparse) = &mut sparse else {
        panic!("an object")
    };
    sparse.insert("input", JsonValue::Number(2.0));
    sparse.clone()
}

#[test]
fn a_training_tries_the_connections_that_the_creature_lacks() {
    let (creature, tried) = with_connections(&sparse()).expect("a creature");
    let across = [("input-0", "hidden-1"), ("input-1", "hidden-0")];
    let across = across.map(|(from, to)| (from.to_string(), to.to_string()));
    assert_eq!(tried, HashSet::<Ends>::from(across));
    let creature = Creature::from_json(&JsonValue::Object(creature).to_string()).expect("read");
    check(&creature);
    let found = synapses(&creature);
    let first = [
        "input-0->hidden-0@0.5",
        "input-0->hidden-1@0",
        "input-1->hidden-0@0",
    ];
    assert_eq!(found[..3], first);
    assert_eq!(found.len(), 6);
}

#[test]
fn only_the_tried_connections_that_were_trained_stay() {
    let (creature, tried) = with_connections(&sparse()).expect("a creature");
    let trace = JsonValue::Object(creature);
    let at_zero = trace.to_string();
    let zero = r#""weight":0,"fromUUID":"input-0""#;
    assert_eq!(at_zero.matches(zero).count(), 1, "{at_zero}");
    let trained = json(&at_zero.replace(zero, r#""weight":0.5,"fromUUID":"input-0""#));
    let without = ["input-0->hidden-0@0.5", "input-1->hidden-1@0.6"];
    let with = [
        "input-0->hidden-0@0.5",
        "input-0->hidden-1@0.5",
        "input-1->hidden-1@0.6",
    ];
    for late in [true, false] {
        for (given, left) in [(&trace, &without[..]), (&trained, &with[..])] {
            let finished = finish(given, Some(&trace), &tried, &HOW, &mut || 0.0, &|| late);
            let finished = finished.expect("finished");
            let found = synapses(&finished.creature);
            assert_eq!(found[..left.len()], *left);
            assert_eq!(found.len(), left.len() + 2);
            assert_eq!(synapses(&finished.trace), found);
            check(&finished.creature);
        }
    }
}

#[test]
fn a_tried_connection_at_zero_goes_even_as_the_last_one_into_an_output() {
    let output = neuron("output-0", "IDENTITY", 0.0, "");
    let only = creature(&output, &synapse("input-0", "output-0", 0.0));
    // One that wasn't only tried stays, since an output needs a way in.
    let finished = finish_in_time(&only, None);
    assert_eq!(synapses(&finished.creature), ["input-0->output-0@0"]);
    let tried = HashSet::from([("input-0".to_string(), "output-0".to_string())]);
    let finished = finish(&only, None, &tried, &HOW, &mut || 0.0, &|| false);
    let finished = finished.expect("finished");
    assert_eq!(synapses(&finished.creature), Vec::<String>::new());
    assert_eq!(synapses(&finished.trace), Vec::<String>::new());
}
