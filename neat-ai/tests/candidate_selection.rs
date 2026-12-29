//! The choice of what discovery tries. The recorded cases are what the
//! TypeScript chose from the same candidates and random numbers (NEAT-AI#4469).

mod common;

use std::collections::HashSet;

use neat_ai::discovery::candidate_selection::{Proposal, Rules, Selection, select};
use neat_core::{JsonObject, JsonValue};

use common::{cases, fields, given, number, text};

fn count(case: &JsonObject, name: &str) -> usize {
    number(case.get(name)) as usize
}

fn items<'a>(case: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    case.get(name)
        .and_then(JsonValue::as_array)
        .expect("a list")
}

fn places(case: &JsonObject, name: &str) -> Vec<usize> {
    let places = items(case, name).iter();
    places.map(|place| number(Some(place)) as usize).collect()
}

fn strings(list: &[JsonValue]) -> Vec<String> {
    let strings = list.iter().map(|text| text.as_str().expect("text"));
    strings.map(str::to_string).collect()
}

#[test]
fn the_same_draws_choose_what_typescript_chose() {
    let cases = cases("candidate-selection");
    let cases = cases.as_array().expect("a list of cases");
    assert!(cases.len() > 80);
    for case in cases {
        let case = fields(case);
        let name = text(case, "name");
        let proposals = items(case, "candidates").iter().map(|candidate| {
            let candidate = fields(candidate);
            Proposal {
                change: fields(candidate.get("change").expect("a change")),
                failed_before: candidate.get("cached").is_some(),
            }
        });
        let proposals: Vec<_> = proposals.collect();
        let successes = given(case, "successfulRemovals")
            .and_then(JsonValue::as_array)
            .map(|list| strings(list).into_iter().collect::<HashSet<_>>());
        let minimums = fields(case.get("minimums").expect("minimums"));
        let rules = Rules {
            threads: count(case, "threadCount"),
            add_neurons: count(minimums, "addNeurons"),
            add_synapses: count(minimums, "addSynapses"),
            change_squash: count(minimums, "changeSquash"),
            removals: count(minimums, "removeLowImpact"),
            retry_failures: case.get("retryFailures").is_some_and(JsonValue::is_truthy),
            successful_removals: successes.as_ref(),
        };

        let mut draws = items(case, "draws").iter();
        let selection = select(&proposals, &rules, &mut || {
            let draw = draws.next();
            draw.unwrap_or_else(|| panic!("{name}: too many draws"))
                .as_number()
                .expect("a number")
        });
        let expected = Selection {
            selected: places(case, "selected"),
            skipped: places(case, "skipped"),
            lines: strings(items(case, "lines")),
        };
        assert_eq!(selection.expect(name), expected, "{name}");
        assert_eq!(draws.len(), 0, "{name}: too few draws");
    }
}

/// What the caller gives for a change of `kind`.
fn change(kind: &str, expected: Option<f64>) -> JsonObject {
    let expected = expected.map(|expected| format!(r#","expectedErrorReduction":{expected}"#));
    let expected = expected.unwrap_or_default();
    parsed(&format!(r#"{{"type":"{kind}"{expected}}}"#))
}

/// A `remove-low-impact` change.
fn removal(neuron: &str, impact: f64) -> JsonObject {
    parsed(&format!(
        r#"{{"type":"remove-low-impact","description":"Remove neuron impact: {impact}",
            "removalCandidate":{{"neuronUuid":"{neuron}"}}}}"#
    ))
}

fn parsed(text: &str) -> JsonObject {
    fields(&JsonValue::parse(text).expect("JSON")).clone()
}

/// Chooses with draws that are all zero, so that the first in line comes first.
fn selected(changes: &[JsonObject], failed_before: bool, rules: &Rules) -> Selection {
    let proposals = changes.iter().map(|change| Proposal {
        change,
        failed_before,
    });
    let proposals: Vec<_> = proposals.collect();
    select(&proposals, rules, &mut || 0.0).expect("known types")
}

fn neurons(names: &[&str]) -> HashSet<String> {
    names.iter().map(|name| (*name).to_string()).collect()
}

const ONE_THREAD: Rules = Rules {
    threads: 1,
    add_neurons: 0,
    add_synapses: 0,
    change_squash: 0,
    removals: 0,
    retry_failures: false,
    successful_removals: None,
};

const RETRIED: &str = "failure-cache bypass: ";

#[test]
fn changes_that_failed_before_are_left_out() {
    let changes = [
        change("add-neurons", Some(0.2)),
        change("add-synapses", Some(0.9)),
        change("change-squash", Some(0.1)),
    ];
    let proposals: Vec<_> = (0..3)
        .map(|at| Proposal {
            change: &changes[at],
            failed_before: at == 1,
        })
        .collect();
    let rules = Rules {
        add_neurons: 1,
        add_synapses: 1,
        change_squash: 1,
        ..ONE_THREAD
    };
    let selection = select(&proposals, &rules, &mut || 0.0).expect("known types");
    assert_eq!(selection.selected, [0, 2]);
    assert!(selection.skipped.is_empty());
}

#[test]
fn a_drought_retries_the_best_failures_one_for_each_thread() {
    let changes = [0.1, 0.9, 0.4].map(|expected| change("add-neurons", Some(expected)));
    for (threads, best) in [(1, vec![1]), (2, vec![1, 2])] {
        let rules = Rules {
            threads,
            add_neurons: threads,
            retry_failures: true,
            ..ONE_THREAD
        };
        let selection = selected(&changes, true, &rules);
        assert_eq!(selection.selected, best);
        let line = format!("{RETRIED}{threads} candidates re-evaluated (drought escalation)");
        assert!(selection.lines.contains(&line), "{:?}", selection.lines);
    }
}

#[test]
fn without_a_drought_no_failure_is_retried() {
    let changes = [0.2, 0.5].map(|expected| change("add-neurons", Some(expected)));
    let rules = Rules {
        add_neurons: 1,
        ..ONE_THREAD
    };
    let selection = selected(&changes, true, &rules);
    assert!(selection.selected.is_empty());
    assert!(!selection.lines.concat().contains(RETRIED));
}

#[test]
fn a_drought_changes_nothing_for_new_changes() {
    let changes = [0.2, 0.5].map(|expected| change("add-neurons", Some(expected)));
    let calm = Rules {
        add_neurons: 1,
        ..ONE_THREAD
    };
    let drought = Rules {
        retry_failures: true,
        ..calm
    };
    let selection = selected(&changes, false, &drought);
    assert_eq!(selection.selected, [1, 0]);
    assert_eq!(selection, selected(&changes, false, &calm));
}

#[test]
fn every_kind_gets_its_minimum() {
    let changes = [
        change("add-neurons", Some(0.2)),
        change("add-synapses", Some(0.3)),
        change("change-squash", Some(0.4)),
        change("add-neurons", Some(0.1)),
        change("add-synapses", Some(0.1)),
        change("change-squash", Some(0.1)),
    ];
    let rules = Rules {
        add_neurons: 1,
        add_synapses: 1,
        change_squash: 1,
        ..ONE_THREAD
    };
    assert_eq!(selected(&changes, false, &rules).selected, [0, 1, 2]);
}

#[test]
fn a_coordinated_change_gets_a_slot_when_the_minimums_take_them_all() {
    let changes = [
        change("add-neurons", Some(0.2)),
        change("add-neurons", Some(0.19)),
        change("add-neurons", Some(0.18)),
        change("add-synapses", Some(0.2)),
        change("add-synapses", Some(0.19)),
        change("add-synapses", Some(0.18)),
        change("coordinated-structural", Some(0.9)),
    ];
    let rules = Rules {
        add_neurons: 2,
        add_synapses: 2,
        ..ONE_THREAD
    };
    assert_eq!(selected(&changes, false, &rules).selected, [0, 1, 3, 4, 6]);
}

#[test]
fn the_slots_left_over_are_drawn_from_the_most_promising_down() {
    let changes = [0.1, 0.2, 0.3, 0.4, 0.5].map(|expected| change("add-synapses", Some(expected)));
    assert_eq!(selected(&changes, false, &ONE_THREAD).selected, [4, 3]);
}

#[test]
fn changes_that_promise_nothing_are_drawn_in_the_order_they_came() {
    let changes = [None, Some(0.0), None, Some(0.0)];
    let changes = changes.map(|expected| change("add-synapses", expected));
    assert_eq!(selected(&changes, false, &ONE_THREAD).selected, [0, 1]);
}

#[test]
fn removals_that_worked_before_come_last() {
    let harmful = parsed(
        r#"{"type":"remove-neuron","description":"Remove harmful neuron impact: 0.001",
            "harmfulNeuronCandidate":{"neuronUuid":"hidden-3"}}"#,
    );
    let changes = [
        harmful,
        removal("hidden-4", 0.001),
        removal("hidden-1", 0.001),
        removal("hidden-2", 0.002),
    ];
    let known = neurons(&["hidden-3", "hidden-4"]);
    let rules = |removals| Rules {
        removals,
        successful_removals: Some(&known),
        ..ONE_THREAD
    };

    let mut selection = selected(&changes, false, &rules(2));
    selection.selected.sort_unstable();
    assert_eq!(selection.selected, [2, 3]);
    let line = "Removal candidates: 2 novel, 2 already-successful (deprioritised)";
    assert_eq!(selection.lines.last().map(String::as_str), Some(line));

    // They fill the slots that the others leave.
    let selection = selected(&changes, false, &rules(3));
    assert_eq!(selection.selected.len(), 3);
    assert!(selection.selected.contains(&2) && selection.selected.contains(&3));
}

#[test]
fn without_a_success_cache_every_removal_counts_the_same() {
    let changes = ["hidden-1", "hidden-2", "hidden-3"].map(|neuron| removal(neuron, 0.001));
    let rules = Rules {
        removals: 2,
        ..ONE_THREAD
    };
    let selection = selected(&changes, false, &rules);
    assert_eq!(selection.selected.len(), 2);
    assert!(!selection.lines.concat().contains("novel"));
}
