use neat_core::creature_load::LoadOptions;
use neat_core::magnitude_penalty::mean_magnitude_penalty;
use neat_core::mutate::MutationOperator::*;
use serde_json::{Value, json};

use super::*;
use crate::colour::Colours;
use crate::evolve::member::tests::small;
use crate::evolve::recorded::config;

/// Mutates with these `operators` as the options say, with numbers from this `seed`.
fn with(operators: &[MutationOperator], options: &Value, seed: u32) -> Mutator {
    let operators = Operators {
        operators: operators.to_vec(),
        squashes: None,
    };
    let numbers = Numbers::new(Some(seed));
    Mutator::new(&operators, &config(&options.to_string()), &numbers)
}

fn mutator(options: &Value) -> Mutator {
    with(&Operators::usual().operators, options, 3)
}

fn notes() -> Notes {
    Notes::new(false, Colours(false))
}

fn member(creature: &Value) -> Member {
    Member::new(Creature::from_json(&creature.to_string()).unwrap())
}

/// Two inputs, one hidden neuron that hears itself, and an output.
fn looping() -> Member {
    member(&json!({
        "input": 2,
        "output": 1,
        "forwardOnly": false,
        "neurons": [
            {"type": "hidden", "uuid": "hidden", "bias": 0.1, "squash": "TANH"},
            {"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}
        ],
        "synapses": [
            {"fromUUID": "input-0", "toUUID": "hidden", "weight": 0.5},
            {"fromUUID": "input-1", "toUUID": "output-0", "weight": 0.5},
            {"fromUUID": "hidden", "toUUID": "hidden", "weight": 0.5},
            {"fromUUID": "hidden", "toUUID": "output-0", "weight": 0.5}
        ]
    }))
}

/// Three inputs, five hidden neurons of which one is an IF, and two outputs.
fn broad(forward_only: bool) -> Value {
    json!({
        "input": 3,
        "output": 2,
        "forwardOnly": forward_only,
        "semanticVersion": "4.1.2",
        "neurons": [
            {"type": "hidden", "uuid": "a", "bias": 0.1, "squash": "TANH"},
            {"type": "hidden", "uuid": "b", "bias": 0.2, "squash": "LOGISTIC"},
            {"type": "hidden", "uuid": "c", "bias": 0.3, "squash": "IDENTITY"},
            {"type": "hidden", "uuid": "choice", "bias": 0, "squash": "IF"},
            {"type": "hidden", "uuid": "d", "bias": 0.4, "squash": "ReLU"},
            {"type": "output", "uuid": "output-0", "bias": 0.5, "squash": "IDENTITY"},
            {"type": "output", "uuid": "output-1", "bias": 0.6, "squash": "TANH"}
        ],
        "synapses": [
            {"fromUUID": "input-0", "toUUID": "a", "weight": 0.5},
            {"fromUUID": "input-1", "toUUID": "b", "weight": -0.6},
            {"fromUUID": "input-2", "toUUID": "c", "weight": 0.7},
            {"fromUUID": "a", "toUUID": "choice", "weight": 1, "type": "condition"},
            {"fromUUID": "b", "toUUID": "choice", "weight": 0.8, "type": "positive"},
            {"fromUUID": "c", "toUUID": "choice", "weight": 0.9, "type": "negative"},
            {"fromUUID": "choice", "toUUID": "d", "weight": -0.4},
            {"fromUUID": "a", "toUUID": "output-0", "weight": 0.3},
            {"fromUUID": "d", "toUUID": "output-0", "weight": 0.2},
            {"fromUUID": "d", "toUUID": "output-1", "weight": 0.1}
        ]
    })
}

/// Two inputs, `length` hidden neurons in a row, and an output.
fn chain(length: usize) -> Value {
    let name = |place: usize| format!("run-{place}");
    let mut neurons: Vec<_> = (0..length)
        .map(|place| {
            json!({"type": "hidden", "uuid": name(place), "bias": 0.1, "squash": "IDENTITY"})
        })
        .collect();
    neurons.push(json!({"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}));
    let mut synapses = vec![
        json!({"fromUUID": "input-0", "toUUID": "run-0", "weight": 0.5}),
        json!({"fromUUID": "input-1", "toUUID": "run-0", "weight": 0.25}),
    ];
    synapses.extend(
        (1..length).map(
            |place| json!({"fromUUID": name(place - 1), "toUUID": name(place), "weight": 0.5}),
        ),
    );
    synapses.push(json!({"fromUUID": name(length - 1), "toUUID": "output-0", "weight": 0.5}));
    json!({
        "input": 2,
        "output": 1,
        "forwardOnly": true,
        "neurons": neurons,
        "synapses": synapses
    })
}

/// Fails unless the creature reads as it is written, with nothing to put right.
fn assert_whole(member: &Member) {
    let text = member.creature().to_json().unwrap();
    let (read, report) = Creature::load(&text, &LoadOptions::default()).unwrap();
    assert_eq!(report, LoadReport::default(), "{text}");
    assert_eq!(read.to_json().unwrap(), text);
    let structure = member.creature().structure();
    for neuron in &structure.neurons {
        let leaves = structure
            .synapses
            .iter()
            .any(|synapse| synapse.from_uuid == neuron.uuid);
        assert!(leaves || neuron.neuron_type == "output", "{text}");
    }
}

fn squash(member: &Member, place: usize) -> Option<&str> {
    member.creature().structure().neurons[place]
        .squash
        .as_deref()
}

#[test]
fn some_creatures_change_and_the_others_stay() {
    let mut mutator = mutator(&json!({"mutationRate": 0.5}));
    let mut members: Vec<_> = (1..=40).map(|own| Member::new(small(own.into()))).collect();
    let before = members.clone();
    let changed = mutator.mutate(&mut members, &notes(), &|| true);
    let changed = changed.unwrap().unwrap();
    assert!((5..=35).contains(&changed.len()), "{changed:?}");
    for (place, (now, before)) in members.iter().zip(&before).enumerate() {
        assert_eq!(now.id(), before.id());
        let is_same = now.creature() == before.creature();
        assert_eq!(is_same, !changed.contains(&place), "creature {place}");
        assert_eq!(now.uuid() == before.uuid(), is_same, "creature {place}");
    }
}

#[test]
fn a_run_that_is_told_to_stop_mutates_no_more() {
    let mut mutator = mutator(&json!({"mutationRate": 1}));
    let mut members = [Member::new(small(1.0)), Member::new(small(2.0))];
    let before = members.clone();
    let changed = mutator.mutate(&mut members, &notes(), &|| false);
    assert_eq!(changed.unwrap(), None);
    for (now, before) in members.iter().zip(&before) {
        assert_eq!(now.uuid(), before.uuid());
    }
}

#[test]
fn a_run_without_creatures_has_none_to_change() {
    let changed = mutator(&json!({})).mutate(&mut [], &notes(), &|| true);
    assert_eq!(changed.unwrap(), Some(Vec::new()));
}

#[test]
fn a_creature_made_to_loop_keeps_its_loops_in_any_run() {
    for options in [json!({}), json!({"feedbackLoop": true})] {
        let mut member = looping();
        let mut mutator = mutator(&options);
        mutator.repair(&mut member, &notes()).unwrap();
        assert_whole(&member);
        let change = [(ModifyWeight, Vec::new())];
        let is_changed = mutator.turn(&mut member, Some(&change), &notes());
        assert!(is_changed.unwrap());
        assert!(has_loop(member.creature()), "{options}");
        assert_whole(&member);
    }
}

#[test]
fn every_operator_leaves_a_whole_creature() {
    for operator in Operators::usual().operators {
        let mut changed = 0;
        for seed in 0..30 {
            // A run with loops leaves a creature that runs forwards as it is.
            let options = json!({"feedbackLoop": seed % 2 == 0, "mutationRate": 1});
            let mut member = member(&broad(true));
            let mut mutator = with(&[operator], &options, seed);
            changed += usize::from(mutator.turn(&mut member, None, &notes()).unwrap());

            assert_whole(&member);
            let structure = member.creature().structure();
            assert_eq!((structure.input, structure.output), (3, 2), "{operator:?}");
            assert!(structure.forward_only, "{operator:?}");
            assert_eq!(structure.semantic_version.as_deref(), Some("4.1.2"));
        }
        assert!(changed > 20, "{operator:?} changed {changed} of 30");
    }
}

#[test]
fn loops_come_and_go_in_a_run_that_has_them() {
    let has_loops = json!({"feedbackLoop": true});
    for (adds, takes) in [
        (AddSelfConnection, SubSelfConnection),
        (AddBackConnection, SubBackConnection),
    ] {
        for seed in 0..10 {
            let mut member = member(&broad(false));
            let mut mutator = with(&[adds], &has_loops, seed);
            assert!(mutator.turn(&mut member, None, &notes()).unwrap());
            assert!(has_loop(member.creature()), "{adds:?}");
            assert_whole(&member);

            let mut mutator = with(&[takes], &has_loops, seed);
            assert!(mutator.turn(&mut member, None, &notes()).unwrap());
            assert!(!has_loop(member.creature()), "{takes:?}");
            assert_whole(&member);
        }
    }
}

#[test]
fn a_creature_stays_whole_through_many_changes() {
    let mut mutator = mutator(&json!({
        "mutationRate": 1,
        "mutationAmount": 10,
        "focusList": [0, 4],
        "focusRate": 0.5
    }));
    let mut members = [
        member(&broad(true)),
        member(&chain(6)),
        member(&broad(true)),
    ];
    for _ in 0..15 {
        let changed = mutator.mutate(&mut members, &notes(), &|| true).unwrap();
        assert_eq!(changed, Some(vec![2, 1, 0]));
        members.iter().for_each(assert_whole);
        let version = members[0]
            .creature()
            .structure()
            .semantic_version
            .as_deref();
        assert_eq!(version, Some("4.1.2"));
    }
}

#[test]
fn a_seed_gives_the_same_changes_again() {
    let mutated = |seed| {
        let options = json!({"mutationRate": 1, "mutationAmount": 5});
        let mut mutator = with(&Operators::usual().operators, &options, seed);
        let mut member = member(&broad(true));
        mutator.turn(&mut member, None, &notes()).unwrap();
        member.uuid().to_owned()
    };
    assert_eq!(mutated(42), mutated(42));
    assert_ne!(mutated(42), mutated(43));
}

#[test]
fn weights_and_biases_stay_within_the_limits_of_the_run() {
    let mut mutator = with(
        &[ModifyWeight, ModifyBias],
        &json!({
            "mutationAmount": 20,
            "weightRegularisation": {"maxAbsoluteWeight": 0.1},
            "biasRegularisation": {"maxAbsoluteBias": 0.1}
        }),
        3,
    );
    let mut member = member(&chain(2));
    for _ in 0..10 {
        mutator.turn(&mut member, None, &notes()).unwrap();
    }
    let structure = member.creature().structure();
    let weights = structure.synapses.iter().map(|synapse| synapse.weight);
    for value in weights.chain(structure.neurons.iter().map(|neuron| neuron.bias)) {
        assert!(value.abs() <= 0.1, "{value} is over the limit");
    }
}

#[test]
fn a_new_neuron_starts_as_the_run_says() {
    let grown = |options: &Value| {
        let mut member = member(&chain(1));
        let mut mutator = with(&[AddNeuron], options, 3);
        assert!(mutator.turn(&mut member, None, &notes()).unwrap());
        let creature = member.creature().clone();
        let structure = creature.structure();
        let is_new = |name: &str| name != "run-0" && name != "output-0";
        let new = structure
            .neurons
            .iter()
            .find(|neuron| is_new(&neuron.uuid))
            .unwrap();
        let grace = creature
            .neuron_tags(&new.uuid)
            .and_then(|tags| tags.get("newborn-grace"));
        let grace = grace.map(str::to_owned);
        let least = structure
            .synapses
            .iter()
            .filter(|synapse| synapse.from_uuid == new.uuid)
            .map(|synapse| synapse.weight.abs())
            .fold(f64::INFINITY, f64::min);
        (grace, least)
    };
    let (grace, usual) = grown(&json!({}));
    assert_eq!(grace, None);
    let careful = json!({"structuralWeightScale": 1e-4, "structuralNewbornGraceRounds": 2});
    let (grace, scaled) = grown(&careful);
    assert_eq!(grace.as_deref(), Some("2"));
    assert!(scaled < usual / 1_000.0, "{scaled} against {usual}");
}

#[test]
fn a_run_of_neurons_is_bypassed_from_the_length_that_was_asked_for() {
    for (shortest, is_bypassed) in [(None, true), (Some(7), false)] {
        let mut options = json!({"skipConnectionRate": 1});
        if let Some(shortest) = shortest {
            options["skipMinRunLength"] = json!(shortest);
        }
        let mut member = member(&chain(6));
        // None of the usual operators makes a bypass.
        let changed = mutator(&options).turn(&mut member, None, &notes()).unwrap();
        assert_eq!(changed, is_bypassed, "{options}");
        let mut synapses = member.creature().structure().synapses.iter();
        let bypass =
            synapses.any(|synapse| synapse.from_uuid == "run-0" && synapse.to_uuid == "output-0");
        assert_eq!(bypass, is_bypassed, "{options}");
    }
}

#[test]
fn long_chains_get_fewer_squashes_that_block_the_gradient() {
    let given = |options: &Value| {
        let mut mutator = with(&[ModifySquash], options, 3974);
        let mut names = Vec::new();
        for _ in 0..3000 {
            let mut member = member(&chain(6));
            mutator.turn(&mut member, None, &notes()).unwrap();
            names.extend((0..7).filter_map(|place| squash(&member, place).map(String::from)));
        }
        let of = |some: &[&str]| {
            names
                .iter()
                .filter(|name| some.contains(&name.as_str()))
                .count()
        };
        // The slope of the first four is 0 over most of -8 to 8. The last two hear only
        // one of their sources.
        let blocking = of(&[
            "STEP",
            "BIPOLAR",
            "HARD_TANH",
            "ReLU6",
            "MINIMUM",
            "MAXIMUM",
        ]);
        // That of a ReLU is 0 over exactly half of it, and that of the others nowhere.
        let open = of(&["ReLU", "LeakyReLU", "GELU", "LOGISTIC"]);
        (blocking, open)
    };
    let usual = given(&json!({}));
    let fewer = given(&json!({"deepChainSquashBias": 1}));
    assert!(
        usual.0 > 100 && fewer.0 < usual.0 / 2,
        "{fewer:?} against {usual:?}"
    );
    assert!(fewer.1 > usual.1 * 3 / 4, "{fewer:?} against {usual:?}");
}

#[test]
fn an_output_keeps_the_squash_that_the_run_gives_it() {
    for (options, is_kept) in [
        (json!({}), false),
        (json!({"squashBudget": {"fixedOutputSquash": "TANH"}}), true),
    ] {
        let mut mutator = with(&[ModifySquash], &options, 3);
        let mut member = member(&broad(true));
        for _ in 0..200 {
            mutator.turn(&mut member, None, &notes()).unwrap();
        }
        let outputs = member.creature().structure().neurons.len() - 2;
        let now = [squash(&member, outputs), squash(&member, outputs + 1)];
        let is_same = now == [Some("IDENTITY"), Some("TANH")];
        assert_eq!(is_same, is_kept, "{now:?}");
        assert_ne!(squash(&member, 0), Some("TANH"));
    }
}

#[test]
fn only_the_squashes_that_are_allowed_are_given() {
    let allowed = ["SINE", "GELU"];
    let operators = Operators {
        operators: vec![ModifySquash],
        squashes: Some(allowed.map(|name| (name.to_owned(), 1.0)).to_vec()),
    };
    let numbers = Numbers::new(Some(3));
    let mut mutator = Mutator::new(&operators, &config("{}"), &numbers);
    let mut member = member(&chain(3));
    for _ in 0..200 {
        mutator.turn(&mut member, None, &notes()).unwrap();
    }
    for place in 0..4 {
        let now = squash(&member, place).unwrap();
        assert!(allowed.contains(&now), "{now}");
    }
}

#[test]
fn a_hot_run_lets_weights_grow_and_a_cold_one_does_not() {
    for mode in ["absolute", "groupRelative", "rankShaped"] {
        let grown = |temperature: f64| {
            let options = json!({"mutationAmount": 3, "mcmc": {
                "enabled": true,
                "mcmcAdvantageMode": mode,
                "initialTemperature": temperature,
                "minTemperature": temperature
            }});
            let mut mutator = with(&[ModifyWeight, ModifyBias], &options, 3);
            mutator.round.by_chance = true;
            // Only what is above 1 has a cost.
            let large = chain(2)
                .to_string()
                .replace("0.5", "50")
                .replace("0.25", "25");
            let mut member = Member::new(Creature::from_json(&large).unwrap());
            let size = |member: &Member| {
                let structure = member.creature().structure();
                let weights = structure.synapses.iter().map(|synapse| synapse.weight);
                let biases = structure.neurons.iter().map(|neuron| neuron.bias);
                mean_magnitude_penalty(weights.chain(biases))
            };
            let mut largest: f64 = 0.0;
            let before = size(&member);
            for _ in 0..20 {
                mutator.turn(&mut member, None, &notes()).unwrap();
                largest = largest.max(size(&member) - before);
            }
            largest
        };
        assert!(grown(1e6) > 0.0, "{mode}");
        assert!(grown(1e-15) <= 0.0, "{mode}");
    }
}
