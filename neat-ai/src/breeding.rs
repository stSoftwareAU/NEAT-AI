//! Which creatures of a generation breed, and with whom, and what comes of it.
//!
//! Each child has a mother, chosen by how well she does, and then a father for her.
//! The caller has a [`child`] made of the two, on any thread, and says when a father
//! turns out to be unusable.

use std::collections::{HashMap, VecDeque};

use neat_core::genetic_distance::genetic_compatibility;
use neat_core::parent_choice::{
    AdvantageOptions, AdvantageShaping, FitnessRanking, ParentChoiceError, TournamentBounds,
    group_relative_advantages, most_diverse, shared_fitness, soft_compatibility_gate,
    tournament_size,
};

use crate::Error;
use crate::options::{CompatibilityGating, FitnessSharing, Mcmc, SelectionPressure};
use crate::species::Genus;

mod child;
mod survivors;

pub use child::child;
pub use survivors::Survivors;

/// So many fathers that cannot be used are tried for one mother.
const MOST_UNUSABLE: usize = 10;

/// So often a ranking may give the mother herself, or a father that was unusable,
/// before the others are ranked without them.
const MOST_REFUSED: usize = 16;

pub(crate) type Random<'a> = &'a mut dyn FnMut() -> f64;

/// How good scores are favoured.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Selection {
    /// By rank.
    Power,
    /// By score.
    FitnessProportionate,
    /// The best of a few.
    Tournament,
}

/// What mothers are compared by.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Fitness {
    /// Their scores.
    Score,
    /// Their scores divided by the size of their species, so that a large one does
    /// not take over.
    Shared,
    /// How much better they do than the rest of their species.
    Advantage(AdvantageOptions),
}

impl Fitness {
    /// What these options ask for. When both do, the advantage counts.
    pub fn of(mcmc: &Mcmc, sharing: &FitnessSharing) -> Self {
        let shaping = match mcmc.mcmc_advantage_mode.as_str() {
            "groupRelative" => AdvantageShaping::ZScore {
                eps: mcmc.advantage_eps,
                clip: mcmc.advantage_clip,
            },
            "rankShaped" => AdvantageShaping::CentredRank,
            _ if sharing.enabled => return Self::Shared,
            _ => return Self::Score,
        };
        Self::Advantage(AdvantageOptions {
            min_cohort_size: mcmc.min_cohort_size as usize,
            shaping,
        })
    }
}

/// How parents are chosen.
#[derive(Debug, Clone, PartialEq)]
pub struct Rules {
    /// How good scores are favoured.
    pub selection: Selection,
    /// How strongly.
    pub pressure: SelectionPressure,
    /// What mothers are compared by.
    pub fitness: Fitness,
    /// How often a father comes from anywhere, not only from the mother's species.
    pub global_rate: f64,
    /// How often a father is chosen by how alike he and the mother are, and not by
    /// his score.
    pub diversity_rate: f64,
    /// Which likeness is favoured then. Without it, the least.
    pub gating: CompatibilityGating,
}

impl std::str::FromStr for Selection {
    type Err = Error;

    fn from_str(name: &str) -> Result<Self, Error> {
        match name {
            "POWER" => Ok(Self::Power),
            "FITNESS_PROPORTIONATE" => Ok(Self::FitnessProportionate),
            "TOURNAMENT" => Ok(Self::Tournament),
            _ => Err(Error::invalid(format!("no such selection: {name}"))),
        }
    }
}

impl Rules {
    fn choose(&self, ranking: &FitnessRanking, random: Random) -> Result<usize, Error> {
        let pressure = &self.pressure;
        let choice = match self.selection {
            Selection::Power => ranking.power(pressure.power, random),
            Selection::FitnessProportionate => ranking.fitness_proportionate(random),
            Selection::Tournament => {
                let bounds = TournamentBounds {
                    min_size: pressure.adaptive_tournament_min_size as usize,
                    exponent: pressure.adaptive_tournament_sqrt_exponent,
                    cap_fraction: pressure.adaptive_tournament_cap_fraction,
                };
                let size = if pressure.adaptive_tournament {
                    tournament_size(ranking.order().len(), &bounds)
                } else {
                    pressure.tournament_size as usize
                };
                ranking.tournament(size, pressure.tournament_probability, random)
            }
        };
        choice.map_err(refused)
    }
}

fn refused(error: ParentChoiceError) -> Error {
    Error::invalid(error.to_string())
}

/// What the creatures of a genus are chosen by, in the order they joined.
#[derive(Debug, Clone, Default)]
pub struct Candidates {
    /// Their scores. One that is not finite is none.
    pub scores: Vec<f64>,
    /// The scores that those without one had earlier, by place.
    pub earlier: HashMap<usize, f64>,
    /// Their hidden neurons, for likeness.
    pub hidden: Hidden,
}

/// The hidden neurons of each creature.
#[derive(Debug, Clone, Default)]
pub struct Hidden {
    /// The UUIDs that there are.
    pub uuids: Vec<String>,
    /// Which of them each creature has.
    pub neurons: Vec<Vec<usize>>,
}

impl Hidden {
    fn of(&self, place: usize) -> impl Iterator<Item = &str> {
        let neurons = self.neurons.get(place).into_iter().flatten();
        neurons.filter_map(|&neuron| self.uuids.get(neuron).map(String::as_str))
    }

    fn compatibility(&self, a: usize, b: usize) -> f64 {
        genetic_compatibility(self.of(a), self.of(b))
    }
}

/// The places of two parents in their genus.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pair {
    /// The one that the child takes after.
    pub mother: usize,
    /// The other one.
    pub father: usize,
}

/// Where parents are looked for.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Pool {
    Everyone,
    Species(String),
}

/// A mother, while a father is looked for.
#[derive(Debug)]
struct Mating {
    mother: usize,
    pool: Pool,
    /// The last one is the father that she has.
    tried: Vec<usize>,
}

impl Mating {
    fn wants(&self, place: usize) -> bool {
        place != self.mother && !self.tried.contains(&place)
    }
}

/// The pairs that a generation is bred from.
///
/// It goes by the genus as it was at the start. Every ranking is made once and serves
/// all the pairs.
#[derive(Debug)]
pub struct Breeding {
    genus: Genus,
    candidates: Candidates,
    rules: Rules,
    mothers: FitnessRanking,
    /// By score, whatever mothers are compared by.
    rankings: HashMap<Pool, FitnessRanking>,
    /// How many mothers are still to come from each species, and from everyone at
    /// the end.
    mothers_due: VecDeque<(Pool, u64)>,
    mating: Option<Mating>,
}

impl Breeding {
    /// Starts on `count` pairs. Each species in `places` has so many of the mothers,
    /// as long as they last, and the rest come from everyone.
    pub fn new(
        genus: Genus,
        candidates: Candidates,
        rules: Rules,
        count: u64,
        places: &[(String, u64)],
    ) -> Result<Self, Error> {
        let mothers = mothers(&genus, &candidates, rules.fitness)?;
        let mut left = count;
        let mut mothers_due = VecDeque::new();
        for (species, places) in places {
            let places = left.min(*places);
            left -= places;
            if genus.species_with(species).is_some() {
                mothers_due.push_back((Pool::Species(species.clone()), places));
            }
        }
        mothers_due.push_back((Pool::Everyone, left));
        Ok(Self {
            genus,
            candidates,
            rules,
            mothers,
            rankings: HashMap::new(),
            mothers_due,
            mating: None,
        })
    }

    /// The next pair, or none when all have been given. There are fewer than were
    /// asked for when a mother has nobody to breed with.
    pub fn next(&mut self, random: Random) -> Result<Option<Pair>, Error> {
        while let Some(mother) = self.mother(random)? {
            let pool = self.fathers(mother, random);
            let tried = Vec::new();
            self.mating = pool.map(|pool| Mating {
                mother,
                pool,
                tried,
            });
            if let Some(pair) = self.father(random)? {
                return Ok(Some(pair));
            }
        }
        Ok(None)
    }

    /// Another pair in place of the last one, whose father could not be used. It has
    /// the same mother until she has had too many, and is then the next one.
    pub fn another(&mut self, random: Random) -> Result<Option<Pair>, Error> {
        match self.father(random)? {
            Some(pair) => Ok(Some(pair)),
            None => self.next(random),
        }
    }

    fn mother(&mut self, random: Random) -> Result<Option<usize>, Error> {
        while let Some((pool, due)) = self.mothers_due.front_mut() {
            if *due == 0 {
                self.mothers_due.pop_front();
                continue;
            }
            *due -= 1;
            return match pool.clone() {
                Pool::Everyone => self.rules.choose(&self.mothers, random),
                species => self.ranked(&species, random),
            }
            .map(Some);
        }
        Ok(None)
    }

    /// Where a father for the `mother` is looked for: anywhere, in her species, or in
    /// the closest one when she is alone in hers.
    fn fathers(&self, mother: usize, random: Random) -> Option<Pool> {
        if self.rules.global_rate > random() && self.genus.len() > 1 {
            return Some(Pool::Everyone);
        }
        let own = self.genus.species_of(mother);
        let species = if own.members.len() > 1 {
            own
        } else {
            self.genus.closest_to(mother)?
        };
        Some(Pool::Species(species.key.clone()))
    }

    /// The next father for the mother, or none when she has had enough.
    fn father(&mut self, random: Random) -> Result<Option<Pair>, Error> {
        let Some(mut mating) = self.mating.take() else {
            return Ok(None);
        };
        let Mating { mother, tried, .. } = &mating;
        let (mother, tried) = (*mother, tried.len());
        let left = self.members(&mating.pool).into_iter();
        let left: Vec<_> = left.filter(|&place| mating.wants(place)).collect();
        if left.is_empty() || tried >= MOST_UNUSABLE {
            return Ok(None);
        }
        let is_like = self.rules.diversity_rate > 0.0 && self.rules.diversity_rate > random();
        let father = if is_like {
            left[self.alike(mother, &left, random)?]
        } else {
            self.scored(&mating, &left, random)?
        };
        mating.tried.push(father);
        self.mating = Some(mating);
        Ok(Some(Pair { mother, father }))
    }

    /// One of the fathers that are `left`, by score.
    fn scored(&mut self, mating: &Mating, left: &[usize], random: Random) -> Result<usize, Error> {
        for _ in 0..MOST_REFUSED {
            let place = self.ranked(&mating.pool, random)?;
            if mating.wants(place) {
                return Ok(place);
            }
        }
        let ranking = self.ranking(left)?;
        Ok(left[self.rules.choose(&ranking, random)?])
    }

    /// Which of the `fathers` suits the `mother` by likeness.
    fn alike(&self, mother: usize, fathers: &[usize], random: Random) -> Result<usize, Error> {
        let hidden = &self.candidates.hidden;
        let mut compatibility = |at: usize| hidden.compatibility(mother, fathers[at]);
        let gating = &self.rules.gating;
        let choice = if gating.enabled && gating.power > 0.0 {
            let draws = gating.max_draws as usize;
            soft_compatibility_gate(
                fathers.len(),
                gating.power,
                draws,
                random,
                &mut compatibility,
            )
        } else {
            most_diverse(fathers.len(), &mut compatibility)
        };
        choice.map_err(refused)
    }

    /// The places of those in the `pool`.
    fn members(&self, pool: &Pool) -> Vec<usize> {
        match pool {
            Pool::Everyone => (0..self.genus.len()).collect(),
            Pool::Species(key) => {
                let species = self.genus.species_with(key);
                species.map_or_else(Vec::new, |species| species.members.clone())
            }
        }
    }

    /// One of the `pool`, chosen by score.
    fn ranked(&mut self, pool: &Pool, random: Random) -> Result<usize, Error> {
        if !self.rankings.contains_key(pool) {
            let ranking = self.ranking(&self.members(pool))?;
            self.rankings.insert(pool.clone(), ranking);
        }
        let choice = self.rules.choose(&self.rankings[pool], random)?;
        Ok(match pool {
            Pool::Everyone => choice,
            Pool::Species(_) => self.members(pool)[choice],
        })
    }

    /// Ranks the creatures at the `places` by score.
    fn ranking(&self, places: &[usize]) -> Result<FitnessRanking, Error> {
        let scores = places.iter().map(|&place| self.candidates.score(place));
        FitnessRanking::new(&scores.collect::<Vec<_>>()).map_err(refused)
    }
}

impl Candidates {
    /// The score of the creature at `place`, or else the one it had earlier.
    fn score(&self, place: usize) -> f64 {
        let score = self.scores[place];
        if score.is_finite() {
            return score;
        }
        self.earlier.get(&place).copied().unwrap_or(f64::NAN)
    }
}

/// Ranks every creature as a mother. One that the `fitness` has nothing for goes by
/// its score.
fn mothers(
    genus: &Genus,
    candidates: &Candidates,
    fitness: Fitness,
) -> Result<FitnessRanking, Error> {
    let (creatures, scores) = (genus.len(), &candidates.scores);
    if creatures != scores.len() {
        return Err(Error::invalid(format!(
            "{creatures} creatures do not go with {} scores",
            scores.len()
        )));
    }
    let adjusted = match fitness {
        Fitness::Score => Ok(vec![None; creatures]),
        Fitness::Shared => shared_fitness(scores, &species(genus, true)),
        Fitness::Advantage(options) => {
            group_relative_advantages(scores, &species(genus, false), &options)
        }
    };
    let adjusted = adjusted.map_err(refused)?.into_iter().enumerate();
    let adjusted = adjusted.map(|(place, adjusted)| {
        let adjusted = adjusted.filter(|score| score.is_finite());
        adjusted.unwrap_or_else(|| candidates.score(place))
    });
    FitnessRanking::new(&adjusted.collect::<Vec<_>>()).map_err(refused)
}

/// The species of each creature by number. With `measured` only of those that were
/// there when their species was measured: children join while others are still bred,
/// and have no score to share yet.
fn species(genus: &Genus, measured: bool) -> Vec<Option<usize>> {
    let mut numbers = vec![None; genus.len()];
    for (number, species) in genus.species().iter().enumerate() {
        let members = match species.statistics.size {
            size if measured && size > 0 => &species.members[..size],
            _ => &species.members,
        };
        for &place in members {
            numbers[place] = Some(number);
        }
    }
    numbers
}

#[cfg(test)]
mod tests;
