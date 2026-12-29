//! Several small steps that only help together.

use neat_core::Creature;

use super::*;

/// A step for the synapse `from` to `to`.
fn link(kind: &str, from: &str, to: &str, weight: f64) -> String {
    let ends = ends(from, to);
    format!(r#"{{"type":"{kind}",{ends},"weight":{weight}}}"#)
}

/// A step for a neuron, with whatever else that step takes.
fn at(kind: &str, neuron: &str, rest: &str) -> String {
    format!(r#"{{"type":"{kind}","neuronUuid":"{neuron}"{rest}}}"#)
}

/// A step that adds a hidden neuron.
fn add(neuron: &str, bias: f64, before: Option<&str>) -> String {
    let before = before.map(|before| format!(r#","insertBeforeNeuronUuid":"{before}""#));
    let before = before.unwrap_or_default();
    let rest = format!(r#","neuronType":"hidden","squash":"TANH","bias":{bias}{before}"#);
    at("addNeuron", neuron, &rest)
}

fn coordinate(base: &Creature, steps: &[String]) -> Creature {
    let plan = json(&format!(r#"{{"operations":[{}]}}"#, steps.join(",")));
    let (made, _) = at_work(|shop| shop.apply_coordinated(base, &plan));
    made.expect("a creature")
}

#[track_caller]
fn assert_same(a: &Creature, b: &Creature) {
    assert_network(a, [&neurons(b), &synapses(b)]);
}

/// One input to one output, by way of `a`, and straight.
fn line() -> Creature {
    forward(
        1,
        "a 0.1, output-0 0",
        "input-0>a 0.5, a>output-0 0.6, input-0>output-0 0.7",
    )
}

/// The same work done by one neuron less.
#[test]
fn synapses_are_led_around_in_one_change() {
    let base = forward(
        1,
        "a 0.1, b 0.2, output-0 0",
        "input-0>a 0.9, a>b 0.25, b>output-0 0.5, input-0>output-0 0.7",
    );
    let steps = [
        link("removeSynapse", "a", "b", 0.0),
        link("removeSynapse", "input-0", "output-0", 0.0),
        link("addSynapse", "input-0", "b", 0.3),
        link("addSynapse", "a", "output-0", 0.4),
    ];
    let changed = coordinate(&base, &steps);
    let expected = "input-0>a 0.9, input-0>b 0.3, a>output-0 0.4, b>output-0 0.5";
    assert_network(&changed, ["a 0.1, b 0.2, output-0 0", expected]);
    assert_same(&coordinate(&changed, &steps), &changed);
}

#[test]
fn a_weight_is_set_where_there_is_a_synapse() {
    let base = network(
        1,
        "a 0.1, output-0 0",
        "input-0>a 0.5, a>output-0 0.6 positive, input-0>output-0 0.7",
    );
    let set = link("setWeight", "a", "output-0", 0.9);
    let changed = coordinate(&base, std::slice::from_ref(&set));
    let expected = "input-0>a 0.5, a>output-0 0.9 positive, input-0>output-0 0.7";
    assert_network(&changed, [&neurons(&base), expected]);
    assert_same(&coordinate(&changed, &[set]), &changed);

    let missing = link("setWeight", "output-0", "a", 0.9);
    assert_same(&coordinate(&base, &[missing]), &base);
}

#[test]
fn a_creature_that_runs_forwards_takes_no_step_back() {
    let base = line();
    let back = link("addSynapse", "output-0", "a", 0.3);
    let around = link("addSynapse", "a", "a", 0.3);
    assert_same(&coordinate(&base, &[back.clone(), around]), &base);

    let free = network(1, &neurons(&base), &synapses(&base));
    let changed = coordinate(&free, &[back]);
    assert!(synapses(&changed).contains("output-0>a 0.3"));
}

#[test]
fn a_plan_without_steps_changes_nothing() {
    assert_same(&coordinate(&line(), &[]), &line());
}

#[test]
fn a_neuron_goes_in_where_the_plan_says() {
    let steps = [
        add("n", 0.2, Some("a")),
        link("addSynapse", "input-0", "n", 0.3),
        link("addSynapse", "n", "a", 0.4),
    ];
    assert_network(
        &coordinate(&line(), &steps),
        [
            "n 0.2 TANH, a 0.1, output-0 0",
            "input-0>a 0.5, a>output-0 0.6, input-0>output-0 0.7, input-0>n 0.3, n>a 0.4",
        ],
    );
}

/// Going forwards only, a neuron cannot stand just anywhere.
#[test]
fn a_neuron_whose_place_is_gone() {
    let steps = [
        add("n", 0.2, Some("ghost")),
        link("addSynapse", "input-0", "n", 0.3),
        link("addSynapse", "n", "output-0", 0.4),
    ];
    assert_same(&coordinate(&line(), &steps), &line());

    let free = network(1, &neurons(&line()), &synapses(&line()));
    let changed = coordinate(&free, &steps);
    assert_eq!(neurons(&changed), "a 0.1, n 0.2 TANH, output-0 0");
    assert_valid(&changed);
}

#[test]
fn a_neuron_that_is_there_already_is_brought_up_to_date() {
    let changed = coordinate(&line(), &[add("a", 0.4, None)]);
    assert_network(&changed, ["a 0.4 TANH, output-0 0", &synapses(&line())]);
}

#[test]
fn a_squash_and_a_bias_are_set() {
    let steps = [
        at("changeSquash", "a", r#","squash":"RELU""#),
        at("setBias", "a", r#","bias":-0.3"#),
        at("setBias", "ghost", r#","bias":1"#),
        at("changeSquash", "ghost", r#","squash":"RELU""#),
    ];
    let changed = coordinate(&line(), &steps);
    assert_network(&changed, ["a -0.3 RELU, output-0 0", &synapses(&line())]);
}

#[test]
fn a_neuron_goes_with_its_synapses() {
    let changed = coordinate(&line(), &[at("removeNeuron", "a", "")]);
    assert_network(&changed, ["output-0 0", "input-0>output-0 0.7"]);
    assert_same(
        &coordinate(&line(), &[at("removeNeuron", "ghost", "")]),
        &line(),
    );
}

/// The remedies of the plan make up for the neurons that it removes.
#[test]
fn a_plan_makes_up_for_what_it_removes() {
    let base = network(
        2,
        "a 0.1, b 0.2, output-0 0.3",
        "input-0>a 0.5, input-1>b 0.6, a>output-0 0.25, b>output-0 0.5",
    );
    let changed = |remedy: &str| {
        let plan = json(&format!(
            r#"{{"operations":[{}],{remedy}}}"#,
            at("removeNeuron", "a", "")
        ));
        let (made, _) = at_work(|shop| shop.apply_coordinated(&base, &plan));
        made.expect("a creature")
    };
    let survivor = changed(
        r#""removeNeuronCompensation":{"survivorNeuronUuid":"b",
            "targetNeuronUuid":"output-0","deltaWeight":3.0}"#,
    );
    assert_network(
        &survivor,
        ["b 0.2, output-0 0.3", "input-1>b 0.6, b>output-0 3.5"],
    );
    let folded = changed(
        r#""constantNeuronBiasFold":{"foldedTargets":[
            {"targetNeuronUuid":"output-0","biasDelta":6}]}"#,
    );
    assert_network(
        &folded,
        ["b 0.2, output-0 6.3", "input-1>b 0.6, b>output-0 0.5"],
    );
}

/// A synapse that is replaced step by step is still the same kind of synapse.
#[test]
fn a_synapse_with_a_new_weight_is_what_it_was() {
    let mut base = network(
        3,
        "if 0 IF, output-0 0",
        "input-0>if 0.5 condition, input-1>if 0.6 positive, input-2>if 0.7 negative, \
         if>output-0 1",
    );
    base.synapse_tags_mut("input-0", "if", SynapseType::Condition)
        .expect("a synapse")
        .set("why", "because");
    let led_back = [
        link("removeSynapse", "input-0", "if", 0.0),
        link("addSynapse", "input-0", "if", 0.9),
    ];
    let set = [link("setWeight", "input-0", "if", 0.9)];
    for steps in [&led_back[..], &set] {
        let changed = coordinate(&base, steps);
        assert_network(
            &changed,
            [
                "if 0 IF, output-0 0",
                "input-0>if 0.9 condition, input-1>if 0.6 positive, input-2>if 0.7 negative, \
                 if>output-0 1",
            ],
        );
        let tags = changed.synapse_tags("input-0", "if", SynapseType::Condition);
        assert_eq!(tags.expect("the synapse").get("why"), Some("because"));
    }
}

#[test]
fn nothing_is_remembered_of_what_went() {
    let small = forward(
        1,
        "a 0.1, b 0.2, output-0 0",
        "input-0>a 0.5, a>b 0.4, b>output-0 0.3, input-0>output-0 0.7",
    );
    let version = JsonValue::String("3.2.1".to_string());
    let small = with(&small, "semanticVersion", version);
    let base = |memetic| remembering(&small, memetic);
    let synapse = base(
        r#"{"generation":1,"score":0,"biases":{},
            "weights":[{"fromUUID":"a","toUUID":"b","weight":0.4}]}"#,
    );
    let neuron = base(r#"{"generation":1,"score":0,"biases":{"b":0.2},"weights":[]}"#);
    // With `b` gone, `a` leads nowhere and goes too.
    let orphan = base(r#"{"generation":1,"score":0,"biases":{"a":0.1},"weights":[]}"#);
    for (base, step) in [
        (synapse, link("removeSynapse", "a", "b", 0.0)),
        (neuron, at("removeNeuron", "b", "")),
        (orphan, at("removeNeuron", "b", "")),
    ] {
        let changed = coordinate(&base, &[step]);
        assert_valid(&changed);
        assert!(changed.memetic().is_none());
        let version = changed.structure().semantic_version.as_deref();
        assert_eq!(version, Some("3.2.1"));
        assert!(!synapses(&changed).contains("a>b"));
    }
}
