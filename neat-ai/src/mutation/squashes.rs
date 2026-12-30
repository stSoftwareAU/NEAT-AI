//! What giving a neuron another squash has done for scores, by the kind of neuron.

use std::collections::HashMap;

use neat_core::mutate::{NeuronRole, RoleEffect, SquashEffect};

use super::Id;
use crate::options::SquashEffectiveness;

/// The record of a run.
#[derive(Debug, Clone)]
pub(super) struct Squashes {
    /// How much the latest change counts.
    alpha: f64,
    /// What core reads.
    effect: SquashEffect,
    /// The latest change of each creature that waits for a score.
    waiting: HashMap<Id, Change>,
}

/// A neuron given another squash.
#[derive(Debug, Clone)]
struct Change {
    role: NeuronRole,
    squash: String,
    /// The score of the creature before.
    before: f64,
    /// Whether it was made in the generation before this one.
    is_old: bool,
}

impl Squashes {
    /// An empty record, or `None` when the options want none kept.
    pub(super) fn new(options: &SquashEffectiveness) -> Option<Self> {
        let mut effect = SquashEffect::default();
        effect.min_samples = options.min_samples.try_into().unwrap_or(u32::MAX);
        effect.exploration_weight = options.exploration_weight;
        effect.boltzmann_beta = options.boltzmann_beta;
        effect.fan_in_low_threshold = options.fan_in_low_threshold as usize;
        effect.fan_in_high_threshold = options.fan_in_high_threshold as usize;
        options.enabled.then(|| Self {
            alpha: options.ema_alpha,
            effect,
            waiting: HashMap::new(),
        })
    }

    pub(super) const fn effect(&self) -> &SquashEffect {
        &self.effect
    }

    /// A neuron of this `role` was given `squash`. `before` is the score that its
    /// creature had, and without one it counts from 0.
    pub(super) fn changed(
        &mut self,
        id: Id,
        role: NeuronRole,
        squash: String,
        before: Option<f64>,
    ) {
        let change = Change {
            role,
            squash,
            before: before
                .filter(|before| before.is_finite())
                .unwrap_or_default(),
            is_old: false,
        };
        self.waiting.insert(id, change);
    }

    /// Learns from the score of a creature.
    pub(super) fn scored(&mut self, id: Id, score: f64) {
        let Some(change) = self.waiting.remove(&id) else {
            return;
        };
        let gain = score - change.before;
        if !gain.is_finite() {
            return;
        }
        let alpha = self.alpha;
        let record = self.record_of(change.role);
        record.sample_count += 1;
        let average = record.ema.entry(change.squash).or_default();
        *average += alpha * (gain - *average);
    }

    fn record_of(&mut self, role: NeuronRole) -> &mut RoleEffect {
        let roles = &mut self.effect.roles;
        let known = roles.iter().position(|known| known.role == role);
        let place = known.unwrap_or(roles.len());
        if known.is_none() {
            roles.push(RoleEffect {
                role,
                sample_count: 0,
                ema: HashMap::new(),
            });
        }
        &mut roles[place]
    }

    /// Ends a generation. A change that is not scored by the end of the next is
    /// forgotten.
    pub(super) fn finish(&mut self) {
        self.waiting.retain(|_, change| !change.is_old);
        for change in self.waiting.values_mut() {
            change.is_old = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::options::Value;

    fn role(layer: &str) -> NeuronRole {
        let role = format!(r#"{{"layer":"{layer}","fanIn":"low"}}"#);
        serde_json::from_str(&role).unwrap()
    }

    fn record() -> Squashes {
        let options = SquashEffectiveness {
            ema_alpha: 0.5,
            min_samples: 3,
            ..SquashEffectiveness::read(&Value::Undefined).unwrap()
        };
        Squashes::new(&options).unwrap()
    }

    #[test]
    fn no_record_is_kept_when_it_is_switched_off() {
        let options = SquashEffectiveness {
            enabled: false,
            ..SquashEffectiveness::read(&Value::Undefined).unwrap()
        };
        assert!(Squashes::new(&options).is_none());
        assert_eq!(record().effect().min_samples, 3);
    }

    #[test]
    fn a_better_score_counts_for_the_squash_in_that_place() {
        let mut squashes = record();
        squashes.changed(1, role("mid"), "TANH".into(), Some(0.25));
        squashes.changed(2, role("mid"), "TANH".into(), Some(0.5));
        squashes.changed(3, role("input-adjacent"), "TANH".into(), None);
        squashes.changed(4, role("mid"), "SINE".into(), Some(f64::NAN));
        for (id, score) in [(1, 0.75), (2, 0.0), (3, -4.0), (4, 2.0), (9, 1.0)] {
            squashes.scored(id, score);
        }
        let [mid, input] = squashes.effect().roles.as_slice() else {
            panic!("there are two roles");
        };
        assert_eq!((mid.role, mid.sample_count), (role("mid"), 3));
        // Half of 0.5, and then half way from that to -0.5.
        assert_eq!(mid.ema["TANH"], -0.125);
        assert_eq!(mid.ema["SINE"], 1.0);
        assert_eq!((input.sample_count, input.ema["TANH"]), (1, -2.0));
    }

    #[test]
    fn a_change_counts_once_and_only_the_latest_of_a_creature() {
        let mut squashes = record();
        squashes.changed(1, role("mid"), "TANH".into(), Some(0.0));
        squashes.changed(1, role("mid"), "SINE".into(), Some(0.0));
        squashes.scored(1, 1.0);
        squashes.scored(1, 1.0);
        let mid = &squashes.effect().roles[0];
        assert_eq!(mid.sample_count, 1);
        assert_eq!(mid.ema, HashMap::from([("SINE".to_string(), 0.5)]));
    }

    #[test]
    fn a_score_that_is_not_a_number_teaches_nothing() {
        let mut squashes = record();
        squashes.changed(1, role("mid"), "TANH".into(), Some(0.0));
        squashes.scored(1, f64::NAN);
        squashes.scored(1, 1.0);
        assert!(squashes.effect().roles.is_empty());
    }

    #[test]
    fn a_change_waits_for_a_score_until_the_end_of_the_next_generation() {
        let mut squashes = record();
        squashes.changed(1, role("mid"), "TANH".into(), None);
        squashes.changed(2, role("mid"), "TANH".into(), None);
        squashes.finish();
        squashes.scored(1, 1.0);
        squashes.finish();
        squashes.scored(2, 1.0);
        assert_eq!(squashes.effect().roles[0].sample_count, 1);
    }
}
