//! Putting together the candidates that did better.

use std::collections::BTreeSet;

use neat_ai::discovery::construction::{Success, prune_successes};
use neat_core::Creature;

use super::*;

fn combine(base: &Creature, successes: &[Built]) -> Vec<Built> {
    at_work(|shop| shop.combine_successes(base, successes)).0
}

/// Makes each of `proposals` by itself, and then every combination.
fn together(base: &Creature, proposals: &[(&str, &[JsonObject])]) -> Vec<Built> {
    combine(base, &build(base, proposals, true))
}

fn differences(base: &Creature, built: &[Built]) -> Vec<String> {
    let creatures = built.iter().map(|built| &built.creature);
    creatures.map(|made| difference(base, made)).collect()
}

fn descriptions(built: &[Built]) -> Vec<&str> {
    for built in built {
        assert_eq!(text(&built.change, "type"), Some("combo-successful"));
        assert_valid(&built.creature);
    }
    let descriptions = built.iter().map(|built| text(&built.change, "description"));
    descriptions
        .map(|text| text.expect("a description"))
        .collect()
}

#[test]
fn removals_go_together() {
    let removals = [weak("a"), weak("b"), weak("c")];
    let built = together(&wide(), &[("removalCandidates", &removals)]);
    assert_eq!(
        descriptions(&built),
        [
            "✂️ Pruned 3 low-impact neurons",
            "✂️ Pruned 2 low-impact neurons",
            "✂️ Pruned 2 low-impact neurons",
            "✂️ Pruned 2 low-impact neurons",
        ]
    );
    let left = built.iter().map(|built| neurons(&built.creature));
    assert_eq!(
        left.collect::<Vec<_>>(),
        [
            "output-0 0",
            "c 0.3, output-0 0",
            "b 0.2, output-0 0",
            "a 0.1, output-0 0"
        ]
    );
}

/// Each of the two made up for itself, and both still do: 0.5 × 0.8 + 0.5 × 0.9.
#[test]
fn two_removals_are_both_made_up_for() {
    let removals = [weak_saying("a", 0.5), weak_saying("b", 0.5)];
    let built = together(&wide(), &[("removalCandidates", &removals)]);
    assert_eq!(built.len(), 1);
    assert_network(
        &built[0].creature,
        [
            "c 0.3, output-0 0.85",
            "input-2>c 0.7, c>output-0 0.4, input-0>output-0 0.3",
        ],
    );
}

/// `a` goes along with `b`, which is all that it leads to.
#[test]
fn a_removal_that_was_already_made_does_no_harm() {
    let base = network(
        2,
        "a 0.1, b 0.2, c 0.3, output-0 0",
        "input-0>a 0.1, a>b 0.1, b>output-0 0.1, input-1>c 0.1, c>output-0 0.1, \
         input-1>output-0 0.2",
    );
    let removals = [weak("b"), weak("a"), weak("c")];
    let singles = build(&base, &[("removalCandidates", &removals)], true);
    assert_eq!(singles.len(), 3);
    let built = combine(&base, &singles);
    assert_eq!(descriptions(&built)[0], "✂️ Pruned 3 low-impact neurons");
    assert_network(&built[0].creature, ["output-0 0", "input-1>output-0 0.2"]);
}

/// The rows that a change adds and takes away.
fn rows(difference: &str) -> BTreeSet<&str> {
    difference.split(", ").collect()
}

/// Every combination holds the changes of its members and nothing else: all of
/// them, any two, any three and all but one.
#[test]
fn changes_of_several_kinds_go_together() {
    let base = wide();
    let new_neurons = [new_neuron("input-1", "a", [0.6, 0.7, 0.05], "TANH")];
    let synapses = [synapse("input-1", "a", 0.11)];
    let singles = build(
        &base,
        &[
            ("addHelpfulNeurons", &new_neurons),
            ("addHelpfulSynapses", &synapses),
            (
                "removeHarmfulSynapse",
                &[synapse("input-0", "output-0", 0.3)],
            ),
            ("candidateSquashes", &[new_squash("b", "RELU", "IDENTITY")]),
            ("removeHarmfulNeurons", &[harmful("c", 0.5)]),
        ],
        true,
    );
    let parts = differences(&base, &singles);
    let parts: Vec<_> = parts.iter().map(|part| rows(part)).collect();
    assert_eq!(parts.len(), 5);

    let built = combine(&base, &singles);
    let made = differences(&base, &built);
    let made: BTreeSet<_> = made.iter().map(|made| rows(made)).collect();
    let of_two_or_more = (0_u32..1 << parts.len()).filter(|members| members.count_ones() >= 2);
    let expected: BTreeSet<BTreeSet<_>> = of_two_or_more
        .map(|members| {
            let members = (0..parts.len()).filter(|at| members & (1 << at) != 0);
            members.flat_map(|at| parts[at].iter().copied()).collect()
        })
        .collect();
    assert_eq!(made, expected);
    assert_eq!(built.len(), expected.len(), "none is made twice");
    // The new neuron stands before the one that it leads to.
    assert_eq!(
        neurons(&built[0].creature),
        "new-1 0.05 TANH, a 0.1, b 0.2 RELU, output-0 0.2"
    );
}

/// A creature with `count` unconnected pairs, and a synapse proposed for each.
fn combinations_of(count: usize) -> usize {
    let every = |row: fn(usize) -> String| (0..count).map(row).collect::<Vec<_>>().join(", ");
    let base = network(
        count + 1,
        &format!("{}, output-0 0", every(|at| format!("h{at} 0.1"))),
        &every(|at| format!("input-{at}>h{at} 0.5, h{at}>output-0 0.5")),
    );
    let proposals: Vec<_> = (0..count)
        .map(|at| synapse(&format!("input-{count}"), &format!("h{at}"), 0.2))
        .collect();
    let built = together(&base, &[("addHelpfulSynapses", &proposals)]);
    let made: BTreeSet<_> = differences(&base, &built).into_iter().collect();
    assert_eq!(made.len(), built.len(), "none is made twice");
    built.len()
}

/// With more than a few, not every two and every three are tried, but always all
/// and all but one.
#[test]
fn there_is_an_end_to_the_combinations() {
    assert_eq!(combinations_of(1), 0);
    assert_eq!(combinations_of(2), 1);
    assert_eq!(combinations_of(3), 1 + 3);
    assert_eq!(combinations_of(4), 1 + 6 + 4);
    assert_eq!(combinations_of(5), 1 + 10 + 10 + 5);
    // Two out of ten and three out of eight.
    assert_eq!(combinations_of(12), 1 + 45 + 56 + 12);
}

/// The descriptions end up in commit messages.
#[test]
fn a_combination_says_what_it_does() {
    let add_neuron = [new_neuron("input-1", "a", [0.6, 0.7, 0.05], "TANH")];
    let add_neurons = [
        add_neuron[0].clone(),
        new_neuron("input-2", "a", [0.6, 0.7, 0.05], "TANH"),
    ];
    let add_synapse = [synapse("input-1", "a", 0.11)];
    let squash = [new_squash("b", "RELU", "IDENTITY")];
    let squashes = [squash[0].clone(), new_squash("a", "RELU", "IDENTITY")];
    let remove_synapse = [synapse("input-0", "output-0", 0.3)];
    let removal = [weak("c")];
    let (neurons, synapses) = ("addHelpfulNeurons", "addHelpfulSynapses");
    let (less, other) = ("removeHarmfulSynapse", "candidateSquashes");
    type Proposals<'a> = [(&'a str, &'a [JsonObject])];
    let cases: [(&Proposals, &str); 7] = [
        (&[(neurons, &add_neurons)], "🧬 Added 2 neurons"),
        (&[(other, &squashes)], "🎭 Changed 2 activation functions"),
        (
            &[(neurons, &add_neuron), (synapses, &add_synapse)],
            "🌱 Expanded network with new structure",
        ),
        (
            &[(synapses, &add_synapse), (less, &remove_synapse)],
            "🦋 Restructured network: pruned and expanded",
        ),
        (
            &[(less, &remove_synapse), (other, &squash)],
            "⚡ Optimised network structure and activations",
        ),
        (
            &[(less, &remove_synapse), ("removalCandidates", &removal)],
            "✂️ Pruned 2 low-impact neurons",
        ),
        (
            &[
                (neurons, &add_neuron),
                (other, &squash),
                (less, &remove_synapse),
            ],
            "🏆 Restructured network: pruned and expanded",
        ),
    ];
    for (proposals, description) in cases {
        let built = together(&wide(), proposals);
        assert_eq!(descriptions(&built)[0], description);
    }

    // A discovery has one synapse to remove, so these are of two.
    let base = wide();
    let without = |from: &str| {
        let harmful = [synapse(from, "output-0", 0.3)];
        build(&base, &[(less, &harmful)], true).remove(0)
    };
    let built = combine(&base, &[without("input-0"), without("c")]);
    assert_eq!(descriptions(&built), ["✂️ Removed 2 synapses"]);
    assert_eq!(
        super::synapses(&built[0].creature),
        "input-0>a 0.5, input-1>b 0.6, a>output-0 0.8, b>output-0 0.9"
    );
}

/// Such as when what heard a neuron listens to an input in its place.
#[test]
fn what_took_the_place_of_a_neuron_comes_along() {
    let base = network(
        2,
        "a 0.1, b 0.2, c 0.3, d 0.4, output-0 0",
        "input-0>a 0.5, input-1>b 0.6, a>c 0.7, b>d 0.8, c>output-0 0.9, d>output-0 1",
    );
    let without = |neurons, synapses| Built {
        creature: network(2, neurons, synapses),
        change: change("remove-low-impact"),
    };
    let b = without(
        "a 0.1, c 0.3, d 0.4, output-0 0",
        "input-0>a 0.5, a>c 0.7, c>output-0 0.9, d>output-0 1, input-1>d 0.45",
    );
    let c = without(
        "a 0.1, b 0.2, d 0.4, output-0 0",
        "input-0>a 0.5, input-1>b 0.6, b>d 0.8, d>output-0 1, a>output-0 0.35",
    );
    let built = combine(&base, &[b, c]);
    assert_eq!(built.len(), 1);
    assert_network(
        &built[0].creature,
        [
            "a 0.1, d 0.4, output-0 0",
            "input-0>a 0.5, d>output-0 1, input-1>d 0.45, a>output-0 0.35",
        ],
    );
}

fn change(change_type: &str) -> JsonObject {
    json(&format!(
        r#"{{"type":"{change_type}","description":"{change_type}"}}"#
    ))
}

/// New neurons that lead to each other keep their order.
#[test]
fn a_chain_of_new_neurons_keeps_its_order() {
    let base = forward(
        2,
        "a 0.1, output-0 0",
        "input-0>a 0.5, a>output-0 0.8, input-1>output-0 0.3",
    );
    let longer = Built {
        creature: forward(
            2,
            "n 0.2, m 0.3, a 0.1, output-0 0",
            "input-0>n 0.4, n>m 0.5, m>a 0.6, input-0>a 0.5, a>output-0 0.8, \
             input-1>output-0 0.3",
        ),
        change: change("add-neurons"),
    };
    let shorter = build(
        &base,
        &[(
            "removeHarmfulSynapse",
            &[synapse("input-1", "output-0", 0.3)],
        )],
        true,
    );
    let built = combine(&base, &[longer, shorter.into_iter().next().expect("one")]);
    assert_eq!(built.len(), 1);
    assert!(built[0].creature.structure().forward_only);
    assert_network(
        &built[0].creature,
        [
            "n 0.2, m 0.3, a 0.1, output-0 0",
            "input-0>n 0.4, n>m 0.5, m>a 0.6, input-0>a 0.5, a>output-0 0.8",
        ],
    );
}

/// A creature that runs forwards takes nothing back from one that does not.
#[test]
fn what_leads_backwards_is_not_taken_over() {
    let neurons = "a 0.1, b 0.2, output-0 0";
    let synapses = "input-0>a 0.5, a>b 0.4, b>output-0 0.8, input-0>output-0 0.3";
    let base = forward(1, neurons, synapses);
    let looped = Built {
        creature: network(
            1,
            "n 0.4, a 0.1, b 0.2, output-0 0",
            &format!("{synapses}, input-0>n 0.6, n>output-0 0.7, b>n 0.123"),
        ),
        change: change("add-neurons"),
    };
    let shorter = [synapse("input-0", "output-0", 0.3)];
    let shorter = build(&base, &[("removeHarmfulSynapse", &shorter)], true).remove(0);
    let built = combine(&base, &[looped, shorter]);
    assert_eq!(built.len(), 1);
    assert!(built[0].creature.structure().forward_only);
    assert_network(
        &built[0].creature,
        [
            "n 0.4, a 0.1, b 0.2, output-0 0",
            "input-0>a 0.5, a>b 0.4, b>output-0 0.8, input-0>n 0.6, n>output-0 0.7",
        ],
    );
}

/// Such a candidate is broken, and says so before it is combined with anything.
#[test]
fn a_creature_that_runs_forwards_cannot_hold_a_loop() {
    let base = forward(1, "a 0.1, output-0 0", "input-0>a 0.5, a>output-0 0.8");
    let mut export = json(&base.to_json().expect("text"));
    let Some(JsonValue::Array(synapses)) = export.get_mut("synapses") else {
        panic!("a creature has synapses");
    };
    synapses.push(JsonValue::Object(json(
        r#"{"fromUUID":"a","toUUID":"a","weight":1}"#,
    )));
    let text = JsonValue::Object(export).to_string();
    let refused = Creature::from_json(&text).expect_err("a loop").to_string();
    assert!(refused.contains("Recurrent synapse 1->1"), "{refused}");
}

/// A success as the search over a whole population reports it.
fn success(kind: &str, details: &str, what: &str) -> JsonObject {
    json(&format!(
        r#"{{"type":"{kind}","description":"{kind}","{details}":{{{what}}}}}"#
    ))
}

fn kept(successes: &[(JsonObject, f64)]) -> Vec<usize> {
    let successes = successes.iter().map(|(change, score_delta)| Success {
        change,
        score_delta: *score_delta,
    });
    prune_successes(&successes.collect::<Vec<_>>())
}

/// Two changes of one place cannot both be made.
#[test]
fn of_changes_to_one_place_only_the_best_is_kept() {
    let (here, there) = (ends("a", "b"), ends("a", "c"));
    let (x, y) = (r#""neuronUuid":"x""#, r#""neuronUuid":"y""#);
    for (kind, details, one, other) in [
        ("add-synapses", "synapseCandidate", &*here, &*there),
        ("add-neurons", "neuronDetails", &here, &there),
        ("remove-synapse", "synapseDetails", &here, &there),
        ("change-squash", "squashCandidate", x, y),
        ("remove-low-impact", "removalCandidate", x, y),
        ("remove-neuron", "harmfulNeuronCandidate", x, y),
    ] {
        let of = |what| success(kind, details, what);
        let successes = [
            (of(one), 0.1),
            (of(other), 0.2),
            (of(one), 0.3),
            (of(one), 0.2),
        ];
        assert_eq!(kept(&successes), [2, 1], "{kind}");
    }
    // Whatever the reason, a neuron can only go once.
    let successes = [
        (success("remove-low-impact", "removalCandidate", x), 0.1),
        (success("remove-neuron", "harmfulNeuronCandidate", x), 0.2),
    ];
    assert_eq!(kept(&successes), [1]);
}

/// The best come first, so that they are in the most combinations.
#[test]
fn the_best_come_first() {
    let (x, y) = (r#""neuronUuid":"x""#, r#""neuronUuid":"y""#);
    let squash = |what| success("change-squash", "squashCandidate", what);
    let link = success("add-synapses", "synapseCandidate", &ends("a", "b"));
    let plan = success(
        "coordinated-structural",
        "coordinatedStructuralCandidate",
        "",
    );
    let successes = [
        (squash(x), 0.1),
        (link, 0.4),
        (squash(y), 0.1),
        (plan.clone(), 0.2),
        (plan, 0.3),
    ];
    assert_eq!(kept(&successes), [1, 4, 3, 0, 2]);
}

/// A large creature takes long to change, so what combinations begin with alike
/// is made once. A kind of change that is not known is said to be so each time
/// that it is tried.
#[test]
fn what_combinations_begin_with_is_made_once() {
    let base = wide();
    let unknown = Built {
        creature: base.clone(),
        change: change("polish"),
    };
    let successes = vec![unknown; 5];
    let (built, lines) = at_work(|shop| shop.combine_successes(&base, &successes));
    assert!(built.is_empty());
    // How many combinations of 5 begin with 1, 2, 3, 4 and 5 changes of their own.
    // Each by itself would be 5 + 10 × 2 + 10 × 3 + 5 × 4 = 75.
    assert_eq!(lines.len(), 4 + 10 + 10 + 5 + 1);
}
