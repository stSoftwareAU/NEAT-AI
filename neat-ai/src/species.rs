//! Creatures that are built alike are a species. They compete with each other for
//! the places that their species gets, so that one good design doesn't crowd out
//! the rest.

use std::collections::HashMap;

use icu_collator::Collator;
use sha1::{Digest, Sha1};

use crate::Error;
use crate::random::write_uuid;

mod stagnation;

pub use stagnation::{History, Standing};

/// The UUID namespace of a species, `1b671a64-40d5-491e-99b0-ac01ff1f5641`.
const NAMESPACE: u128 = 0x1b67_1a64_40d5_491e_99b0_ac01_ff1f_5641;

/// Creatures whose counts of hidden neurons fall in the same span of this size are
/// alike.
const NEURON_SPAN: usize = 10;

/// The same for synapses per neuron.
const SYNAPSE_SPAN: usize = 2;

/// How large a creature is, and what its neurons compute.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Build {
    /// Its neurons, the inputs as well.
    pub neurons: usize,
    /// How many of those are outputs.
    pub outputs: usize,
    /// Its synapses.
    pub synapses: usize,
    /// Each squash with the number of neurons that have it, in any order.
    pub squashes: Vec<(String, usize)>,
}

/// What two creatures of one species have in common.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Likeness {
    /// Which span of `NEURON_SPAN` its neurons are in, the outputs not counted.
    pub neurons: usize,
    /// Which span of `SYNAPSE_SPAN` its synapses per neuron are in.
    pub connectivity: usize,
    /// Each squash with `L` for one or two neurons, `M` for up to five and `H` for
    /// more.
    pub squashes: String,
}

impl Build {
    /// What makes it like others.
    pub fn likeness(&self) -> Likeness {
        let collator = Collator::try_new(Default::default(), Default::default())
            .expect("the root collation is compiled in");
        let mut squashes: Vec<_> = self.squashes.iter().collect();
        squashes.sort_by(|a, b| collator.compare(&a.0, &b.0));
        let squashes = squashes.into_iter().map(|(squash, count)| {
            let many = match count {
                ..=2 => 'L',
                3..=5 => 'M',
                _ => 'H',
            };
            format!("{squash}:{many}")
        });
        Likeness {
            neurons: self.neurons.saturating_sub(self.outputs) / NEURON_SPAN,
            connectivity: self
                .synapses
                .checked_div(self.neurons * SYNAPSE_SPAN)
                .unwrap_or(0),
            squashes: squashes.collect::<Vec<_>>().join(","),
        }
    }
}

impl Likeness {
    /// The key of the species, a UUID of version 5.
    pub fn key(&self) -> String {
        let Self {
            neurons,
            connectivity,
            squashes,
        } = self;
        let mut hash = Sha1::new_with_prefix(NAMESPACE.to_be_bytes());
        hash.update(format!("N{neurons}|C{connectivity}|{squashes}"));
        let bytes = hash.finalize()[..16]
            .try_into()
            .expect("a SHA-1 has 20 bytes");
        write_uuid(bytes, 5)
    }
}

/// How well the members of a species do. Those whose score is not finite count
/// towards the size alone.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Statistics {
    /// How many members there were when the scores were looked at.
    pub size: usize,
    /// The best score, or minus infinity when there is none.
    pub best: f64,
    /// The mean score, or 0 when there is none.
    pub mean: f64,
    /// The best score shared among all the members.
    pub adjusted: f64,
}

impl Default for Statistics {
    fn default() -> Self {
        Self {
            size: 0,
            best: f64::NEG_INFINITY,
            mean: 0.0,
            adjusted: f64::NEG_INFINITY,
        }
    }
}

impl Statistics {
    /// The statistics of a species whose members have these `scores`.
    pub fn of(scores: &[f64]) -> Self {
        let size = scores.len();
        let finite = || scores.iter().copied().filter(|score| score.is_finite());
        let counted = finite().count();
        if counted == 0 {
            return Self {
                size,
                ..Self::default()
            };
        }
        let best = finite().fold(f64::NEG_INFINITY, f64::max);
        Self {
            size,
            best,
            mean: finite().fold(0.0, |sum, score| sum + score) / counted as f64,
            adjusted: best / size as f64,
        }
    }
}

/// One species of a [`Genus`].
#[derive(Debug, Clone)]
pub struct Species {
    /// What its members share.
    pub key: String,
    /// The places of its members in the genus, in the order they joined.
    pub members: Vec<usize>,
    /// How well they did when [`Genus::measure`] last looked.
    pub statistics: Statistics,
}

/// The creatures of a generation, by species. A creature's place is how many joined
/// before it.
#[derive(Debug, Clone, Default)]
pub struct Genus {
    /// The species, in the order that their first members joined.
    species: Vec<Species>,
    /// By place.
    creatures: Vec<Member>,
    /// Where each species is, by its key.
    by_key: HashMap<String, usize>,
    /// The place of each creature, by its UUID.
    by_creature: HashMap<String, usize>,
}

/// A creature of a [`Genus`].
#[derive(Debug, Clone)]
struct Member {
    neurons: usize,
    /// Where its species is.
    species: usize,
}

impl Genus {
    /// Adds the creature `uuid` to the species it is like, and gives that species. A
    /// creature that is there already stays as it is.
    pub fn add(&mut self, uuid: &str, build: &Build) -> &Species {
        if let Some(&place) = self.by_creature.get(uuid) {
            return self.species_of(place);
        }
        let key = build.likeness().key();
        let at = *self.by_key.entry(key).or_insert_with_key(|key| {
            self.species.push(Species {
                key: key.clone(),
                members: Vec::new(),
                statistics: Statistics::default(),
            });
            self.species.len() - 1
        });
        let place = self.creatures.len();
        self.species[at].members.push(place);
        self.creatures.push(Member {
            neurons: build.neurons,
            species: at,
        });
        self.by_creature.insert(uuid.to_string(), place);
        &self.species[at]
    }

    /// The species of the creature at `place`.
    pub fn species_of(&self, place: usize) -> &Species {
        &self.species[self.creatures[place].species]
    }

    /// The place of the creature called `uuid`, if it is there.
    pub fn place_of(&self, uuid: &str) -> Option<usize> {
        self.by_creature.get(uuid).copied()
    }

    /// The species with the `key`, if there is one.
    pub fn species_with(&self, key: &str) -> Option<&Species> {
        self.by_key.get(key).map(|&at| &self.species[at])
    }

    /// How many creatures there are.
    pub fn len(&self) -> usize {
        self.creatures.len()
    }

    /// Whether there are none.
    pub fn is_empty(&self) -> bool {
        self.creatures.is_empty()
    }

    /// The species, in the order that their first members joined.
    pub fn species(&self) -> &[Species] {
        &self.species
    }

    /// Takes the statistics of every species. `scores` has one for each creature, in
    /// the order they joined.
    pub fn measure(&mut self, scores: &[f64]) -> Result<(), Error> {
        let (creatures, given) = (self.creatures.len(), scores.len());
        if creatures != given {
            return Err(Error::invalid(format!(
                "{creatures} creatures do not go with {given} scores"
            )));
        }
        for species in &mut self.species {
            let scores: Vec<_> = species.members.iter().map(|&at| scores[at]).collect();
            species.statistics = Statistics::of(&scores);
        }
        Ok(())
    }

    /// Shares `places` for children among the species that were measured. Each gets
    /// `least`, and the others go by the mean score, where one of 0 or less gets none.
    /// They go evenly when no species has more. When there are too few for that, the
    /// species take turns, in the order of their keys.
    pub fn places(&self, places: u64, least: u64) -> Vec<(&str, u64)> {
        let mut species: Vec<_> = self.species.iter().collect();
        let count = species.len() as u64;
        if places == 0 || count == 0 {
            return Vec::new();
        }
        let others = places.saturating_sub(least.saturating_mul(count));
        if others == 0 {
            species.sort_by(|a, b| a.key.cmp(&b.key));
            let turns = (0..count).map(|at| places / count + u64::from(at < places % count));
            let shares = species.iter().zip(turns).filter(|&(_, places)| places > 0);
            return shares
                .map(|(species, places)| (species.key.as_str(), places))
                .collect();
        }
        let worth = |species: &Species| {
            let Statistics { mean, adjusted, .. } = species.statistics;
            let score = [mean, adjusted].into_iter().find(|score| score.is_finite());
            score.map_or(0.0, |score| score.max(0.0))
        };
        let all: f64 = species.iter().map(|species| worth(species)).sum();
        let due = |species: &Species| match all {
            0.0 => (others / count) as f64,
            _ => worth(species) / all * others as f64,
        };
        let mut left = others;
        let mut shares: Vec<_> = species
            .iter()
            .map(|species| {
                let due = due(species);
                let whole = left.min(due as u64);
                left -= whole;
                (species.key.as_str(), least + whole, due.fract())
            })
            .collect();
        // What is left over goes to those who miss the most, one each.
        let mut order: Vec<_> = (0..shares.len()).collect();
        order.sort_by(|&a, &b| {
            let missed = shares[b].2.total_cmp(&shares[a].2);
            missed.then_with(|| shares[a].0.cmp(shares[b].0))
        });
        for at in order.into_iter().take(left as usize) {
            shares[at].1 += 1;
        }
        let shares = shares.into_iter();
        shares.map(|(key, places, _)| (key, places)).collect()
    }

    /// The species whose first member is nearest in size to a creature of `neurons`
    /// neurons, but for the one that the creature `uuid` is in. Of two that are as
    /// near it is the one with more members, or else the one that came first.
    pub fn closest(&self, uuid: &str, neurons: usize) -> Option<&Species> {
        let place = self.by_creature.get(uuid);
        self.nearest(neurons, place.map(|&place| self.creatures[place].species))
    }

    /// The same for the creature at `place`.
    pub fn closest_to(&self, place: usize) -> Option<&Species> {
        let Member { neurons, species } = self.creatures[place];
        self.nearest(neurons, Some(species))
    }

    fn nearest(&self, neurons: usize, own: Option<usize>) -> Option<&Species> {
        let others = self.species.iter().enumerate();
        others
            .filter(|&(at, _)| own != Some(at))
            .map(|(_, species)| species)
            .min_by_key(|Species { members, .. }| {
                let apart = self.creatures[members[0]].neurons.abs_diff(neurons);
                (apart, std::cmp::Reverse(members.len()))
            })
    }
}

#[cfg(test)]
mod tests;
