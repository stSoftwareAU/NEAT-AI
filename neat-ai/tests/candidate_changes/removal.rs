//! Taking a synapse or a neuron away.

use neat_ai::discovery::construction::{LIMIT, Reason};
use neat_core::Creature;

use super::*;

/// Two hidden neurons side by side.
fn pair() -> Creature {
    network(
        2,
        "a 0.1, b 0.2, output-0 0",
        "input-0>a 0.2, input-1>b 0.3, a>output-0 0.25, b>output-0 0.35",
    )
}

/// `base` without the synapse `from` to `to`.
fn cut(base: &Creature, from: &str, to: &str) -> Creature {
    made(|shop| shop.remove_synapse(base, &synapse(from, to, 0.0)))
}

/// A proposal with the remedy that error analysis worked out.
fn remedied(mut proposal: JsonObject, compensation: &str) -> JsonObject {
    proposal.insert("compensation", JsonValue::Object(json(compensation)));
    proposal
}

#[test]
fn a_synapse_goes_and_nothing_else() {
    let base = network(
        2,
        "h 0.1, output-0 0",
        "input-0>h 0.5, input-1>h -0.3, h>output-0 0.8",
    );
    let left = cut(&base, "input-1", "h");
    assert_network(
        &left,
        ["h 0.1, output-0 0", "input-0>h 0.5, h>output-0 0.8"],
    );
    assert_eq!(creature_tag(&left, "approach"), Some("discovery"));
}

#[test]
fn a_synapse_that_is_not_there_cannot_go() {
    let base = pair();
    for (from, to) in [("input-0", "b"), ("ghost", "b"), ("a", "ghost")] {
        let proposal = synapse(from, to, 0.0);
        assert_nothing(|shop| shop.remove_synapse(&base, &proposal));
    }
}

/// A neuron that nothing hears goes too, and then the one before it.
#[test]
fn what_no_longer_leads_anywhere_goes_along() {
    let base = network(
        2,
        "a 0.1, b 0.2, c 0.3, output-0 0",
        "input-0>a 0.5, a>b 0.6, b>c 0.7, c>output-0 0.8, input-1>output-0 0.9",
    );
    let left = cut(&base, "c", "output-0");
    assert_network(&left, ["output-0 0", "input-1>output-0 0.9"]);
}

/// A neuron that is left with nothing but its own word keeps saying it.
#[test]
fn a_neuron_that_only_hears_itself_stays() {
    let base = network(
        2,
        "a 0.1, output-0 0",
        "input-0>a 0.5, a>a 0.3, a>output-0 0.7, input-1>output-0 0.4",
    );
    let left = cut(&base, "input-0", "a");
    assert_network(
        &left,
        [
            "a 0.1, output-0 0",
            "a>a 0.3, a>output-0 0.7, input-1>output-0 0.4",
        ],
    );
}

/// Each output keeps its place, whatever goes before it.
#[test]
fn the_outputs_keep_their_places() {
    let base = network(
        2,
        "a 0.1, b 0.2, output-0 0.3, output-1 0.4",
        "input-0>a 0.5, input-1>b 0.6, a>output-0 0.7, b>output-0 0.8, b>output-1 0.9",
    );
    let left = cut(&base, "a", "output-0");
    assert_network(
        &left,
        [
            "b 0.2, output-0 0.3, output-1 0.4",
            "input-1>b 0.6, b>output-0 0.8, b>output-1 0.9",
        ],
    );
}

#[test]
fn synapses_can_go_one_after_the_other() {
    let base = network(
        2,
        "hub 0.1, x 0.2, y 0.3, output-0 0",
        "input-0>hub 0.5, hub>x 0.6, hub>y 0.7, x>output-0 0.8, y>output-0 0.9, \
         input-1>output-0 0.4",
    );
    let first = cut(&base, "x", "output-0");
    assert_network(
        &first,
        [
            "hub 0.1, y 0.3, output-0 0",
            "input-0>hub 0.5, hub>y 0.7, y>output-0 0.9, input-1>output-0 0.4",
        ],
    );
    let second = cut(&first, "y", "output-0");
    assert_network(&second, ["output-0 0", "input-1>output-0 0.4"]);
}

/// A neuron that hears nothing any more always says the same, and it goes on
/// saying it.
#[test]
fn a_neuron_that_hears_nothing_any_more_stays() {
    let base = network(
        2,
        "a 0.1, b 0.2, output-0 0",
        "input-0>a 0.5, a>b 0.6, b>output-0 0.8, input-1>output-0 0.9",
    );
    let left = cut(&base, "a", "b");
    assert_network(
        &left,
        ["b 0.2, output-0 0", "b>output-0 0.8, input-1>output-0 0.9"],
    );
}

#[test]
fn a_neuron_that_goes_is_made_up_for() {
    let base = network(
        2,
        "a 0.1, b 0.2, output-0 0.1",
        "input-0>a 0.5, input-1>b 0.6, a>output-0 0.75, b>output-0 0.3",
    );
    let proposals = [
        (harmful("a", 0.2), Reason::Harmful),
        (weak_saying("a", 0.2), Reason::LowImpact),
    ];
    for (proposal, reason) in proposals {
        let left = made(|shop| shop.remove_neuron(&base, &proposal, reason));
        // 0.1 + 0.2 × 0.75
        assert_network(
            &left,
            ["b 0.2, output-0 0.25", "input-1>b 0.6, b>output-0 0.3"],
        );
    }
}

/// With `x` gone, `t` hears nothing any more. So it always says 1, and its
/// synapse carries (-0.1 - 1.2 × 0.4) × 0.25.
#[test]
fn every_neuron_that_heard_it_is_made_up_for() {
    let base = network(
        2,
        "x 0.25, t -0.1, output-0 0.05",
        "input-0>x 1, x>t -1.2, x>output-0 0.5, t>output-0 0.25, input-1>output-0 -0.25",
    );
    let left = made(|shop| shop.remove_neuron(&base, &weak_saying("x", 0.4), Reason::LowImpact));
    // 0.05 + 0.4 × 0.5
    assert_network(
        &left,
        [
            "t 1, output-0 0.25",
            "t>output-0 -0.145, input-1>output-0 -0.25",
        ],
    );
}

#[test]
fn a_neuron_that_nothing_hears_goes_without_a_trace() {
    let base = network(
        2,
        "lost 0.5 RELU, output-0 0",
        "input-0>lost 0.1, input-1>output-0 1",
    );
    let proposal = weak_saying("lost", 123.456);
    let left = made(|shop| shop.remove_neuron(&base, &proposal, Reason::LowImpact));
    assert_network(&left, ["output-0 0", "input-1>output-0 1"]);
}

#[test]
fn an_output_and_an_unknown_neuron_stay() {
    let base = pair();
    for uuid in ["output-0", "ghost", "input-0"] {
        let (bad, low) = (harmful(uuid, 0.5), weak_saying(uuid, 0.5));
        assert_nothing(|shop| shop.remove_neuron(&base, &bad, Reason::Harmful));
        assert_nothing(|shop| shop.remove_neuron(&base, &low, Reason::LowImpact));
    }
}

/// Without knowing what it says, a harmful neuron cannot be made up for, so it
/// stays. One that hardly matters goes all the same, and is reported.
#[test]
fn a_neuron_that_was_not_measured() {
    let base = pair();
    for unknown in [f64::NAN, f64::INFINITY] {
        let mut bad = harmful("a", 0.0);
        bad.insert("averageActivation", JsonValue::Number(unknown));
        assert_nothing(|shop| shop.remove_neuron(&base, &bad, Reason::Harmful));
        for low in [weak("a"), weak_saying("b", 0.5)] {
            let mut low = low;
            low.insert("neuronUuid", JsonValue::String("a".to_string()));
            low.insert("meanActivation", JsonValue::Number(unknown));
            let (left, lines) = at_work(|shop| shop.remove_neuron(&base, &low, Reason::LowImpact));
            assert_network(
                &left.expect("it hardly matters"),
                ["b 0.2, output-0 0", "input-1>b 0.3, b>output-0 0.35"],
            );
            assert!(lines[0].contains("NO_STATISTICS"), "{lines:?}");
        }
    }
}

/// What becomes too large to add up exactly is held at the limit.
#[test]
fn nothing_grows_past_the_limit() {
    let base = network(
        2,
        "feeder 0.1, stranded 1e10, other 0.3, output-0 0",
        "input-0>feeder 0.4, feeder>stranded 0.5, stranded>output-0 1e10, \
         input-1>other 0.7, other>output-0 0.8",
    );
    let left =
        made(|shop| shop.remove_neuron(&base, &weak_saying("feeder", 0.5), Reason::LowImpact));
    let limit = format!("stranded>output-0 {LIMIT}, input-1>other 0.7, other>output-0 0.8");
    assert_network(&left, ["stranded 1, other 0.3, output-0 0", &limit]);
}

#[test]
fn a_remedy_goes_to_the_neuron_that_says_much_the_same() {
    let base = pair();
    let proposal = remedied(
        harmful("a", 0.5),
        r#"{"removeNeuronCompensation":{"survivorNeuronUuid":"b",
            "targetNeuronUuid":"output-0","deltaWeight":0.4}}"#,
    );
    let left = made(|shop| shop.remove_neuron(&base, &proposal, Reason::Harmful));
    // 0.35 + 0.4, and what it says on average, 0.5 × 0.25, just once.
    assert_network(
        &left,
        ["b 0.2, output-0 0.125", "input-1>b 0.3, b>output-0 0.75"],
    );
}

#[test]
fn a_remedy_for_a_neuron_that_always_says_the_same() {
    let base = pair();
    let proposal = remedied(
        weak_saying("a", 24.0),
        r#"{"constantNeuronBiasFold":{"foldedTargets":[
            {"targetNeuronUuid":"output-0","biasDelta":6}]}}"#,
    );
    let left = made(|shop| shop.remove_neuron(&base, &proposal, Reason::LowImpact));
    assert_network(
        &left,
        ["b 0.2, output-0 6", "input-1>b 0.3, b>output-0 0.35"],
    );
}

#[test]
fn what_is_remembered_of_the_neuron_goes_with_it() {
    let base = remembering(
        &pair(),
        r#"{"generation":3,"score":-0.5,"biases":{"b":0.2},
            "weights":[{"fromUUID":"b","toUUID":"output-0","weight":0.35}],
            "ancestry":[{"generation":2,"score":-0.6,"biases":{"a":0.1,"b":0.21},
                "weights":[{"fromUUID":"a","toUUID":"output-0","weight":0.24}]}]}"#,
    );
    for (proposal, reason) in [
        (harmful("a", 0.1), Reason::Harmful),
        (weak_saying("a", 0.1), Reason::LowImpact),
    ] {
        let left = made(|shop| shop.remove_neuron(&base, &proposal, reason));
        assert_valid(&left);
        let memory = JsonValue::Object(left.memetic().expect("a memory").clone());
        assert_eq!(
            memory.to_string(),
            r#"{"generation":3,"score":-0.5,"biases":{"b":0.2},"weights":[{"fromUUID":"b","toUUID":"output-0","weight":0.35}],"ancestry":[{"generation":2,"score":-0.6,"biases":{"b":0.21},"weights":[]}]}"#
        );
    }
}

/// Without its constant every branch of the `IF` would say something else.
#[test]
fn a_constant_that_an_if_hears_stays() {
    let mut base: serde_json::Value = serde_json::from_str(
        &network(
            1,
            "limit 1, yes 1, no 1, if 0 IF, output-0 0",
            "input-0>if 1 condition, limit>if -0.4 condition, yes>if 0.65 positive, \
             no>if -0.45 negative, if>output-0 1",
        )
        .to_json()
        .expect("text"),
    )
    .expect("JSON");
    for neuron in base["neurons"]
        .as_array_mut()
        .expect("neurons")
        .iter_mut()
        .take(3)
    {
        neuron["type"] = "constant".into();
        neuron.as_object_mut().expect("a neuron").remove("squash");
    }
    let base = creature(&base.to_string());
    assert_valid(&base);
    for constant in ["limit", "yes", "no"] {
        assert_nothing(|shop| {
            shop.remove_neuron(&base, &weak_saying(constant, 1.0), Reason::LowImpact)
        });
    }
}

#[test]
fn a_removal_keeps_the_tags() {
    let mut base = pair();
    base.tags_mut().set("ancestor", "seed");
    base.synapse_tags_mut("b", "output-0", SynapseType::Standard)
        .expect("a synapse")
        .set("path", "old");
    for left in [
        cut(&base, "input-0", "a"),
        made(|shop| shop.remove_neuron(&base, &weak_saying("a", 0.1), Reason::LowImpact)),
    ] {
        let read = creature(&left.to_json().expect("text"));
        assert_eq!(creature_tag(&read, "ancestor"), Some("seed"));
        assert_eq!(synapse_tag(&read, "b", "output-0", "path"), Some("old"));
    }
}
