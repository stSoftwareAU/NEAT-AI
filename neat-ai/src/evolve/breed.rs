//! Breeds the children of a generation.

use std::collections::HashMap;
use std::time::Instant;

use neat_core::crossover::BreedOptions;

use super::events::Notes;
use super::lanes::in_lanes;
use super::member::Member;
use super::stock::Stock;
use crate::Error;
use crate::breeding::{self, Breeding, Fitness, Pair, Random, Rules};
use crate::mutation::Id;
use crate::options::EvolveConfig;
use crate::random::Numbers;

/// The children of one generation.
#[derive(Debug, Default)]
pub(super) struct Brood {
    /// The children, in the order that their parents were chosen.
    pub(super) children: Vec<Member>,
    /// The score of a parent, by the child.
    pub(super) parents: HashMap<Id, f64>,
    /// How long the threads were busy with them, in milliseconds.
    pub(super) busy_ms: f64,
}

/// How a run breeds.
#[derive(Debug)]
pub(super) struct Breeder<'a> {
    config: &'a EvolveConfig,
    rules: Rules,
    options: BreedOptions,
    numbers: &'a Numbers,
    threads: usize,
    notes: &'a Notes,
}

/// A mother and a father, and the seed for what their child is drawn with.
struct Parents<'a> {
    mother: &'a Member,
    father: &'a Member,
    seed: Option<u32>,
}

impl<'a> Breeder<'a> {
    /// It draws from the `numbers` of the run, and breeds on so many `threads`.
    pub(super) fn new(
        config: &'a EvolveConfig,
        numbers: &'a Numbers,
        threads: usize,
        notes: &'a Notes,
    ) -> Result<Self, Error> {
        Ok(Self {
            config,
            rules: Rules {
                selection: config.selection.parse()?,
                pressure: config.selection_pressure.clone(),
                fitness: Fitness::of(&config.mcmc, &config.fitness_sharing),
                global_rate: config.global_breeding_rate,
                diversity_rate: config.diversity_breeding_rate,
                gating: config.compatibility_gating.clone(),
            },
            options: BreedOptions {
                genetic_compatibility_threshold: config.genetic_compatibility_threshold,
                inter_species_crossover_threshold: config.inter_species_crossover_threshold,
                forward_only: Some(!config.feedback_loop),
            },
            numbers,
            threads,
            notes,
        })
    }

    /// Breeds `count` children. `places` says how many of the mothers come from which
    /// species. The answer is `None` once `go_on` answered `false`.
    ///
    /// Parents without a child this time have a copy of the mother in its place.
    pub(super) fn breed(
        &self,
        stock: &Stock,
        count: u64,
        places: &[(String, u64)],
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Brood>, Error> {
        if count == 0 {
            return Ok(Some(Brood::default()));
        }
        let mut breeding = self.pairs(stock, count, places, self.rules.global_rate)?;
        let choices = Numbers::new(self.numbers.step_seed());
        let mut parents = Vec::new();
        while let Some(Pair { mother, father }) = breeding.next(&mut || choices.next())? {
            parents.push(Parents {
                mother: &stock.members()[mother],
                father: &stock.members()[father],
                seed: self.numbers.step_seed(),
            });
        }

        let made = in_lanes(self.threads, &parents, go_on, |parents, _| {
            let from = Instant::now();
            let random = Numbers::new(parents.seed);
            let child = self.child(
                parents.mother,
                parents.father,
                &mut || random.next(),
                &mut Numbers::uuids(parents.seed),
            );
            (child, from.elapsed().as_secs_f64() * 1000.0)
        });
        let Some(made) = made else {
            return Ok(None);
        };
        let mut brood = Brood::default();
        for (Parents { mother, father, .. }, (child, ms)) in parents.iter().zip(made) {
            brood.busy_ms += ms;
            let child = child.or_else(|cause| {
                if self.config.tolerate_corrupt_parents {
                    self.notes.warn(format!("[breeding] {cause}"));
                    Ok(None)
                } else {
                    Err(cause)
                }
            })?;
            let child = child.unwrap_or_else(|| mother.copy());
            let scores = [mother.score(), father.score()].into_iter().flatten();
            if let Some(score) = scores.into_iter().find(|score| score.is_finite()) {
                brood.parents.insert(child.id(), score);
            }
            brood.children.push(child);
        }
        Ok(Some(brood))
    }

    /// Breeds one child in place of a creature that there is already, or none when
    /// they have none this time. `anywhere` lets the father come from any species.
    pub(super) fn breed_one(
        &self,
        stock: &Stock,
        anywhere: bool,
        new_uuid: &mut dyn FnMut() -> String,
    ) -> Result<Option<Member>, Error> {
        let global_rate = if anywhere {
            1.0
        } else {
            self.rules.global_rate
        };
        let mut breeding = self.pairs(stock, 1, &[], global_rate)?;
        let choices = Numbers::new(self.numbers.step_seed());
        let Some(Pair { mother, father }) = breeding.next(&mut || choices.next())? else {
            self.notes.warn("No father found");
            return Ok(None);
        };
        let (mother, father) = (&stock.members()[mother], &stock.members()[father]);
        self.child(mother, father, &mut || self.numbers.next(), new_uuid)
    }

    fn pairs(
        &self,
        stock: &Stock,
        count: u64,
        places: &[(String, u64)],
        global_rate: f64,
    ) -> Result<Breeding, Error> {
        let candidates = stock.candidates(self.rules.diversity_rate > 0.0);
        let rules = Rules {
            global_rate,
            ..self.rules.clone()
        };
        Breeding::new(stock.genus.clone(), candidates, rules, count, places)
    }

    fn child(
        &self,
        mother: &Member,
        father: &Member,
        random: Random,
        new_uuid: &mut dyn FnMut() -> String,
    ) -> Result<Option<Member>, Error> {
        let threshold = self.config.synthetic_alignment_threshold;
        let aligned = father.creature().aligned_to(mother.creature(), threshold);
        let child = breeding::child(
            mother.creature(),
            &aligned,
            mother.score(),
            &self.options,
            random,
            new_uuid,
        );
        let child = child.map_err(|cause| {
            Error::invalid(format!(
                "mother {} and father {}: {cause}",
                mother.uuid(),
                father.uuid()
            ))
        });
        Ok(child?.map(Member::new))
    }
}

#[cfg(test)]
mod tests {
    use super::super::recorded::{Recorded, config};
    use super::super::stock::Stock;
    use super::*;
    use crate::colour::Colours;

    fn stock() -> Stock {
        let mut stock = Stock::default();
        for member in Recorded::read().ranked() {
            stock.add(&member);
        }
        stock.measure().unwrap();
        stock
    }

    fn breed(threads: usize, go_on: &dyn Fn() -> bool) -> Option<Brood> {
        let config = config(r#"{"populationSize":20}"#);
        let numbers = Numbers::new(Some(5));
        let notes = Notes::new(false, Colours(false));
        let breeder = Breeder::new(&config, &numbers, threads, &notes).unwrap();
        breeder.breed(&stock(), 12, &[], go_on).unwrap()
    }

    #[test]
    fn the_same_children_whatever_the_threads() {
        let uuids = |brood: &Brood| -> Vec<String> {
            let children = brood.children.iter();
            children.map(|child| child.uuid().to_owned()).collect()
        };
        let one = breed(1, &|| true).unwrap();
        let four = breed(4, &|| true).unwrap();
        assert_eq!(uuids(&one), uuids(&four));
        assert_eq!(one.children.len(), 12);
        let known: Vec<_> = stock()
            .members()
            .iter()
            .map(|one| one.uuid().to_owned())
            .collect();
        assert!(uuids(&one).iter().any(|uuid| !known.contains(uuid)));
        for child in &one.children {
            assert!(child.creature().validate(&Default::default()).is_ok());
            assert_eq!(child.score(), None);
            assert!(one.parents[&child.id()].is_finite());
        }
    }

    #[test]
    fn a_run_that_is_over_breeds_nothing_more() {
        assert!(breed(2, &|| false).is_none());
    }

    #[test]
    fn one_child_has_parents_of_a_species_or_from_anywhere() {
        let config = config(r#"{"populationSize":20,"globalBreedingRate":0}"#);
        let numbers = Numbers::new(Some(5));
        let notes = Notes::new(false, Colours(false));
        let breeder = Breeder::new(&config, &numbers, 1, &notes).unwrap();
        let (stock, mut uuids) = (stock(), Numbers::uuids(Some(1)));
        for anywhere in [false, true] {
            // Some parents have no child.
            let mut tries = (0..20).map(|_| breeder.breed_one(&stock, anywhere, &mut uuids));
            let child = tries.find_map(Result::unwrap).unwrap();
            assert!(child.creature().validate(&Default::default()).is_ok());
        }
        assert!(notes.read(std::time::Duration::ZERO).is_empty());
    }
}
