//! A last check on a removal that is said to matter little.
//!
//! A neuron that feeds an `IF` can decide which way it goes, and then no change
//! of a bias or a weight makes up for it. So both creatures answer the same
//! made-up questions, and their answers may not differ by much.

use neat_core::{Creature, CreatureExport, compile_creature};

use crate::discovery::log::{Level, Log};
use crate::js_text::{to_exponential, to_fixed};

const QUESTIONS: usize = 24;
/// How large the numbers in each question are, in turn.
const SCALES: [f64; 3] = [1.0, 3.0, 0.25];
/// The most that the answers may move, as a share of their size.
const ALLOWANCE: f64 = 0.05;
/// Answers may always move by this much.
const SMALLEST_BOUND: f64 = 1e-5;
/// Answers smaller than this count as this large.
const SMALLEST_SCALE: f64 = 1e-3;

/// Whether the neuron `uuid` is heard by an `IF`.
pub(super) fn feeds_an_if(structure: &CreatureExport, uuid: &str) -> bool {
    let is_if = |uuid: &str| {
        let mut neurons = structure.neurons.iter();
        neurons.any(|n| n.uuid == uuid && n.squash.as_deref() == Some("IF"))
    };
    let mut synapses = structure.synapses.iter();
    synapses.any(|s| s.from_uuid == uuid && is_if(&s.to_uuid))
}

/// Whether `after` answers nearly as `before` did. `what` names the change.
pub(super) fn stays_close(log: &mut Log, before: &Creature, after: &Creature, what: &str) -> bool {
    let share = to_fixed(ALLOWANCE * 100.0, 2);
    let start = format!(
        "🚨 [{what}] rejected: advertised an impact of {share}% but moved the creature's outputs \
         by more"
    );
    let Some(moved) = moved(before.structure(), after.structure()) else {
        log.say(
            Level::Error,
            format!("{start} — outputs were not comparable (shape change or non-finite output)"),
        );
        return false;
    };
    let scale = moved.largest_answer.max(SMALLEST_SCALE);
    if moved.mean <= SMALLEST_BOUND.max(ALLOWANCE * scale) {
        return true;
    }
    log.say(
        Level::Error,
        format!(
            "{start} — worst {}, mean {} against an output scale of {} over {} comparisons",
            to_exponential(moved.worst, 3),
            to_exponential(moved.mean, 3),
            to_exponential(scale, 3),
            moved.comparisons
        ),
    );
    false
}

struct Moved {
    worst: f64,
    mean: f64,
    largest_answer: f64,
    comparisons: usize,
}

/// How far the answers moved, or `None` when that cannot be told.
fn moved(before: &CreatureExport, after: &CreatureExport) -> Option<Moved> {
    if before.output != after.output {
        return None;
    }
    let mut old = compile_creature(before).ok()?;
    let mut new = compile_creature(after).ok()?;
    let (mut worst, mut total, mut largest_answer) = (0.0_f64, 0.0, 0.0_f64);
    let mut comparisons = 0;
    for question in questions(before.input) {
        // A creature with loops would carry one question over to the next.
        old.reset_state();
        new.reset_state();
        let old = old.activate(&question, before.output);
        let new = new.activate(&question, after.output);
        for (old, new) in old.into_iter().zip(new) {
            if !old.is_finite() {
                continue;
            }
            if !new.is_finite() {
                return None;
            }
            let (old, new) = (f64::from(old), f64::from(new));
            let distance = (new - old).abs();
            worst = worst.max(distance);
            total += distance;
            largest_answer = largest_answer.max(old.abs());
            comparisons += 1;
        }
    }
    (comparisons > 0).then_some(Moved {
        worst,
        mean: total / comparisons as f64,
        largest_answer,
        comparisons,
    })
}

/// The same questions each time, so that a refusal can be looked into.
fn questions(inputs: usize) -> Vec<Vec<f32>> {
    let mut state: u32 = 1_234_567;
    let mut random = || {
        // In JavaScript's numbers, which round the product.
        let sum = f64::from(state) * 1_103_515_245.0 + 12_345.0;
        state = (sum.rem_euclid(4_294_967_296.0) as u32) & 0x7fff_ffff;
        f64::from(state) / f64::from(0x7fff_ffff)
    };
    let scales = SCALES.iter().cycle().take(QUESTIONS);
    scales
        .map(|scale| {
            let number = |_| ((random() * 2.0 - 1.0) * scale) as f32;
            (0..inputs).map(number).collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A creature whose hidden neuron hears itself with `weight`.
    fn with_loop(weight: f64) -> Creature {
        let json = format!(
            r#"{{
                "input": 1, "output": 1, "forwardOnly": false,
                "neurons": [
                    {{"type": "hidden", "uuid": "hidden-1", "squash": "IDENTITY", "bias": 0}},
                    {{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0}}
                ],
                "synapses": [
                    {{"fromUUID": "input-0", "toUUID": "hidden-1", "weight": 1}},
                    {{"fromUUID": "hidden-1", "toUUID": "hidden-1", "weight": {weight}}},
                    {{"fromUUID": "hidden-1", "toUUID": "output-0", "weight": 1}}
                ]
            }}"#
        );
        Creature::from_json(&json).expect("a creature")
    }

    #[test]
    fn each_question_starts_from_nothing() {
        let mut log = Log::default();
        // On its first question a neuron has nothing of its own to hear yet.
        assert!(stays_close(
            &mut log,
            &with_loop(1.0),
            &with_loop(0.5),
            "test"
        ));
    }
}
