//! Which candidates a discovery leads to.

use std::fs;

use neat_ai::discovery::success_cache::{Removal, successful_removals};

use super::*;

/// One proposal of each kind, and two of some.
fn everything() -> [(&'static str, Vec<JsonObject>); 7] {
    let plan = json(
        r#"{"expectedCreatureScoreGain":0.02,"operations":[
            {"type":"setBias","neuronUuid":"a","bias":0.9}]}"#,
    );
    [
        (
            "addHelpfulNeurons",
            vec![new_neuron("input-1", "output-0", [0.6, 0.7, 0.05], "TANH")],
        ),
        (
            "addHelpfulSynapses",
            vec![
                valued_synapse("input-1", "a", 0.11, 0.01),
                valued_synapse("input-2", "b", 0.12, 0.04),
            ],
        ),
        (
            "removeHarmfulSynapse",
            vec![synapse("input-0", "output-0", 0.3)],
        ),
        (
            "candidateSquashes",
            vec![new_squash("a", "RELU", "IDENTITY")],
        ),
        (
            "removeHarmfulNeurons",
            vec![harmful("c", 0.5), harmful("b", 0.5)],
        ),
        ("removalCandidates", vec![weak("a"), weak("b")]),
        ("coordinatedStructuralCandidates", vec![plan]),
    ]
}

fn build_everything(singles_only: bool) -> Vec<Built> {
    let everything = everything();
    let proposals: Vec<_> = everything
        .iter()
        .map(|(name, list)| (*name, list.as_slice()))
        .collect();
    build(&wide(), &proposals, singles_only)
}

fn differences(base: &Creature, built: &[Built]) -> Vec<String> {
    let creatures = built.iter().map(|built| &built.creature);
    creatures.map(|made| difference(base, made)).collect()
}

const OF_EACH: [[&str; 2]; 9] = [
    [
        "add-neurons: 💡 Added neuron input-1 -> TANH -> output-0 0.03 10",
        "+new-1 0.05 TANH, +input-1>new-1 0.6, +new-1>output-0 0.7",
    ],
    [
        "coordinated-structural: 📐 Set neuron bias a 0.02 -",
        "-a 0.1, +a 0.9",
    ],
    [
        "add-synapses: 🔗 Added helpful synapse input-1 -> a 0.01 10",
        "+input-1>a 0.11",
    ],
    [
        "add-synapses: 🔗 Added helpful synapse input-2 -> b 0.04 10",
        "+input-2>b 0.12",
    ],
    [
        "remove-synapse: ✂️ Removed harmful synapse input-0 -> output-0 0.03 10",
        "-input-0>output-0 0.3",
    ],
    [
        "change-squash: 🎨 Changed activation function for a (IDENTITY -> RELU expected: 5.0%) 0.05 -",
        "-a 0.1, +a 0.1 RELU",
    ],
    [
        // Only the most harmful one goes, and it is made up for: 0.5 × 0.4.
        "remove-neuron: 💀 Removed harmful neuron c (error: 5.00e-1) 0.1 20",
        "-c 0.3, -output-0 0, -input-2>c 0.7, -c>output-0 0.4, +output-0 0.2",
    ],
    [
        "remove-low-impact: 🪶 Removed neuron a (impact: 1.00e-2) - -",
        "-a 0.1, -input-0>a 0.5, -a>output-0 0.8",
    ],
    [
        "remove-low-impact: 🪶 Removed neuron b (impact: 1.00e-2) - -",
        "-b 0.2, -input-1>b 0.6, -b>output-0 0.9",
    ],
];

/// Each holds one change and nothing of the others. A neuron of low impact goes
/// to make the creature smaller, so nothing is said of a better score.
#[test]
fn each_proposal_makes_a_candidate() {
    let built = build_everything(true);
    assert_eq!(summary(&built), OF_EACH.map(|[summary, _]| summary));
    assert_eq!(
        differences(&wide(), &built),
        OF_EACH.map(|[_, difference]| difference)
    );
}

#[test]
fn proposals_are_also_tried_together() {
    let mut built = build_everything(false);
    // A candidate of one proposal carries it along.
    let single = |change: &JsonObject| change.iter().any(|(name, _)| name.ends_with("Candidate"));
    built.retain(|built| !single(&built.change));
    assert_eq!(
        summary(&built),
        [
            "add-neurons: 💡 Added 1 helpful neuron 0.03 10",
            "add-synapses: 🔗 Added 2 helpful synapses 0.025 20",
            "combo-add-remove: 🔧 Removed harmful synapse and added 2 discovered helpful synapses - -",
            OF_EACH[5][0],
            "combo-add-change: ⚡ Added 2 helpful synapses and updated 1 neuron activation - -",
            "combo-all: 🏗️ Combined all discovery changes (add-neurons: 1, add-synapses: 2, \
             change-squash: 1, remove-neuron: 2, remove-synapse) - -",
            "combo-best-of-category: ⭐ Combined best discovery changes (add-neurons: 1, \
             add-synapses: 1, change-squash: 1, remove-neuron: 1, remove-synapse) - -",
        ]
    );
    let squash = OF_EACH[5][1];
    let synapses = "+input-1>a 0.11, +input-2>b 0.12";
    let gone = "-c 0.3, -output-0 0, -input-0>output-0 0.3, -input-2>c 0.7, -c>output-0 0.4";
    assert_eq!(
        differences(&wide(), &built),
        [
            "+new-1 0.05 TANH, +input-1>new-1 0.6, +new-1>output-0 0.7",
            synapses,
            &format!("-input-0>output-0 0.3, {synapses}"),
            squash,
            &format!("{squash}, {synapses}"),
            &format!(
                "-a 0.1, {gone}, +a 0.1 RELU, +new-3 0.05 TANH, +output-0 0.2, +input-1>a 0.11, \
                 +input-1>new-3 0.6, +input-2>b 0.12, +new-3>output-0 0.7"
            ),
            // The better of the two synapses.
            &format!(
                "-a 0.1, {gone}, +a 0.1 RELU, +new-4 0.05 TANH, +output-0 0.2, \
                 +input-1>new-4 0.6, +input-2>b 0.12, +new-4>output-0 0.7"
            ),
        ]
    );
}

#[test]
fn nothing_proposed_makes_no_candidate() {
    assert!(build(&wide(), &[], false).is_empty());
    let unknown = [weak("ghost")];
    assert!(build(&wide(), &[("removalCandidates", &unknown)], false).is_empty());
}

#[test]
fn a_change_of_one_kind_is_no_combination() {
    let squashes = [
        new_squash("a", "RELU", "IDENTITY"),
        new_squash("b", "TANH", "IDENTITY"),
    ];
    let built = build(&wide(), &[("candidateSquashes", &squashes)], false);
    let made = differences(&wide(), &built);
    let (a, b) = ("-a 0.1, +a 0.1 RELU", "-b 0.2, +b 0.2 TANH");
    assert_eq!(made, ["-a 0.1, -b 0.2, +a 0.1 RELU, +b 0.2 TANH", a, b]);
}

/// A real creature, where one neuron had all but died.
#[test]
fn a_neuron_that_says_next_to_nothing_can_go() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/data/crippled-removal.json"
    );
    let base = creature(&fs::read_to_string(path).expect("the file"));
    let mut proposal = weak("candidate-for-removal");
    proposal.insert("impact", JsonValue::Number(1e-24));
    let built = build(&base, &[("removalCandidates", &[proposal])], false);
    let [line] = &summary(&built)[..] else {
        panic!("one candidate, not {}", built.len());
    };
    assert_eq!(
        line,
        "remove-low-impact: 🪶 Removed neuron -removal (impact: 1.00e-24) - -"
    );
    let gone = difference(&base, &built[0].creature);
    assert_eq!(
        gone,
        "-candidate-for-removal 0.5 RELU, -input-0>candidate-for-removal 0, \
         -candidate-for-removal>output-0 0"
    );
}

/// Removals that helped elsewhere, such as in the family of this creature.
fn remove_as_before(uuids: &[&str]) -> Vec<Built> {
    let removals = uuids.iter().zip(1..).map(|(uuid, at)| Removal {
        neuron_uuid: (*uuid).to_string(),
        score_delta: 1.0 / f64::from(at),
        candidate_score: 1.0,
        original_score: 0.5,
        timestamp: String::new(),
    });
    let removals: Vec<_> = removals.collect();
    let nothing = JsonObject::from_pairs([]);
    at_work(|shop| shop.build(&wide(), &nothing, &removals, true)).0
}

#[test]
fn what_others_did_better_without_goes_in_twos_and_threes() {
    for too_few in [&[][..], &["a"], &["ghost", "phantom"], &["ghost", "a"]] {
        assert!(remove_as_before(too_few).is_empty());
    }
    let line = |uuids: &str| {
        let count = uuids.split(", ").count();
        format!("cache-informed-removal: 🗂️ Removed {count} neurons (cache-informed: {uuids}) - -")
    };
    let two = remove_as_before(&["ghost", "b", "a"]);
    assert_eq!(summary(&two), [line("b, a")]);
    assert_eq!(neurons(&two[0].creature), "c 0.3, output-0 0");

    let three = remove_as_before(&["a", "b", "c"]);
    let groups = ["a, b", "a, c", "b, c", "a, b, c"];
    assert_eq!(summary(&three), groups.map(line));
    let left = three.iter().map(|built| neurons(&built.creature));
    assert_eq!(
        left.collect::<Vec<_>>(),
        [
            "c 0.3, output-0 0",
            "b 0.2, output-0 0",
            "a 0.1, output-0 0",
            "output-0 0"
        ]
    );
}

#[test]
fn a_cache_without_successes_removes_nothing() {
    let empty = tempfile::tempdir().expect("a folder");
    for folder in [empty.path(), &empty.path().join("missing")] {
        assert!(successful_removals(folder).expect("a list").is_empty());
    }
}

/// With many to choose from, some are chosen, and always the same.
#[test]
fn the_same_removals_lead_to_the_same_candidates() {
    let uuids: Vec<_> = (0..8).map(|at| format!("h{at}")).collect();
    let neurons: Vec<_> = uuids.iter().map(|uuid| format!("{uuid} 0.1")).collect();
    let synapses = uuids
        .iter()
        .map(|uuid| format!("input-0>{uuid} 0.5, {uuid}>output-0 0.5"));
    let base = network(
        1,
        &format!("{}, output-0 0", neurons.join(", ")),
        &synapses.collect::<Vec<_>>().join(", "),
    );
    let removals = uuids.iter().map(|uuid| Removal {
        neuron_uuid: uuid.clone(),
        score_delta: 0.5,
        candidate_score: 1.0,
        original_score: 0.5,
        timestamp: String::new(),
    });
    let removals: Vec<_> = removals.collect();
    let nothing = JsonObject::from_pairs([]);
    let build = || summary(&at_work(|shop| shop.build(&base, &nothing, &removals, true)).0);
    let built = build();
    assert_eq!(built.len(), 10 + 6);
    assert_eq!(built, build());
}
