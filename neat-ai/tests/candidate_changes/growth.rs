//! Adding synapses and neurons, and changing squashes.

use std::fs;

use neat_ai::discovery::construction::Workshop;
use neat_ai::discovery::log::Log;
use neat_core::Creature;

use super::*;

fn small() -> Creature {
    network(
        2,
        "h 0.1, output-0 0",
        "input-0>h 0.5, input-1>h -0.3, h>output-0 0.8",
    )
}

/// Two hidden neurons in a row, in a creature that must run forwards.
fn line() -> Creature {
    forward(
        2,
        "a 0.1, b 0.2, output-0 0",
        "input-0>a 0.5, input-1>b 0.4, a>b 0.3, b>output-0 0.8",
    )
}

#[test]
fn a_synapse_joins_the_two_that_it_names() {
    let base = small();
    let mut proposal = synapse("input-0", "output-0", 0.2);
    proposal.insert("comment", JsonValue::String("a shortcut".to_string()));
    let grown = made(|shop| shop.add_synapses(&base, &[&proposal]));
    assert_network(
        &grown,
        [
            "h 0.1, output-0 0",
            "input-0>h 0.5, input-1>h -0.3, h>output-0 0.8, input-0>output-0 0.2",
        ],
    );
    let read = creature(&grown.to_json().expect("text"));
    for (tag, value) in [
        ("discovered", "synapse"),
        ("discovery", "beneficial"),
        ("discoveryID", "run"),
        ("discovery-comment", "a shortcut"),
    ] {
        assert_eq!(
            synapse_tag(&read, "input-0", "output-0", tag),
            Some(value),
            "{tag}"
        );
        assert_eq!(synapse_tag(&read, "input-0", "h", tag), None, "{tag}");
    }
    assert_eq!(creature_tag(&read, "approach"), Some("discovery"));
    assert_eq!(creature_tag(&read, "discovery-fix-required"), None);
    assert_network(&base, [&neurons(&small()), &synapses(&small())]);
}

#[test]
fn a_synapse_that_cannot_be_added_is_left_out() {
    let base = small();
    let there = synapse("input-0", "h", 0.9);
    let from_nowhere = synapse("ghost", "h", 0.9);
    let to_nowhere = synapse("h", "ghost", 0.9);
    let to_input = synapse("h", "input-1", 0.9);
    for proposal in [&there, &from_nowhere, &to_nowhere, &to_input] {
        assert_nothing(|shop| shop.add_synapses(&base, &[proposal]));
    }
    let fine = synapse("input-1", "output-0", 0.2);
    let grown = made(|shop| shop.add_synapses(&base, &[&there, &from_nowhere, &fine]));
    assert_eq!(
        synapses(&grown),
        "input-0>h 0.5, input-1>h -0.3, input-1>output-0 0.2, h>output-0 0.8"
    );
}

#[test]
fn a_creature_that_runs_forwards_takes_no_synapse_back() {
    let base = line();
    let backwards = synapse("b", "a", 0.1);
    let around = synapse("a", "a", 0.1);
    let out = synapse("output-0", "b", 0.1);
    for proposal in [&backwards, &around, &out] {
        let (made, lines) = at_work(|shop| shop.add_synapses(&base, &[proposal]));
        assert!(made.is_none());
        assert!(lines[0].contains("violates forward-only"), "{lines:?}");
    }
    let onwards = synapse("a", "output-0", 0.7);
    let grown = made(|shop| shop.add_synapses(&base, &[&backwards, &onwards, &around]));
    assert!(grown.structure().forward_only);
    assert_network(
        &grown,
        [
            "a 0.1, b 0.2, output-0 0",
            "input-0>a 0.5, input-1>b 0.4, a>b 0.3, b>output-0 0.8, a>output-0 0.7",
        ],
    );
}

#[test]
fn a_neuron_goes_in_just_before_its_target() {
    let base = line();
    let proposal = new_neuron("input-0", "b", [0.6, 0.7, 0.05], "TANH");
    let grown = made(|shop| shop.add_neurons(&base, &[&proposal]));
    assert!(grown.structure().forward_only);
    assert_network(
        &grown,
        [
            "a 0.1, new-1 0.05 TANH, b 0.2, output-0 0",
            "input-0>a 0.5, input-1>b 0.4, a>b 0.3, b>output-0 0.8, \
             input-0>new-1 0.6, new-1>b 0.7",
        ],
    );
    let tags = grown.neuron_tags("new-1").expect("the new neuron");
    assert_eq!(tags.get("discovered"), Some("TANH"));
    assert_eq!(tags.get("discovery-bias"), Some("0.05"));
}

#[test]
fn a_neuron_never_stands_between_outputs() {
    let base = network(
        1,
        "h 0.1, output-0 0, output-1 0",
        "input-0>h 0.5, h>output-0 0.8, h>output-1 0.9",
    );
    let proposal = new_neuron("input-0", "output-1", [0.6, 0.7, 0.0], "IDENTITY");
    let grown = made(|shop| shop.add_neurons(&base, &[&proposal]));
    assert_network(
        &grown,
        [
            "h 0.1, new-1 0, output-0 0, output-1 0",
            "input-0>h 0.5, h>output-0 0.8, h>output-1 0.9, \
             input-0>new-1 0.6, new-1>output-1 0.7",
        ],
    );
}

#[test]
fn a_neuron_that_would_lead_backwards_is_left_out() {
    let base = line();
    let numbers = [0.6, 0.7, 0.0];
    let backwards = new_neuron("b", "a", numbers, "TANH");
    let around = new_neuron("a", "a", numbers, "TANH");
    let from_output = new_neuron("output-0", "output-0", numbers, "TANH");
    for proposal in [&backwards, &around, &from_output] {
        assert_nothing(|shop| shop.add_neurons(&base, &[proposal]));
    }
    let onwards = new_neuron("a", "b", numbers, "TANH");
    let grown = made(|shop| shop.add_neurons(&base, &[&backwards, &onwards]));
    assert_eq!(
        neurons(&grown),
        "a 0.1, new-1 0 TANH, b 0.2, output-0 0",
        "one that is left out uses up no UUID"
    );
    assert_valid(&grown);
}

#[test]
fn a_neuron_in_the_wrong_order_is_reported() {
    let folder = tempfile::tempdir().expect("a folder");
    let mut shop = Workshop {
        id: "run",
        issues: Some(folder.path()),
        new_uuid: &mut || unreachable!("no neuron is added"),
        random: &mut || unreachable!("nothing is repaired"),
        log: Log::default(),
    };
    let backwards = new_neuron("b", "a", [0.6, 0.7, 0.0], "TANH");
    assert!(shop.add_neurons(&line(), &[&backwards]).is_none());

    let mut folders = vec![folder.path().to_path_buf()];
    let mut reports = Vec::new();
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).expect("a folder") {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                folders.push(path);
            } else if path.ends_with("error.txt") {
                reports.push(fs::read_to_string(path).expect("a report"));
            }
        }
    }
    assert_eq!(reports.len(), 1);
    assert!(
        reports[0].contains("from neuron must be before target neuron"),
        "{}",
        reports[0]
    );
}

#[test]
fn a_squash_changes_and_nothing_else() {
    let base = line();
    let proposal = new_squash("a", "TANH", "IDENTITY");
    let swapped = made(|shop| shop.change_squash(&base, &[&proposal]));
    assert_network(
        &swapped,
        ["a 0.1 TANH, b 0.2, output-0 0", &synapses(&base)],
    );
    let tags = swapped.neuron_tags("a").expect("the neuron");
    assert_eq!(tags.get("discovered"), Some("TANH"));
}

#[test]
fn an_unknown_neuron_grows_nothing() {
    let base = small();
    let numbers = [0.6, 0.7, 0.0];
    for (from, to) in [("ghost", "h"), ("h", "ghost"), ("input-9", "h")] {
        let proposal = new_neuron(from, to, numbers, "TANH");
        assert_nothing(|shop| shop.add_neurons(&base, &[&proposal]));
    }
    let proposal = new_squash("ghost", "TANH", "IDENTITY");
    assert_nothing(|shop| shop.change_squash(&base, &[&proposal]));
}

#[test]
fn nothing_proposed_grows_nothing() {
    let base = small();
    assert_nothing(|shop| shop.add_synapses(&base, &[]));
    assert_nothing(|shop| shop.add_neurons(&base, &[]));
    assert_nothing(|shop| shop.change_squash(&base, &[]));
}

/// What a creature was tagged with stays with it, and what it remembers of the
/// network that it was does not.
#[test]
fn growth_keeps_the_tags_and_forgets_the_memories() {
    let mut base = remembering(
        &small(),
        r#"{"generation":3,"score":0.5,"biases":{"h":0.1},"weights":{}}"#,
    );
    base.tags_mut().set("ancestor", "seed");
    base.neuron_tags_mut("h").expect("h").set("kind", "old");
    base.synapse_tags_mut("input-0", "h", SynapseType::Standard)
        .expect("a synapse")
        .set("path", "old");
    let before = base.to_json().expect("text");

    let link = synapse("input-0", "output-0", 0.2);
    let neuron = new_neuron("input-0", "h", [0.6, 0.7, 0.0], "TANH");
    let squash = new_squash("h", "TANH", "IDENTITY");
    for grown in [
        made(|shop| shop.add_synapses(&base, &[&link])),
        made(|shop| shop.add_neurons(&base, &[&neuron])),
        made(|shop| shop.change_squash(&base, &[&squash])),
    ] {
        let read = creature(&grown.to_json().expect("text"));
        assert_eq!(creature_tag(&read, "ancestor"), Some("seed"));
        let tags = read.neuron_tags("h").expect("h");
        assert_eq!(tags.get("kind"), Some("old"));
        assert_eq!(synapse_tag(&read, "input-0", "h", "path"), Some("old"));
        assert!(read.memetic().is_none());
    }
    assert_eq!(base.to_json().expect("text"), before, "the parent stays");
}
