use neat_core::SynapseType;

use super::*;
use crate::discovery::log::Level;

fn creature(json: &str) -> Creature {
    Creature::from_json(json).expect("a valid creature")
}

/// A creature with an `IF` that `input-2` feeds, in the role of this synapse.
fn if_creature(shared: &str) -> Creature {
    creature(&format!(
        r#"{{
            "input": 3, "output": 1,
            "neurons": [
                {{"type": "hidden", "uuid": "if0", "squash": "IF", "bias": 0}},
                {{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0}}
            ],
            "synapses": [
                {{"fromUUID": "input-0", "toUUID": "if0", "weight": 1, "type": "condition"}},
                {{"fromUUID": "input-1", "toUUID": "if0", "weight": 1, "type": "negative"}},
                {{"fromUUID": "input-2", "toUUID": "if0", {shared}}},
                {{"fromUUID": "if0", "toUUID": "output-0", "weight": 1}}
            ]
        }}"#
    ))
}

/// What `improve` makes and says, with steps of a quarter and these draws, which
/// are the only ones it may take.
fn improve(
    fittest: Creature,
    previous: Creature,
    count: usize,
    draws: &[f64],
) -> (String, Vec<Creature>, Log) {
    let step = StepSize {
        min: 0.25,
        max: 0.25,
        error_scale: 0.0,
    };
    let scored = |creature, score| Scored { creature, score };
    let mut tuner = Tuner::new(scored(fittest, 0.75), false, step);
    let mut draws = draws.iter();
    let mut log = Log::default();
    let found = tuner.improve(
        &scored(previous, 0.5),
        count,
        false,
        &mut || *draws.next().expect("no more draws"),
        &|| false,
        &mut log,
    );
    assert_eq!(draws.len(), 0, "all drawn");
    (
        tuner.identity().to_string(),
        found.expect("no failure"),
        log,
    )
}

/// Tunes the `IF` pair. Each attempt draws for the synapse as `positive`, which
/// goes from 0 to `-2 * draw`, and then for the one without a role, which goes
/// from 0.5 to `0.5 + draw`. Halves of both add up to nothing.
fn improve_if(count: usize, draws: &[f64]) -> (String, Vec<Creature>, Log) {
    let fittest = if_creature(r#""weight": 0.5"#);
    let previous = if_creature(r#""weight": 1, "type": "positive""#);
    improve(fittest, previous, count, draws)
}

fn tuned(found: &[Creature]) -> Vec<&Creature> {
    let fine = |creature: &&Creature| creature.tags().get("approach") == Some("fine");
    found.iter().filter(fine).collect()
}

/// The weights that `input-2` reaches the `IF` with.
fn shared_weights(creature: &Creature) -> Vec<f64> {
    let synapses = creature.structure().synapses.iter();
    let shared = synapses.filter(|synapse| synapse.from_uuid == "input-2");
    shared.map(|synapse| synapse.weight).collect()
}

fn warning(identity: &str, cause: &str) -> (Level, String) {
    let text = format!(
        "Fine tuning dropped a candidate from creature {identity} that can't be made whole: {cause}"
    );
    (Level::Warn, text)
}

fn expected_log(identity: &str, dropped: usize, cause: &str) -> Vec<(Level, String)> {
    let mut lines = vec![warning(identity, cause); dropped];
    lines.push((
        Level::Info,
        format!("Fine tuning from creature {identity}: unrepairableDropped={dropped}"),
    ));
    lines
}

fn said(log: &Log) -> Vec<(Level, String)> {
    let lines = log.lines.iter();
    lines.map(|line| (line.level, line.text.clone())).collect()
}

const INEXACT: &str =
    "Merging the edges from input-2 into if0 would change what its IF squash computes";

#[test]
fn a_candidate_that_cannot_be_made_whole_leaves_the_others() {
    let draws = [0.25, 0.75, 0.5, 0.5, 0.75, 0.5];
    let (identity, found, log) = improve_if(2, &draws);
    let weights: Vec<_> = tuned(&found).into_iter().map(shared_weights).collect();
    assert_eq!(weights, [[0.75], [-0.5]]);
    assert_eq!(said(&log), expected_log(&identity, 1, INEXACT));
}

#[test]
fn candidates_that_all_fail_each_get_a_warning() {
    // Three are asked for, so it tries seven times.
    let (identity, found, log) = improve_if(3, &[0.5; 14]);
    assert!(found.is_empty());
    assert_eq!(said(&log), expected_log(&identity, 7, INEXACT));
}

#[test]
fn nothing_is_logged_when_every_candidate_is_whole() {
    let (_, found, log) = improve_if(1, &[0.25, 0.75]);
    assert_eq!(tuned(&found).len(), 1);
    assert_eq!(log, Log::default());
}

/// A frozen neuron that only feeds an earlier one, and a connection of weight zero.
fn frozen_creature(more: &str) -> Creature {
    creature(&format!(
        r#"{{
            "input": 2, "output": 1,
            "neurons": [
                {{"type": "hidden", "uuid": "early", "squash": "TANH", "bias": 0}},
                {{"type": "hidden", "uuid": "kept", "squash": "TANH", "bias": 0, "frozen": true}},
                {{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0}}
            ],
            "synapses": [
                {{"fromUUID": "input-0", "toUUID": "early", "weight": 1}},
                {{"fromUUID": "input-1", "toUUID": "kept", "weight": 1}},
                {{"fromUUID": "kept", "toUUID": "early", "weight": 1}},
                {{"fromUUID": "early", "toUUID": "output-0", "weight": 1}},
                {{"fromUUID": "input-1", "toUUID": "output-0", "weight": 0}}{more}
            ]
        }}"#
    ))
}

#[test]
fn a_smaller_creature_that_cannot_be_made_whole_is_left_out() {
    // Without feedback the frozen neuron feeds nothing, so it would have to go. The
    // other creature has a forward connection from it, which a tuned one gets too.
    let previous = frozen_creature(r#", {"fromUUID": "kept", "toUUID": "output-0", "weight": 1}"#);
    let (identity, found, log) = improve(frozen_creature(""), previous, 1, &[0.5]);
    let approaches: Vec<_> = found.iter().map(|c| c.tags().get("approach")).collect();
    assert_eq!(approaches, [Some("fine")]);
    let tags = found[0].synapse_tags("kept", "output-0", SynapseType::Standard);
    assert!(tags.is_some(), "it has the forward connection");
    // Both smaller ones: without what does nothing, and without the weakest too.
    let cause = "Cleanup would break the frozen topology: frozen neuron kept was removed";
    assert_eq!(said(&log), expected_log(&identity, 2, cause));
}
