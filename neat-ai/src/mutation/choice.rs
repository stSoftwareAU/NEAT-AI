//! Which operator changes a creature.

use neat_core::mutate::MutationOperator;

use super::Random;
use super::operator::{grows, is_recurrent, moves_a_number};
use crate::error::Refusal;
use crate::options::AdaptiveMutationThresholds;
use crate::{Error, random::below};

/// How often a small creature has a weight or a bias changed.
const USUAL: f64 = 0.75;

/// What there is to choose from, and how.
#[derive(Debug, Clone, PartialEq)]
pub struct Choice {
    /// The operators to use.
    pub operators: Vec<MutationOperator>,
    /// Whether signals may run backwards, in a creature that allows it.
    pub feedback_loop: bool,
    /// How often a creature is given a connection around a run of neurons, whatever
    /// `operators` has.
    pub skip_connection_rate: f64,
    /// When a creature counts as large, and is mostly given other weights and biases.
    pub sizes: AdaptiveMutationThresholds,
}

/// What the choice for one creature turns on.
#[derive(Debug, Clone, Copy)]
pub(super) struct Shape {
    pub(super) inputs: usize,
    pub(super) hidden: usize,
    pub(super) outputs: usize,
    pub(super) synapses: usize,
    /// Whether every signal has to run forwards.
    pub(super) forward_only: bool,
    /// Whether the creature is new and still growing, so that it loses nothing.
    pub(super) growing: bool,
}

impl Shape {
    const fn neurons(&self) -> usize {
        self.inputs + self.hidden + self.outputs
    }

    /// As many connections as fit when each runs forwards.
    const fn most_synapses(&self) -> usize {
        let between_hidden = self.hidden * self.hidden.saturating_sub(1) / 2;
        self.inputs * self.hidden + between_hidden + (self.inputs + self.hidden) * self.outputs
    }
}

impl Choice {
    /// Draws an operator that can change a creature of this `shape`.
    pub(super) fn draw(
        &self,
        shape: &Shape,
        random: Random<'_>,
    ) -> Result<MutationOperator, Error> {
        if self.skip_connection_rate > 0.0 && random() < self.skip_connection_rate {
            return Ok(MutationOperator::AddSkipConnection);
        }
        let usable = self.usable(shape);
        if usable.is_empty() {
            return Err(Error::option(
                Refusal::Other,
                format!(
                    "No valid mutation methods available for creature (forwardOnly={}) \
                     with config.feedbackLoop={}.",
                    shape.forward_only, self.feedback_loop
                ),
            ));
        }
        let those = |keep: fn(MutationOperator) -> bool| -> Vec<_> {
            usable.iter().copied().filter(|&one| keep(one)).collect()
        };
        // Drawn even when there is no weight or bias to change.
        let is_number = random() < self.number_rate(shape.neurons());
        let numbers = those(moves_a_number);
        let is_large = shape.neurons() >= self.sizes.large as usize;
        let among = if is_number && !numbers.is_empty() {
            numbers
        } else if is_large && self.sizes.large_topology_weight < 1.0 {
            those(|operator| !grows(operator))
        } else {
            Vec::new()
        };
        let among = if among.is_empty() { usable } else { among };
        Ok(among[below(among.len(), random)])
    }

    /// The operators that can change a creature of this `shape`.
    fn usable(&self, shape: &Shape) -> Vec<MutationOperator> {
        let can = |operator: MutationOperator| match operator {
            _ if shape.growing && !moves_a_number(operator) && !grows(operator) => false,
            MutationOperator::AddConnection => shape.synapses < shape.most_synapses(),
            MutationOperator::SubNeuron => shape.hidden > 0,
            MutationOperator::SwapNeurons => shape.hidden > 1,
            _ if is_recurrent(operator) => self.feedback_loop && !shape.forward_only,
            _ => true,
        };
        self.operators
            .iter()
            .copied()
            .filter(|&one| can(one))
            .collect()
    }

    /// How often a creature of so many neurons has a weight or a bias changed.
    fn number_rate(&self, neurons: usize) -> f64 {
        let AdaptiveMutationThresholds {
            medium,
            large,
            large_topology_weight,
        } = self.sizes;
        let when_large = 1.0 - large_topology_weight;
        let neurons = neurons as u64;
        if neurons >= large {
            when_large
        } else if neurons >= medium {
            let along = (neurons - medium) as f64 / (large - medium) as f64;
            USUAL + along * (when_large - USUAL)
        } else {
            USUAL
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::options::Value;
    use neat_core::mutate::MutationOperator::*;

    const EVERY: [MutationOperator; 13] = [
        AddNeuron,
        SubNeuron,
        AddConnection,
        SubConnection,
        ModifyWeight,
        ModifyBias,
        ModifySquash,
        AddSelfConnection,
        SubSelfConnection,
        AddBackConnection,
        SubBackConnection,
        SwapNeurons,
        AddSkipConnection,
    ];

    fn choice(operators: &[MutationOperator]) -> Choice {
        Choice {
            operators: operators.to_vec(),
            feedback_loop: false,
            skip_connection_rate: 0.0,
            sizes: AdaptiveMutationThresholds::read(&Value::Undefined).unwrap(),
        }
    }

    const fn shape(inputs: usize, hidden: usize, outputs: usize, synapses: usize) -> Shape {
        Shape {
            inputs,
            hidden,
            outputs,
            synapses,
            forward_only: true,
            growing: false,
        }
    }

    /// Answers `draws` in turn, then complains.
    fn given(draws: &[f64]) -> impl FnMut() -> f64 {
        let mut draws = draws.iter().copied();
        move || draws.next().expect("no more draws were expected")
    }

    /// The operators drawn in many tries, each once.
    fn drawn(choice: &Choice, shape: &Shape) -> Vec<MutationOperator> {
        let mut numbers = crate::random::SeededRandom::new(7);
        let mut seen = Vec::new();
        for _ in 0..2_000 {
            let one = choice.draw(shape, &mut || numbers.next()).unwrap();
            if !seen.contains(&one) {
                seen.push(one);
            }
        }
        seen
    }

    #[test]
    fn a_forward_only_creature_is_given_no_loops() {
        let mut looping = choice(&EVERY);
        looping.feedback_loop = true;
        let forward = shape(3, 4, 2, 5);
        assert!(
            !drawn(&looping, &forward)
                .iter()
                .any(|&one| is_recurrent(one))
        );
        let free = Shape {
            forward_only: false,
            ..forward
        };
        assert_eq!(drawn(&looping, &free).len(), EVERY.len());
        assert!(
            !drawn(&choice(&EVERY), &free)
                .iter()
                .any(|&one| is_recurrent(one))
        );
    }

    #[test]
    fn nothing_is_taken_from_a_creature_that_has_none_of_it() {
        let every = choice(&EVERY);
        let bare = drawn(&every, &shape(3, 0, 2, 5));
        assert!(!bare.contains(&SubNeuron) && !bare.contains(&SwapNeurons));
        assert!(bare.contains(&AddConnection));
        let one = drawn(&every, &shape(3, 1, 2, 5));
        assert!(one.contains(&SubNeuron) && !one.contains(&SwapNeurons));
        assert!(drawn(&every, &shape(3, 2, 2, 5)).contains(&SwapNeurons));
    }

    #[test]
    fn a_creature_with_every_connection_is_given_no_other() {
        // 3 inputs to 4 hidden, 6 between those, and 7 to each of 2 outputs.
        assert_eq!(shape(3, 4, 2, 0).most_synapses(), 12 + 6 + 14);
        let every = choice(&EVERY);
        assert!(drawn(&every, &shape(3, 4, 2, 31)).contains(&AddConnection));
        assert!(!drawn(&every, &shape(3, 4, 2, 32)).contains(&AddConnection));
    }

    #[test]
    fn a_new_creature_only_grows_and_tunes() {
        let growing = Shape {
            growing: true,
            ..shape(3, 4, 2, 5)
        };
        let mut kept = drawn(&choice(&EVERY), &growing);
        kept.sort_by_key(|&one| super::super::name(one));
        assert_eq!(kept, [AddConnection, AddNeuron, ModifyBias, ModifyWeight]);
    }

    #[test]
    fn a_creature_that_nothing_can_change_is_refused() {
        let refused = choice(&[SubNeuron]).draw(&shape(3, 0, 2, 5), &mut || 0.5);
        let message = "No valid mutation methods available for creature (forwardOnly=true) \
                       with config.feedbackLoop=false.";
        assert_eq!(refused, Err(Error::option(Refusal::Other, message)));
    }

    #[test]
    fn a_skip_connection_comes_before_every_other_choice() {
        let mut skipping = choice(&[ModifyBias]);
        skipping.skip_connection_rate = 0.3;
        let shape = shape(3, 4, 2, 5);
        assert_eq!(
            skipping.draw(&shape, &mut given(&[0.29])),
            Ok(AddSkipConnection)
        );
        assert_eq!(
            skipping.draw(&shape, &mut given(&[0.3, 0.0, 0.0])),
            Ok(ModifyBias)
        );
    }

    #[test]
    fn a_larger_creature_is_tuned_more_and_grows_less() {
        let mut sized = choice(&EVERY);
        sized.sizes = AdaptiveMutationThresholds {
            medium: 100,
            large: 300,
            large_topology_weight: 0.05,
        };
        let rates = [99, 100, 200, 300, 5_000].map(|neurons| sized.number_rate(neurons));
        assert_eq!(rates, [0.75, 0.75, 0.85, 0.95, 0.95]);

        let large = shape(290, 8, 2, 400);
        let seen = drawn(&sized, &large);
        assert!(!seen.iter().any(|&one| grows(one)));
        assert!(seen.contains(&SubNeuron));
        // At a weight of one it is treated as any other.
        sized.sizes.large_topology_weight = 1.0;
        assert!(drawn(&sized, &large).contains(&AddNeuron));
        // With nothing else to do it still grows.
        let mut growing = choice(&[AddNeuron]);
        growing.sizes = AdaptiveMutationThresholds {
            large: 10,
            medium: 5,
            ..sized.sizes
        };
        assert_eq!(drawn(&growing, &large), [AddNeuron]);
    }

    #[test]
    fn a_weight_or_a_bias_is_drawn_three_times_in_four() {
        let every = choice(&[AddNeuron, ModifyWeight, ModifyBias]);
        let shape = shape(3, 4, 2, 5);
        assert_eq!(
            every.draw(&shape, &mut given(&[0.74, 0.0])),
            Ok(ModifyWeight)
        );
        assert_eq!(every.draw(&shape, &mut given(&[0.74, 0.5])), Ok(ModifyBias));
        assert_eq!(every.draw(&shape, &mut given(&[0.75, 0.0])), Ok(AddNeuron));
        assert_eq!(
            every.draw(&shape, &mut given(&[0.75, 0.99])),
            Ok(ModifyBias)
        );
    }
}
