use neat_core::mutate::MutationOperator::*;

use super::*;
use crate::options::{AdaptiveMutationThresholds, Value};
use crate::random::SeededRandom;

/// Two inputs, three hidden neurons and an output.
const CREATURE: &str = r#"{
    "input": 2,
    "output": 1,
    "forwardOnly": true,
    "neurons": [
        {"type": "hidden", "uuid": "first", "bias": 0.1, "squash": "TANH"},
        {"type": "hidden", "uuid": "second", "bias": 0.2, "squash": "TANH"},
        {"type": "hidden", "uuid": "third", "bias": 0.3, "squash": "TANH"},
        {"type": "output", "uuid": "output-0", "bias": 0.4, "squash": "IDENTITY"}
    ],
    "synapses": [
        {"fromUUID": "input-0", "toUUID": "first", "weight": 0.5},
        {"fromUUID": "input-1", "toUUID": "first", "weight": 0.6},
        {"fromUUID": "first", "toUUID": "second", "weight": 0.7},
        {"fromUUID": "input-1", "toUUID": "third", "weight": 0.8},
        {"fromUUID": "second", "toUUID": "third", "weight": 0.9},
        {"fromUUID": "third", "toUUID": "output-0", "weight": 1.0}
    ],
    "tags": [
        {"name": "approach", "value": "fine"},
        {"name": "trainID", "value": "7"},
        {"name": "note", "value": "kept"}
    ]
}"#;

fn creature() -> Creature {
    Creature::from_json(CREATURE).unwrap()
}

fn rules(operators: &[MutationOperator]) -> Rules {
    let given = &Value::Undefined;
    Rules {
        choice: Choice {
            operators: operators.to_vec(),
            feedback_loop: false,
            skip_connection_rate: 0.0,
            sizes: AdaptiveMutationThresholds::read(given).unwrap(),
        },
        amount: 1,
        focus: Vec::new(),
        focus_rate: 0.0,
        changes: MutationOptions::default(),
        squashes: SquashEffectiveness::read(given).unwrap(),
        mcmc: Mcmc::read(given).unwrap(),
    }
}

/// A run that puts changes to chance, and keeps none that costs more.
fn strict(operators: &[MutationOperator]) -> Mutations {
    let mut rules = rules(operators);
    rules.mcmc.enabled = true;
    rules.mcmc.initial_temperature = 1e-300;
    rules.mcmc.min_temperature = 1e-301;
    Mutations::new(rules)
}

fn subject(id: Id) -> Subject<'static> {
    Subject {
        id,
        score: Some(-0.5),
        forward_only: true,
        ..Subject::default()
    }
}

/// Gives the creature a turn, put to chance.
fn turn(
    run: &mut Mutations,
    creature: &mut Creature,
    subject: &Subject<'_>,
    planned: &[MutationOperator],
    seed: u32,
) -> (Turn, Log) {
    let mut numbers = SeededRandom::new(seed);
    let mut log = Log::default();
    let planned: Vec<Planned> = planned.iter().map(|&one| (one, Vec::new())).collect();
    let random = &mut || numbers.next();
    let turn = run.turn(creature, subject, &planned, true, &mut log, random);
    (turn.unwrap(), log)
}

const MUTATED: Turn = Turn {
    is_mutated: true,
    is_changed: true,
};

#[test]
fn a_changed_creature_remembers_what_it_was() {
    let mut run = Mutations::new(rules(&[ModifyWeight]));
    let (before, mut creature) = (creature(), creature());
    let (done, log) = turn(&mut run, &mut creature, &subject(1), &[ModifyWeight], 1);
    assert_eq!((done, log.lines.len()), (MUTATED, 0));
    assert_ne!(creature.to_json(), before.to_json());
    assert!(creature.to_json().unwrap().contains(r#""score":-0.5"#));

    // Without a score there is nothing to remember.
    let mut unscored = super::tests::creature();
    let unknown = Subject {
        score: None,
        ..subject(2)
    };
    turn(&mut run, &mut unscored, &unknown, &[ModifyWeight], 1);
    assert!(!unscored.to_json().unwrap().contains("memetic"));
}

#[test]
fn a_changed_creature_loses_the_tags_of_what_it_was() {
    let mut run = Mutations::new(rules(&[ModifyBias]));
    let mut creature = creature();
    turn(&mut run, &mut creature, &subject(1), &[ModifyBias], 1);
    let tags = creature.tags();
    assert_eq!((tags.get("approach"), tags.get("trainID")), (None, None));
    assert_eq!(tags.get("note"), Some("kept"));
}

#[test]
fn a_creature_that_nothing_changes_stays_as_it_was() {
    let mut run = Mutations::new(rules(&[SubSelfConnection]));
    let mut creature = creature();
    let before = creature.to_json();
    let (done, _) = turn(
        &mut run,
        &mut creature,
        &subject(1),
        &[SubSelfConnection],
        1,
    );
    assert_eq!(done, Turn::default());
    assert_eq!(creature.to_json(), before);
    let report = run.finish(&[1]);
    let [(SubSelfConnection, outcome)] = report.operators.as_slice() else {
        panic!("one operator was tried");
    };
    assert_eq!(
        (outcome.proposed, outcome.no_change, outcome.applied),
        (1, 1, 0)
    );
    assert_eq!(report.attribution.resolved_offspring, 0);
}

#[test]
fn a_creature_is_repaired_when_nothing_is_planned() {
    let mut run = Mutations::new(rules(&[]));
    let mut whole = creature();
    let (done, _) = turn(&mut run, &mut whole, &subject(1), &[], 1);
    assert_eq!(done, Turn::default());

    // Nothing hears the second neuron.
    let deaf = CREATURE.replace(r#""fromUUID": "second""#, r#""fromUUID": "input-0""#);
    let mut deaf = Creature::from_json(&deaf).unwrap();
    let (done, _) = turn(&mut run, &mut deaf, &subject(1), &[], 1);
    let repaired = Turn {
        is_mutated: false,
        is_changed: true,
    };
    assert_eq!(done, repaired);
    // It is still the creature that it was.
    assert_eq!(deaf.tags().get("approach"), Some("fine"));
}

#[test]
fn what_was_put_right_on_reading_counts_as_a_change() {
    let mut run = Mutations::new(rules(&[]));
    let mut creature = creature();
    let put_right = LoadReport {
        clamped_weights: 1,
        ..LoadReport::default()
    };
    let subject = Subject {
        put_right,
        ..subject(1)
    };
    let (done, _) = turn(&mut run, &mut creature, &subject, &[], 1);
    assert_eq!(
        done,
        Turn {
            is_mutated: false,
            is_changed: true
        }
    );
}

#[test]
fn weights_that_cost_more_are_kept_by_chance() {
    let mut run = strict(&[ModifyWeight]);
    let mut kept = 0;
    for seed in 0..40 {
        let (before, mut creature) = (creature(), creature());
        let id = Id::from(seed);
        let (done, log) = turn(&mut run, &mut creature, &subject(id), &[ModifyWeight], seed);
        if done.is_mutated {
            kept += 1;
            assert!(magnitude(&creature) <= magnitude(&before));
            assert!(log.lines.is_empty());
        } else {
            assert_eq!(done, Turn::default());
            assert_eq!(creature.to_json(), before.to_json());
            let [line] = log.lines.as_slice() else {
                panic!("one line says so");
            };
            assert!(
                line.text.starts_with("[MCMC] Mutation rejected (δ=0."),
                "{}",
                line.text
            );
            assert!(line.text.ends_with(", T=0.000000)"), "{}", line.text);
        }
    }
    assert!((1..40).contains(&kept), "{kept} were kept");
    let report = run.finish(&[]);
    let expected = Chance {
        proposed: 40,
        accepted: kept,
        rejected: 40 - kept,
    };
    assert_eq!(report.mcmc, expected);
    let outcome = &report.operators[0].1;
    assert_eq!(
        (outcome.mcmc_accepted, outcome.mcmc_rejected),
        (kept, 40 - kept)
    );
    assert_eq!((outcome.applied, outcome.reverted), (40, 40 - kept));
}

#[test]
fn a_change_of_shape_is_always_kept() {
    let mut run = strict(&[AddNeuron]);
    for seed in 0..10 {
        let mut creature = creature();
        let planned = [AddNeuron, ModifyWeight];
        let (done, _) = turn(&mut run, &mut creature, &subject(1), &planned, seed);
        assert_eq!(done, MUTATED);
    }
    assert_eq!(run.finish(&[]).mcmc, Chance::default());
}

#[test]
fn nothing_is_put_to_chance_unless_it_is_asked_for() {
    let mut run = strict(&[ModifyWeight]);
    for seed in 0..20 {
        let mut numbers = SeededRandom::new(seed);
        let planned = [(ModifyWeight, Vec::new())];
        let (log, random) = (&mut Log::default(), &mut || numbers.next());
        let turn = run.turn(&mut creature(), &subject(1), &planned, false, log, random);
        assert_eq!(turn, Ok(MUTATED));
    }
}

#[test]
fn every_creature_that_is_chosen_has_its_operators_planned() {
    let mut numbers = [0.2, 0.9, 0.5].into_iter();
    let chosen = Mutations::chosen(3, 0.5, &mut || numbers.next().unwrap());
    assert_eq!(chosen, [2, 0]);

    let mut rules = rules(&[ModifyBias]);
    rules.amount = 2;
    rules.focus = vec![1, 3, 99];
    rules.focus_rate = 0.5;
    let run = Mutations::new(rules);
    let mut draws = [0.0, 0.0, 0.49, 0.0, 0.0, 0.5].into_iter();
    let planned = run.plan(&creature(), true, false, &mut || draws.next().unwrap());
    let focus = vec!["input-1".to_string(), "second".to_string()];
    assert_eq!(
        planned,
        Ok(vec![(ModifyBias, focus), (ModifyBias, Vec::new())])
    );
}

#[test]
fn the_neurons_in_focus_change_more_often() {
    let mut run = Mutations::new(rules(&[ModifyBias]));
    let mut changed = |focus: &[&str]| {
        let focus = focus.iter().map(ToString::to_string).collect();
        let planned = [(ModifyBias, focus)];
        let is_output = |seed| {
            let mut numbers = SeededRandom::new(seed);
            let mut creature = creature();
            let (log, random) = (&mut Log::default(), &mut || numbers.next());
            let turn = run.turn(&mut creature, &subject(1), &planned, false, log, random);
            assert_eq!(turn, Ok(MUTATED));
            creature.structure().neurons[3].bias != 0.4
        };
        (0..40)
            .map(is_output)
            .filter(|&is_output| is_output)
            .count()
    };
    let (usual, focused) = (changed(&[]), changed(&["gone", "output-0"]));
    assert!(
        usual < 20 && focused > 30,
        "{usual} without, {focused} with"
    );
}

#[test]
fn a_turn_that_fails_leaves_the_creature_alone() {
    let mut run = Mutations::new(rules(&[ModifyBias]));
    let mut creature = creature();
    let planned = [(ModifyBias, Vec::new())];
    let turn = run.turn(
        &mut creature,
        &subject(1),
        &planned,
        false,
        &mut Log::default(),
        &mut || 2.0,
    );
    let refused = Error::invalid("A random draw must be in [0, 1), got 2");
    assert_eq!(turn, Err(refused));
    assert_eq!(creature.to_json(), super::tests::creature().to_json());
}

#[test]
fn a_change_of_squash_is_learned_from() {
    let mut run = Mutations::new(rules(&[ModifySquash]));
    let known = |run: &Mutations| -> u32 {
        let roles = &run.squashes.as_ref().unwrap().effect().roles;
        roles.iter().map(|role| role.sample_count).sum()
    };
    for id in 0..5 {
        let seed = u32::try_from(id).unwrap();
        turn(
            &mut run,
            &mut creature(),
            &subject(id),
            &[ModifySquash],
            seed,
        );
        run.scored(id, -0.25, None);
    }
    assert_eq!(known(&run), 5);
    let roles = &run.squashes.as_ref().unwrap().effect().roles;
    assert!(
        roles
            .iter()
            .all(|role| role.ema.values().all(|&gain| gain > 0.0))
    );
}

#[test]
fn a_score_is_compared_with_the_best_that_is_known() {
    let tagged = CREATURE.replace(
        r#"{"name": "note""#,
        r#"{"name": "score", "value": "-0.75"}, {"name": "note""#,
    );
    let tagged = Creature::from_json(&tagged).unwrap();
    let mut subject = Subject {
        parent_score: Some(-0.9),
        ..subject(1)
    };
    assert_eq!(score_to_beat(&tagged, &subject), Some(-0.5));
    subject.score = Some(f64::NAN);
    assert_eq!(score_to_beat(&tagged, &subject), Some(-0.75));
    assert_eq!(score_to_beat(&creature(), &subject), Some(-0.9));
    subject.parent_score = None;
    assert_eq!(score_to_beat(&creature(), &subject), None);
}

#[test]
fn a_change_is_reported_with_where_it_was_made() {
    let mut run = Mutations::new(rules(&[AddNeuron, ModifyWeight]));
    let mut creature = creature();
    turn(
        &mut run,
        &mut creature,
        &subject(1),
        &[AddNeuron, ModifyWeight],
        3,
    );
    run.scored(1, -0.25, Some(12.0));
    let report = run.finish(&[1]);
    let [(AddNeuron, added), (ModifyWeight, tuned)] = report.operators.as_slice() else {
        panic!("two operators were used");
    };
    assert_eq!(added.depth_buckets.unknown, 0);
    assert_eq!(
        tuned.depth_buckets,
        Places {
            unknown: 1,
            ..Places::default()
        }
    );
    assert_eq!(added.score_delta.map(|moves| moves.median), Some(0.25));
    assert_eq!(report.attribution.multi_operator_offspring, 1);
}
