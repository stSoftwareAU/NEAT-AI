//! Random changes to the creatures of a generation: which operator each is given,
//! whether what it did is kept, and what the operators have done for scores.

use neat_core::creature_load::LoadReport;
use neat_core::creature_type::Creature;
use neat_core::depth::Wiring;
use neat_core::magnitude_penalty::mean_magnitude_penalty;
use neat_core::mutate::{MutationError, MutationOperator, MutationOptions};

use crate::Error;
use crate::discovery::log::Log;
use crate::js_text::{parse_float, to_fixed};
use crate::options::{BiasRegularisation, Mcmc, SquashEffectiveness, WeightRegularisation};
use crate::species::Genus;

mod acceptance;
mod choice;
mod operator;
mod report;
mod squashes;

use acceptance::{Acceptance, Spreads};
pub use choice::Choice;
use choice::Shape;
use operator::moves_a_number;
pub use operator::{name, operator};
use report::Tally;
pub use report::{Attribution, Chance, Moves, Outcome, Places, Report};
use squashes::Squashes;

type Random<'a> = &'a mut dyn FnMut() -> f64;

/// What a caller knows a creature by. One is never used for another.
pub type Id = u64;

/// How the creatures of a run are changed.
#[derive(Debug, Clone)]
pub struct Rules {
    /// Which operators there are, and how one is chosen.
    pub choice: Choice,
    /// How many operators a creature is given in a turn.
    pub amount: usize,
    /// The places of neurons, inputs first, that are changed more often. With none,
    /// every neuron is as likely.
    pub focus: Vec<usize>,
    /// How often a change is kept to those.
    pub focus_rate: f64,
    /// What tunes the operators. Its record of squashes is kept up here.
    pub changes: MutationOptions,
    /// How that record is kept.
    pub squashes: SquashEffectiveness,
    /// When a change of weights and biases that costs more is kept.
    pub mcmc: Mcmc,
}

/// An operator, and the neurons to keep it to. With none it may change any.
pub type Planned = (MutationOperator, Vec<String>);

/// What there is to know of a creature that is not in it.
#[derive(Debug, Clone, Default)]
pub struct Subject<'a> {
    /// What it is known by.
    pub id: Id,
    /// Its UUID, when it has not changed since it got it.
    pub uuid: Option<&'a str>,
    /// Its own score.
    pub score: Option<f64>,
    /// The score of the parent it is most like.
    pub parent_score: Option<f64>,
    /// Whether every signal has to run forwards.
    pub forward_only: bool,
    /// What was put right when it was read.
    pub put_right: LoadReport,
}

/// What a turn came to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Turn {
    /// Whether an operator changed the creature, and that was kept.
    pub is_mutated: bool,
    /// Whether the creature is any different, if only because it was put right.
    pub is_changed: bool,
}

/// The state of a run that its mutations share.
#[derive(Debug, Clone)]
pub struct Mutations {
    rules: Rules,
    /// `None` when every change is kept.
    acceptance: Option<Acceptance>,
    squashes: Option<Squashes>,
    tally: Tally,
}

/// Limits `changes` of weights and biases as the options say.
pub(crate) fn regularise(
    changes: &mut MutationOptions,
    given_weights: &WeightRegularisation,
    given_biases: &BiasRegularisation,
) {
    let weights = &mut changes.weight_regularisation;
    weights.enabled = given_weights.enabled;
    weights.max_absolute = Some(given_weights.max_absolute_weight);
    weights.max_change = Some(given_weights.max_weight_change);
    weights.l2_strength = given_weights.l2_strength;
    weights.prefer_small_changes = given_weights.prefer_small_changes;
    weights.small_change_scale = given_weights.small_change_scale;

    let biases = &mut changes.bias_regularisation;
    biases.enabled = given_biases.enabled;
    biases.max_absolute = Some(given_biases.max_absolute_bias);
    biases.max_change = Some(given_biases.max_bias_change);
    biases.l2_strength = given_biases.l2_strength;
    biases.prefer_small_changes = given_biases.prefer_small_changes;
    biases.small_change_scale = given_biases.small_change_scale;
}

impl Mutations {
    /// A run that has not mutated anything.
    pub fn new(rules: Rules) -> Self {
        let mcmc = &rules.mcmc;
        Self {
            acceptance: mcmc.enabled.then(|| Acceptance::new(mcmc.clone())),
            squashes: Squashes::new(&rules.squashes),
            tally: Tally::default(),
            rules,
        }
    }

    /// How the creatures are changed.
    pub const fn rules(&self) -> &Rules {
        &self.rules
    }

    /// Which of `count` creatures get a turn, the last one first, when each does at
    /// this `rate`.
    pub fn chosen(count: usize, rate: f64, random: Random<'_>) -> Vec<usize> {
        (0..count).rev().filter(|_| random() <= rate).collect()
    }

    /// Draws the operators of a turn. A creature that is still `growing` loses
    /// nothing.
    pub fn plan(
        &self,
        creature: &Creature,
        forward_only: bool,
        growing: bool,
        random: Random<'_>,
    ) -> Result<Vec<Planned>, Error> {
        let structure = creature.structure();
        let shape = Shape {
            inputs: structure.input,
            hidden: structure.neurons.len().saturating_sub(structure.output),
            outputs: structure.output,
            synapses: structure.synapses.len(),
            forward_only,
            growing,
        };
        let one = |_| {
            let operator = self.rules.choice.draw(&shape, random)?;
            let is_focused = random() < self.rules.focus_rate;
            let focus = if is_focused {
                &self.rules.focus[..]
            } else {
                &[]
            };
            Ok((operator, names(creature, focus)))
        };
        (0..self.rules.amount).map(one).collect()
    }

    /// The turn that a caller chose for the creature. The neurons to keep a change to
    /// are given by their places, inputs first.
    pub fn planned(creature: &Creature, plan: &[(MutationOperator, Vec<usize>)]) -> Vec<Planned> {
        let one = |(operator, focus): &(_, Vec<_>)| (*operator, names(creature, focus));
        plan.iter().map(one).collect()
    }

    /// Gives the creature its turn: the `planned` changes, and then a repair. With
    /// nothing planned it is only repaired. When chance is not on the side of the
    /// changes the creature stays as it was, and it does when this fails.
    pub fn turn(
        &mut self,
        creature: &mut Creature,
        subject: &Subject<'_>,
        planned: &[Planned],
        by_chance: bool,
        log: &mut Log,
        random: Random<'_>,
    ) -> Result<Turn, Error> {
        let before = creature.clone();
        let turn = self.change(creature, &before, subject, planned, by_chance, log, random);
        if !matches!(
            turn,
            Ok(Turn {
                is_changed: true,
                ..
            })
        ) {
            *creature = before;
        }
        turn
    }

    #[expect(clippy::too_many_arguments, reason = "it is the body of `turn`")]
    fn change(
        &mut self,
        creature: &mut Creature,
        before: &Creature,
        subject: &Subject<'_>,
        planned: &[Planned],
        by_chance: bool,
        log: &mut Log,
        random: Random<'_>,
    ) -> Result<Turn, Error> {
        let refused = |error: MutationError| Error::invalid(error.to_string());
        self.rules.changes.squash_effect = self.squashes.as_ref().map(|own| own.effect().clone());
        let mut made = Vec::with_capacity(planned.len());
        for (operator, focus) in planned {
            let still_here = focus.iter().filter(|name| has(creature, name));
            let focus: Vec<_> = still_here.cloned().collect();
            let focus = (!focus.is_empty()).then_some(&focus[..]);
            let changes = &self.rules.changes;
            let mutation = creature.mutate_with(*operator, focus, changes, random);
            made.push((*operator, mutation.map_err(refused)?));
        }

        let was_put_right = subject.put_right != LoadReport::default();
        let is_mutated = made.iter().any(|(_, mutation)| mutation.is_some());
        let mut is_changed = is_mutated || was_put_right;
        let mut has_other_parts = is_mutated;
        if is_changed || planned.is_empty() {
            let forward_only = subject.forward_only;
            has_other_parts |= creature.repair(forward_only, random).map_err(refused)?;
            is_changed |= has_other_parts;
        }
        let is_sound = LoadReport {
            pruned_memetic: 0,
            ..subject.put_right
        } == LoadReport::default();
        if planned.is_empty() {
            if has_other_parts || !is_sound {
                creature.clear_memetic();
            }
        } else if is_changed {
            creature.clear_memetic();
            if is_sound
                && !creature.inherit_memetic(before)
                && let Some(score) = subject.score
            {
                creature.start_memetic(before, score);
            }
        }

        let score_before = score_to_beat(before, subject);
        let mut wiring = None;
        for (operator, mutation) in &made {
            let Some(mutation) = mutation else {
                self.tally.found_nothing(*operator);
                continue;
            };
            let site = mutation
                .site
                .as_ref()
                .filter(|_| !moves_a_number(*operator));
            let place = site.and_then(|site| {
                let structure = creature.structure();
                let place = structure
                    .neurons
                    .iter()
                    .position(|neuron| neuron.uuid == *site)?;
                let wiring = wiring.get_or_insert_with(|| Wiring::from(&*creature));
                Some(wiring.layer_bucket(structure.input + place))
            });
            self.tally
                .applied(subject.id, *operator, place, score_before);
            if let (Some(squashes), Some(change)) = (&mut self.squashes, &mutation.resquash) {
                squashes.changed(
                    subject.id,
                    change.role,
                    change.squash.clone(),
                    subject.score,
                );
            }
        }

        let only_numbers = planned
            .iter()
            .zip(&made)
            .all(|((operator, _), (_, mutation))| mutation.is_none() || moves_a_number(*operator));
        if let Some(acceptance) = self.acceptance.as_mut().filter(|_| by_chance)
            && is_mutated
            && only_numbers
        {
            let cost = magnitude(creature) - magnitude(before);
            let (is_kept, measured) = acceptance.decide(cost, subject.uuid, random);
            self.tally.decided(subject.id, is_kept);
            if !is_kept {
                let (cost, temperature) =
                    (to_fixed(measured, 6), to_fixed(acceptance.temperature(), 6));
                log.info(format!(
                    "[MCMC] Mutation rejected (δ={cost}, T={temperature})"
                ));
                return Ok(Turn::default());
            }
        }
        if is_mutated {
            for tag in ["approach", "approach-logged", "trainID", "trained"] {
                creature.tags_mut().remove(tag);
            }
        }
        Ok(Turn {
            is_mutated,
            is_changed,
        })
    }

    /// The creature `id` got a `score`. `milliseconds` is the time it took, when it
    /// was worked out for this generation.
    pub fn scored(&mut self, id: Id, score: f64, milliseconds: Option<f64>) {
        if let Some(squashes) = &mut self.squashes {
            squashes.scored(id, score);
        }
        if let Some(milliseconds) = milliseconds {
            self.tally.scored(id, score, milliseconds);
        }
    }

    /// Whether [`Self::spread`] has anything to do.
    pub fn needs_spreads(&self) -> bool {
        self.acceptance
            .as_ref()
            .is_some_and(Acceptance::needs_spreads)
    }

    /// Learns how the `scores` of a generation are spread, which its changes are
    /// measured against. They go by place in `genus`, whose `creatures` have these
    /// UUIDs.
    pub fn spread(&mut self, genus: &Genus, creatures: &[String], scores: &[f64]) {
        let enough = self.rules.mcmc.min_cohort_size;
        if let Some(acceptance) = self.acceptance.as_mut().filter(|own| own.needs_spreads()) {
            acceptance.set_spreads(Spreads::of(genus, creatures, scores, enough));
        }
    }

    /// Ends the changes of a generation of so many `species`: fewer of those that
    /// cost more are kept from now on, or more when creatures have become too alike.
    pub fn cool(&mut self, species: usize, log: &mut Log) {
        if let Some(acceptance) = &mut self.acceptance {
            acceptance.cool(species, log);
        }
    }

    /// Ends a generation, of which only `survivors` live on, and says what the
    /// operators did in it.
    pub fn finish(&mut self, survivors: &[Id]) -> Report {
        if let Some(squashes) = &mut self.squashes {
            squashes.finish();
        }
        self.tally.finish(survivors)
    }
}

/// The names of the neurons at these places, inputs first. A place that the creature
/// does not have is left out.
fn names(creature: &Creature, places: &[usize]) -> Vec<String> {
    let structure = creature.structure();
    let name = |&place: &usize| match place.checked_sub(structure.input) {
        None => Some(format!("input-{place}")),
        Some(place) => Some(structure.neurons.get(place)?.uuid.clone()),
    };
    places.iter().filter_map(name).collect()
}

/// Whether the creature has a neuron of this name.
fn has(creature: &Creature, name: &str) -> bool {
    let structure = creature.structure();
    let input = name
        .strip_prefix("input-")
        .and_then(|place| place.parse().ok());
    let is_input = input.is_some_and(|place: usize| place < structure.input);
    is_input || structure.neurons.iter().any(|neuron| neuron.uuid == name)
}

/// The score that a changed creature is compared with: its own, or else the one it is
/// tagged with, or its parent's.
fn score_to_beat(creature: &Creature, subject: &Subject<'_>) -> Option<f64> {
    let tagged = || parse_float(creature.tags().get("score")?);
    let known = |score: &f64| score.is_finite();
    let own = subject.score.filter(known);
    own.or_else(tagged)
        .or_else(|| subject.parent_score.filter(known))
}

/// What the weights and biases of a creature cost it.
fn magnitude(creature: &Creature) -> f64 {
    let structure = creature.structure();
    let weights = structure.synapses.iter().map(|synapse| synapse.weight);
    mean_magnitude_penalty(weights.chain(structure.neurons.iter().map(|neuron| neuron.bias)))
}

#[cfg(test)]
mod tests;
