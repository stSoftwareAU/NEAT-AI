//! What a run keeps from one generation to the next, and how it starts out.

use std::sync::Arc;

use neat_core::Creature;

use super::breed::Breeder;
use super::events::Notes;
use super::heavy::{Controls, Ends, Heavy, Means};
use super::judge::Hearing;
use super::member::Member;
use super::mutate::{Mutator, Operators, broken};
use super::plateau::Plateau;
use super::play::Episodes;
use super::stock::Stock;
use super::unique::Replacing;
use super::watchdog::Whereabouts;
use crate::checkpoint::Warmup;
use crate::crispr::{Dna, Refused};
use crate::error::Error;
use crate::js_text::number;
use crate::mutation::Id;
use crate::random::{Numbers, shuffle};
use crate::species::History;
use crate::tuning::Outcomes;

#[cfg(test)]
mod tests;

/// A piece of DNA to try, with its name.
#[derive(Debug, Clone)]
pub(super) struct Piece {
    pub(super) name: String,
    /// The DNA, or why it cannot be used.
    pub(super) dna: Result<Dna, Refused>,
}

/// What a run is given.
pub(super) struct Given {
    pub(super) means: Means,
    pub(super) ends: Ends,
    /// Where others find the searches of the run.
    pub(super) controls: Arc<Controls>,
    /// Where the caller answers what it is asked.
    pub(super) hearing: Arc<Hearing>,
    /// What the creatures play, if that is what they learn from.
    pub(super) episodes: Option<Episodes>,
    pub(super) operators: Operators,
    pub(super) dna: Vec<Piece>,
    /// The seed of the run, and the numbers that follow from it.
    pub(super) seed: Option<u32>,
    pub(super) numbers: Numbers,
}

/// A run between two generations.
pub(super) struct State {
    pub(super) means: Means,
    pub(super) notes: Arc<Notes>,
    /// What it is doing.
    pub(super) here: Arc<Whereabouts>,
    pub(super) ends: Ends,
    pub(super) hearing: Arc<Hearing>,
    pub(super) episodes: Option<Episodes>,
    pub(super) numbers: Numbers,
    /// Names the parts that the run itself adds to creatures.
    pub(super) new_uuid: Box<dyn FnMut() -> String + Send>,
    pub(super) mutator: Mutator,
    pub(super) dna: Vec<Piece>,
    /// The place of the piece of DNA to try next.
    pub(super) next_dna: usize,
    /// The population, best first once it has scores.
    pub(super) members: Vec<Member>,
    /// How many generations were started.
    pub(super) generation: u32,
    pub(super) warmup: Warmup,
    /// Whether the structure of creatures was locked in the last generation.
    pub(super) was_locked: bool,
    /// The creatures that keep their connections without weight until the warm-up ends.
    waiting: Vec<Id>,
    /// The fittest creature so far.
    pub(super) fittest: Option<Member>,
    pub(super) plateau: Plateau,
    pub(super) history: History,
    /// Whether tuning made the fittest of the last generations.
    pub(super) tuned: Outcomes,
    pub(super) heavy: Heavy,
}

impl State {
    /// A run without a population yet.
    pub(super) fn new(given: Given, notes: Arc<Notes>) -> Result<Self, Error> {
        let Given {
            means,
            ends,
            controls,
            hearing,
            episodes,
            operators,
            mut dna,
            seed,
            numbers,
        } = given;
        let config = &means.config;
        shuffle(&mut dna, &mut || numbers.next());
        Ok(Self {
            heavy: Heavy::start(means.clone(), ends, controls, &notes)?,
            mutator: Mutator::new(&operators, config, &numbers),
            plateau: Plateau::new(config.plateau_detection.clone()),
            tuned: Outcomes::new(config.fine_tune_population.success_rate_window as usize),
            history: History::default(),
            new_uuid: Box::new(Numbers::uuids(seed)),
            next_dna: 0,
            members: Vec::new(),
            generation: 0,
            warmup: Warmup::default(),
            was_locked: false,
            waiting: Vec::new(),
            fittest: None,
            means,
            notes,
            here: Arc::default(),
            ends,
            hearing,
            episodes,
            numbers,
            dna,
        })
    }

    /// Makes the first population, of `first`, `others` and mutated copies of `first`.
    ///
    /// Says whether it did. It stops once `go_on` answers `false`.
    pub(super) fn populate(
        &mut self,
        first: Creature,
        others: Vec<Creature>,
        go_on: &dyn Fn() -> bool,
    ) -> Result<bool, Error> {
        self.resume_warmup(&first, &others);
        let first = Member::new(first);
        let mut members = vec![first.clone()];
        members.extend(others.into_iter().map(Member::new));
        let mut given: Vec<Id> = members[1..].iter().map(Member::id).collect();
        given.push(first.id());

        self.mutator.round.growing = self.warmup.is_growing();
        while members.len() < self.means.config.population_size as usize {
            let mut one = [first.copy()];
            let Some(changed) = self.mutator.mutate(&mut one, &self.notes, go_on)? else {
                return Ok(false);
            };
            let [mut one] = one;
            if changed.is_empty() {
                self.mutator.repair(&mut one, &self.notes)?;
            }
            members.push(one);
        }

        self.waiting = given;
        self.members = members;
        self.drop_zero_weights()?;
        let members = std::mem::take(&mut self.members);
        let mut stock = Stock::default();
        let Some(members) = self.keep_one_of_each(members, &mut stock, go_on)? else {
            return Ok(false);
        };
        self.members = members;
        Ok(true)
    }

    /// Goes on with a warm-up that an earlier run had begun.
    fn resume_warmup(&mut self, first: &Creature, others: &[Creature]) {
        let of_first = Warmup::of(first);
        if of_first.generations <= 0.0 {
            return;
        }
        let of_others = others.iter().map(|other| Warmup::of(other).current);
        let current = of_others.fold(of_first.current, f64::max);
        self.warmup = Warmup {
            current,
            ..of_first
        };
        let source = if current <= 0.0 {
            "none"
        } else if of_first.current >= current {
            "primary-seed"
        } else {
            "population"
        };
        self.was_locked = self.warmup.is_locked();
        let lock = if self.was_locked { "active" } else { "lifted" };
        self.notes.info(format!(
            "warm-up: resumed currentGeneration={} / warmupGenerations={} (lock {lock}, source={source})",
            number(current),
            number(of_first.generations),
        ));
    }

    /// Takes the connections without weight out of the creatures that the run was
    /// given, unless the warm-up still keeps them as they are.
    pub(super) fn drop_zero_weights(&mut self) -> Result<(), Error> {
        if self.warmup.is_locked() {
            return Ok(());
        }
        for id in std::mem::take(&mut self.waiting) {
            let Some(member) = self.members.iter_mut().find(|member| member.id() == id) else {
                continue;
            };
            let mut creature = member.creature().clone();
            let is_changed = creature
                .drop_zero_weights(&[])
                .map_err(|cause| broken(&cause))?;
            if is_changed {
                *member.change() = creature;
            }
        }
        Ok(())
    }

    /// Puts others in the place of creatures that there are more than one of, or that an
    /// earlier run had. `stock` has the creatures to breed them from.
    pub(super) fn keep_one_of_each(
        &mut self,
        members: Vec<Member>,
        stock: &mut Stock,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Vec<Member>>, Error> {
        let config = &*self.means.config;
        let breeder = Breeder::new(config, &self.numbers, config.threads as usize, &self.notes)?;
        Replacing {
            config,
            breeder: &breeder,
            stock,
            mutator: &mut self.mutator,
            new_uuid: &mut *self.new_uuid,
            notes: &self.notes,
            go_on,
        }
        .keep_one_of_each(members)
    }
}
