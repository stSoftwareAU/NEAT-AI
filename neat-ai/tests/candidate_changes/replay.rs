//! Making changes again that helped before.

use std::collections::HashSet;

use neat_ai::discovery::construction::is_already_applied;
use neat_core::Creature;

use super::*;

/// `h` stands between an input and the output.
fn base() -> Creature {
    network(2, "h 0.1, output-0 0", "input-0>h 0.5, h>output-0 0.8")
}

/// An entry of the success cache: a change of `kind` that made the score
/// `score_delta` better.
fn entry(key: &str, kind: &str, score_delta: f64, request: &str) -> JsonObject {
    json(&format!(
        r#"{{"key":"{key}","changeType":"{kind}","description":"{key} again","scoreDelta":{score_delta},"rustRequest":{{{request}}}}}"#
    ))
}

fn squash(neuron: &str) -> JsonObject {
    let request = format!(r#""squashCandidate":{{"neuronUuid":"{neuron}","squash":"TANH"}}"#);
    entry("squash", "change-squash", 0.1, &request)
}

fn link(key: &str, from: &str, score_delta: f64) -> JsonObject {
    let ends = ends(from, "output-0");
    let request = format!(r#""synapseCandidate":{{{ends},"weight":0.3}}"#);
    entry(key, "add-synapses", score_delta, &request)
}

fn keys(keys: &[&str]) -> HashSet<String> {
    keys.iter().map(ToString::to_string).collect()
}

/// What `entries` lead to: a line for each candidate.
fn supplement(entries: &[JsonObject], alike: &[&str], known: &[&str], most: usize) -> Vec<String> {
    let (alike, known) = (keys(alike), keys(known));
    let base = base();
    let (built, _) = at_work(|shop| shop.supplement(&base, entries, &alike, &known, most));
    let line = |built: &Built| {
        let kind = text(&built.change, "type").expect("a type");
        let description = text(&built.change, "description").expect("a description");
        let change = difference(&base, &built.creature);
        format!("{kind}: {description}: {change}")
    };
    assert_eq!(built.is_empty(), summary(&built).is_empty());
    built.iter().map(line).collect()
}

const SQUASH: &str = "change-squash: squash again: -h 0.1, +h 0.1 TANH";
const LINK: &str = "add-synapses: link again: +input-0>output-0 0.3";
const OTHER: &str = "add-synapses: other again: +input-1>output-0 0.3";

#[test]
fn what_helped_the_most_comes_first() {
    let entries = [
        squash("h"),
        link("link", "input-0", 0.2),
        link("other", "input-1", 0.05),
    ];
    assert_eq!(supplement(&entries, &[], &[], 10), [LINK, SQUASH, OTHER]);
    assert_eq!(supplement(&entries, &[], &[], 1), [LINK]);
    // What helped a neuron wired like one of these goes before everything else.
    assert_eq!(
        supplement(&entries, &["other"], &[], 10),
        [OTHER, LINK, SQUASH]
    );
}

#[test]
fn what_makes_no_sense_here_is_passed_over() {
    let none: [&str; 0] = [];
    assert_eq!(supplement(&[], &[], &[], 10), none);
    assert_eq!(supplement(&[squash("elsewhere")], &[], &[], 10), none);
    assert_eq!(supplement(&[squash("h")], &[], &["squash"], 10), none);
    // It has this synapse already.
    assert_eq!(supplement(&[link("link", "h", 0.1)], &[], &[], 10), none);
    // A combination does not say what it was made of.
    let combination = entry("combo", "combo-successful", 0.3, "");
    assert_eq!(supplement(&[combination], &[], &[], 10), none);
    let plan = r#""coordinatedStructuralCandidate":{"operations":[{"type":"setBias","neuronUuid":"h","bias":1}]}"#;
    let plan = entry("plan", "coordinated-structural", 0.3, plan);
    assert_eq!(supplement(&[plan], &[], &[], 10), none);
}

/// Every kind of change can be made again from what the cache says of it, and
/// then counts as made. Of a neuron that is gone nobody can tell.
#[test]
fn each_kind_of_change_is_made_again() {
    let base = network(
        2,
        "h 0.1, k 0.2, output-0 0",
        "input-0>h 0.5, h>output-0 0.8, input-1>k 0.6, h>k 0.4, k>output-0 0.9",
    );
    let h = r#""neuronUuid":"h""#;
    let from_h = ends("h", "output-0");
    let new_link = format!(
        r#""synapseCandidate":{{{},"weight":0.3}}"#,
        ends("input-1", "h")
    );
    let squash = format!(r#""squashCandidate":{{{h},"squash":"TANH"}}"#);
    let low = format!(r#""removalCandidate":{{{h},"totalError":0.1,"impact":0.1}}"#);
    let harmful = format!(
        r#""harmfulNeuronCandidate":{{{h},"errorMagnitude":1e11,"averageActivation":0.5}}"#
    );
    let gone = format!(r#""harmfulSynapseCandidate":{{{from_h},"weight":0.8}}"#);
    let details = format!(
        r#"{},"incomingWeight":0.6,"outgoingWeight":0.7,"bias":0.05,"squash":"TANH""#,
        ends("input-1", "output-0")
    );
    let neuron = format!(r#""neuronCandidate":{{{details}}},"neuronDetails":{{{details}}}"#);
    let plan = format!(
        r#""coordinatedStructuralCandidate":{{"operations":[{{"type":"removeSynapse",{from_h}}},{{"type":"addSynapse",{},"weight":0.4}}]}}"#,
        ends("input-1", "output-0")
    );
    let without = "-h 0.1, -input-0>h 0.5, -h>k 0.4, -h>output-0 0.8";
    for (kind, request, expected, applied) in [
        ("add-synapses", &new_link, "+input-1>h 0.3", true),
        ("change-squash", &squash, "-h 0.1, +h 0.1 TANH", true),
        ("remove-synapse", &gone, "-h>output-0 0.8", true),
        ("remove-low-impact", &low, without, false),
        (
            "remove-neuron",
            &harmful,
            "-h 0.1, -k 0.2, -output-0 0, -input-0>h 0.5, -h>k 0.4, -h>output-0 0.8, +k 0.4, +output-0 0.4",
            false,
        ),
        (
            "add-neurons",
            &neuron,
            "+new-1 0.05 TANH, +input-1>new-1 0.6, +new-1>output-0 0.7",
            true,
        ),
        (
            "coordinated-structural",
            &plan,
            "-h>output-0 0.8, +input-1>output-0 0.4",
            true,
        ),
    ] {
        let entry = entry("key", kind, 0.1, request);
        assert!(!is_already_applied(&base, &entry), "{kind}");
        let (made, _) = at_work(|shop| shop.apply_entry(&base, &entry));
        let made = made.unwrap_or_else(|| panic!("no {kind}"));
        assert_valid(&made);
        assert_eq!(difference(&base, &made), expected, "{kind}");
        assert_eq!(is_already_applied(&made, &entry), applied, "{kind}");
    }
    let (made, _) = at_work(|shop| shop.apply_entry(&base, &entry("key", "unheard-of", 0.1, h)));
    assert!(made.is_none());
}
