//! The creatures that a run breeds from, by species.

use std::collections::{BTreeMap, HashMap};

use neat_core::Creature;

use super::member::Member;
use crate::Error;
use crate::breeding::{Candidates, Hidden};
use crate::species::{Build, Genus, Species};

/// What a neuron without a squash computes.
const NO_SQUASH: &str = "IDENTITY";

/// The creatures that a run breeds from. Each is there once, whatever its tags are.
#[derive(Debug, Clone, Default)]
pub(super) struct Stock {
    pub(super) genus: Genus,
    /// In the order that they joined the genus.
    members: Vec<Member>,
}

impl Stock {
    /// Adds a creature, unless one like it in every way is there.
    pub(super) fn add(&mut self, member: &Member) {
        self.genus.add(member.uuid(), &build_of(member.creature()));
        if self.genus.len() > self.members.len() {
            self.members.push(member.clone());
        }
    }

    /// The creatures, in the order that they were added.
    pub(super) fn members(&self) -> &[Member] {
        &self.members
    }

    /// The species that a creature like this is of, if there is one.
    pub(super) fn species_like(&self, creature: &Creature) -> Option<&Species> {
        self.genus
            .species_with(&build_of(creature).likeness().key())
    }

    /// The UUIDs of the creatures of a species.
    pub(super) fn uuids_of(&self, species: &Species) -> Vec<String> {
        let members = species.members.iter().map(|&place| &self.members[place]);
        members.map(|member| member.uuid().to_owned()).collect()
    }

    /// Takes the statistics of every species.
    pub(super) fn measure(&mut self) -> Result<(), Error> {
        self.genus.measure(&self.scores())
    }

    fn scores(&self) -> Vec<f64> {
        let scores = self.members.iter().map(Member::score);
        scores.map(|score| score.unwrap_or(f64::NAN)).collect()
    }

    /// What parents are chosen by. The hidden neurons are only there for a run that
    /// goes `by_likeness`.
    pub(super) fn candidates(&self, by_likeness: bool) -> Candidates {
        let members = self.members.iter().enumerate();
        let unscored = members.filter(|(_, member)| !member.rank().is_finite());
        let earlier = unscored.filter_map(|(place, member)| {
            let score = member.tagged_number("score")?;
            score.is_finite().then_some((place, score))
        });
        Candidates {
            scores: self.scores(),
            earlier: earlier.collect(),
            hidden: if by_likeness {
                self.hidden()
            } else {
                Hidden::default()
            },
        }
    }

    fn hidden(&self) -> Hidden {
        let mut places = HashMap::new();
        let mut uuids = Vec::new();
        let neurons = self.members.iter().map(|member| {
            let neurons = member.creature().structure().neurons.iter();
            let hidden = neurons.filter(|neuron| neuron.neuron_type == "hidden");
            let hidden = hidden.map(|neuron| {
                *places.entry(neuron.uuid.as_str()).or_insert_with(|| {
                    uuids.push(neuron.uuid.clone());
                    uuids.len() - 1
                })
            });
            hidden.collect()
        });
        let neurons = neurons.collect();
        Hidden { uuids, neurons }
    }
}

fn build_of(creature: &Creature) -> Build {
    let creature = creature.structure();
    let mut squashes = BTreeMap::from([(NO_SQUASH, creature.input)]);
    for neuron in &creature.neurons {
        let squash = neuron.squash.as_deref().unwrap_or(NO_SQUASH);
        *squashes.entry(squash).or_default() += 1;
    }
    let squashes = squashes.into_iter().filter(|&(_, count)| count > 0);
    Build {
        neurons: creature.input + creature.neurons.len(),
        outputs: creature.output,
        synapses: creature.synapses.len(),
        squashes: squashes
            .map(|(squash, count)| (squash.to_owned(), count))
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::super::recorded::{Recorded, get, is_near, number, text};
    use super::*;

    #[test]
    fn a_generation_has_the_species_that_typescript_found() {
        let recorded = Recorded::read();
        let mut stock = Stock::default();
        for member in recorded.ranked() {
            stock.add(&member);
        }
        stock.measure().unwrap();
        let mut species: Vec<_> = stock.genus.species().iter().collect();
        species.sort_by(|a, b| a.key.cmp(&b.key));

        let expected = recorded.list("species");
        assert_eq!(species.len(), expected.len());
        for (species, expected) in species.into_iter().zip(expected) {
            assert_eq!(species.key, text(expected, "speciesKey"));
            let found = &species.statistics;
            assert_eq!(found.size as f64, number(expected, "size"));
            for (found, name) in [
                (found.best, "bestRawFitness"),
                (found.mean, "meanRawFitness"),
                (found.adjusted, "adjustedFitness"),
            ] {
                let expected = number(expected, name);
                assert!(
                    is_near(found, expected),
                    "{name}: {found} is not {expected}"
                );
            }
            // The champion's copies and the tuned ones came later.
            let expected = get(expected, "creatures").as_array().unwrap();
            for (&place, expected) in species.members.iter().zip(expected) {
                assert_eq!(Some(stock.members()[place].uuid()), expected.as_str());
            }
        }
    }

    #[test]
    fn a_creature_joins_once() {
        let mut stock = Stock::default();
        let member = &Recorded::read().ranked()[0];
        stock.add(member);
        stock.add(&member.copy());
        assert_eq!(stock.members().len(), 1);
    }
}
