//! Changes the creatures of a run at random.

use std::collections::HashMap;

use neat_core::Creature;
use neat_core::creature_load::{LoadOptions, LoadReport};
use neat_core::mutate::{MutationOperator, MutationOptions};

use super::events::Notes;
use super::member::Member;
use crate::Error;
use crate::discovery::log::Log;
use crate::mutation::{Choice, Id, Mutations, Planned, Rules, Subject, regularise};
use crate::options::EvolveConfig;
use crate::random::Numbers;

/// What a run mutates with that its options do not say.
#[derive(Debug, Clone, Default)]
pub struct Operators {
    /// The operators that there are.
    pub operators: Vec<MutationOperator>,
    /// The only squashes to draw from, each with how often. Without it all are.
    pub squashes: Option<Vec<(String, f64)>>,
}

impl Operators {
    /// Those that suit a creature without loops, and any squash.
    pub fn usual() -> Self {
        use MutationOperator::*;
        Self {
            operators: vec![
                AddNeuron,
                SubNeuron,
                AddConnection,
                SubConnection,
                ModifyWeight,
                ModifyBias,
                ModifySquash,
                SwapNeurons,
            ],
            squashes: None,
        }
    }

    fn rules(&self, config: &EvolveConfig) -> Rules {
        let mut changes = MutationOptions::default();
        changes.structural_weight_scale = config.structural_weight_scale;
        changes.structural_newborn_grace_rounds =
            u32::try_from(config.structural_newborn_grace_rounds).unwrap_or(u32::MAX);
        changes.skip_min_run_length = config.skip_min_run_length as usize;
        changes.deep_chain_squash_bias = config.deep_chain_squash_bias;
        changes.deep_chain_min_length = config.deep_chain_min_length as usize;
        changes.keep_output_squash = !config.squash_budget.fixed_output_squash.is_empty();
        changes.squash_weights = self.squashes.clone();
        let (weights, biases) = (&config.weight_regularisation, &config.bias_regularisation);
        regularise(&mut changes, weights, biases);
        Rules {
            choice: Choice {
                operators: self.operators.clone(),
                feedback_loop: config.feedback_loop,
                skip_connection_rate: config.skip_connection_rate,
                sizes: config.adaptive_mutation_thresholds.clone(),
            },
            amount: config.mutation_amount as usize,
            focus: config
                .focus_list
                .iter()
                .map(|&place| place as usize)
                .collect(),
            focus_rate: config.focus_rate,
            changes,
            squashes: config.squash_effectiveness.clone(),
            mcmc: config.mcmc.clone(),
        }
    }
}

/// How the creatures of one step are mutated.
#[derive(Debug, Clone, Default)]
pub(super) struct Round {
    /// How many of them are.
    pub rate: f64,
    /// Whether they are still growing, and so lose nothing.
    pub growing: bool,
    /// Whether a change of weights and biases that costs more may be taken back.
    pub by_chance: bool,
    /// The scores of the parents, by the child.
    pub parents: HashMap<Id, f64>,
}

/// Mutates the creatures of a run.
pub(super) struct Mutator {
    pub(super) mutations: Mutations,
    pub(super) round: Round,
    numbers: Numbers,
}

impl Mutator {
    /// `numbers` gives the seed of the numbers that the changes are drawn with.
    pub(super) fn new(operators: &Operators, config: &EvolveConfig, numbers: &Numbers) -> Self {
        Self {
            mutations: Mutations::new(operators.rules(config)),
            numbers: Numbers::new(numbers.step_seed()),
            round: Round {
                rate: config.mutation_rate,
                ..Round::default()
            },
        }
    }

    /// Mutates some of `members`, and says which of them are different. It answers
    /// `None` once `go_on` answered `false`.
    pub(super) fn mutate(
        &mut self,
        members: &mut [Member],
        notes: &Notes,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Vec<usize>>, Error> {
        let numbers = self.numbers.clone();
        let chosen = Mutations::chosen(members.len(), self.round.rate, &mut || numbers.next());
        let mut changed = Vec::new();
        for place in chosen {
            if !go_on() {
                return Ok(None);
            }
            if self.turn(&mut members[place], None, notes)? {
                changed.push(place);
            }
        }
        Ok(Some(changed))
    }

    /// Puts right what mutations may have left behind.
    pub(super) fn repair(&mut self, member: &mut Member, notes: &Notes) -> Result<(), Error> {
        self.turn(member, Some(&[]), notes).map(|_| ())
    }

    /// Makes these changes to a creature, or some at random, and says whether it is
    /// any different.
    pub(super) fn turn(
        &mut self,
        member: &mut Member,
        planned: Option<&[Planned]>,
        notes: &Notes,
    ) -> Result<bool, Error> {
        let feedback_loop = self.mutations.rules().choice.feedback_loop;
        let forward_only = member.creature().structure().forward_only || !feedback_loop;
        let (mut creature, put_right) = if forward_only && has_loop(member.creature()) {
            without_loops(member.creature())?
        } else {
            (member.creature().clone(), LoadReport::default())
        };
        let numbers = self.numbers.clone();
        let random = &mut || numbers.next();
        let drawn;
        let planned = if let Some(planned) = planned {
            planned
        } else {
            let growing = self.round.growing;
            drawn = self
                .mutations
                .plan(&creature, forward_only, growing, random)?;
            &drawn
        };
        let known = |score: Option<f64>| score.filter(|score| score.is_finite());
        let subject = Subject {
            id: member.id(),
            uuid: Some(member.uuid()),
            score: known(member.score()),
            parent_score: known(self.round.parents.get(&member.id()).copied()),
            forward_only,
            put_right,
        };
        let mut log = Log::default();
        let by_chance = self.round.by_chance;
        let mutations = &mut self.mutations;
        let turn = mutations.turn(
            &mut creature,
            &subject,
            planned,
            by_chance,
            &mut log,
            random,
        )?;
        if notes.verbose() {
            notes.add(log);
        }
        if turn.is_changed {
            *member.change() = creature;
        }
        Ok(turn.is_changed)
    }
}

fn has_loop(creature: &Creature) -> bool {
    let structure = creature.structure();
    if structure.forward_only {
        return false;
    }
    let places: HashMap<_, _> = structure
        .neurons
        .iter()
        .enumerate()
        .map(|(place, neuron)| (neuron.uuid.as_str(), place))
        .collect();
    structure.synapses.iter().any(|synapse| {
        let from = places.get(synapse.from_uuid.as_str());
        from.is_some_and(|from| Some(from) >= places.get(synapse.to_uuid.as_str()))
    })
}

fn without_loops(creature: &Creature) -> Result<(Creature, LoadReport), Error> {
    let options = LoadOptions {
        strip_recurrent: true,
        ..LoadOptions::default()
    };
    let text = creature.to_json().map_err(|cause| broken(&cause))?;
    Creature::load(&text, &options).map_err(|cause| broken(&cause))
}

pub(super) fn broken(cause: &dyn std::fmt::Display) -> Error {
    Error::invalid(format!("a creature of the run is broken: {cause}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::colour::Colours;
    use crate::evolve::member::tests::small;
    use crate::evolve::recorded::config;

    fn mutator(options: &str) -> Mutator {
        Mutator::new(
            &Operators::usual(),
            &config(options),
            &Numbers::new(Some(3)),
        )
    }

    fn notes() -> Notes {
        Notes::new(false, Colours(false))
    }

    /// Two inputs, one hidden neuron that hears itself, and an output.
    fn looping() -> Creature {
        Creature::from_json(
            r#"{"input":2,"output":1,"forwardOnly":false,"neurons":[
            {"type":"hidden","uuid":"hidden","bias":0.1,"squash":"TANH"},
            {"type":"output","uuid":"output-0","bias":0,"squash":"IDENTITY"}],"synapses":[
            {"fromUUID":"input-0","toUUID":"hidden","weight":0.5},
            {"fromUUID":"input-1","toUUID":"output-0","weight":0.5},
            {"fromUUID":"hidden","toUUID":"hidden","weight":0.5},
            {"fromUUID":"hidden","toUUID":"output-0","weight":0.5}]}"#,
        )
        .unwrap()
    }

    #[test]
    fn some_creatures_change_and_the_others_stay() {
        let mut mutator = mutator(r#"{"mutationRate": 0.5, "seed": 3}"#);
        let mut members: Vec<_> = (1..=40).map(|own| Member::new(small(own.into()))).collect();
        let before = members.clone();
        let changed = mutator.mutate(&mut members, &notes(), &|| true);
        let changed = changed.unwrap().unwrap();
        assert!((5..=35).contains(&changed.len()), "{changed:?}");
        for (place, (now, before)) in members.iter().zip(&before).enumerate() {
            assert_eq!(now.id(), before.id());
            let is_same = now.creature() == before.creature();
            assert_eq!(is_same, !changed.contains(&place), "creature {place}");
        }
    }

    #[test]
    fn a_run_that_is_told_to_stop_mutates_no_more() {
        let mut mutator = mutator(r#"{"mutationRate": 1}"#);
        let mut members = [Member::new(small(1.0)), Member::new(small(2.0))];
        let before = members.clone();
        let changed = mutator.mutate(&mut members, &notes(), &|| false);
        assert_eq!(changed.unwrap(), None);
        for (now, before) in members.iter().zip(&before) {
            assert_eq!(now.uuid(), before.uuid());
        }
    }

    #[test]
    fn a_loop_is_taken_out_unless_the_run_has_loops() {
        for (options, is_kept) in [("{}", false), (r#"{"feedbackLoop": true}"#, true)] {
            let mut member = Member::new(looping());
            mutator(options).repair(&mut member, &notes()).unwrap();
            assert_eq!(has_loop(member.creature()), is_kept, "{options}");
            Creature::from_json(&member.creature().to_json().unwrap()).unwrap();
        }
    }
}
