//! Keeps one creature of each kind in a population.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use super::breed::Breeder;
use super::events::Notes;
use super::member::Member;
use super::mutate::Mutator;
use super::stock::Stock;
use crate::Error;
use crate::options::EvolveConfig;

/// After so many tries, a father may come from any species.
const TRIES_AMONG_ITS_OWN: u64 = 12;
/// So many mutations of the creature itself are tried when nothing else was new.
const LAST_TRIES: u64 = 50;

/// What puts others in the place of creatures that there already are.
pub(super) struct Replacing<'a> {
    pub(super) config: &'a EvolveConfig,
    pub(super) breeder: &'a Breeder<'a>,
    /// Every creature of the new population joins it.
    pub(super) stock: &'a mut Stock,
    pub(super) mutator: &'a mut Mutator,
    pub(super) new_uuid: &'a mut dyn FnMut() -> String,
    pub(super) notes: &'a Notes,
    pub(super) go_on: &'a dyn Fn() -> bool,
}

/// The creatures that later ones must differ from.
struct Known {
    unique: HashSet<String>,
    /// The folder with the scores of earlier runs.
    earlier: Option<PathBuf>,
    seen: HashMap<String, bool>,
}

impl Known {
    /// Whether a run before this one has scored the creature.
    fn is_from_before(&mut self, uuid: &str) -> Result<bool, Error> {
        let Some(folder) = &self.earlier else {
            return Ok(false);
        };
        if let Some(&seen) = self.seen.get(uuid) {
            return Ok(seen);
        }
        let path = score_file(folder, uuid);
        let seen = path
            .try_exists()
            .map_err(|cause| Error::file(&path, "cannot look for a score", cause))?;
        self.seen.insert(uuid.to_owned(), seen);
        Ok(seen)
    }
}

/// Where the score of a creature is kept in the folder `experiments`.
pub(super) fn score_file(experiments: &Path, uuid: &str) -> PathBuf {
    let (start, end) = uuid.split_at(uuid.len().min(3));
    experiments
        .join("score")
        .join(start)
        .join(format!("{end}.txt"))
}

impl Replacing<'_> {
    /// The `population` without its duplicates. Each is replaced, or taken out while
    /// there are more creatures than there should be. So is one that an earlier run
    /// has scored, unless it is among the best.
    ///
    /// The answer is `None` once `go_on` answered `false`.
    pub(super) fn keep_one_of_each(
        mut self,
        mut population: Vec<Member>,
    ) -> Result<Option<Vec<Member>>, Error> {
        let start = Instant::now();
        let most = self.config.population_size as usize;
        if population.len() > most + 1 {
            self.debug(|| format!("Over populated {}, expected {most}.", population.len()));
        }
        for member in &population {
            self.stock.add(member);
        }
        let mut known = Known {
            unique: HashSet::new(),
            earlier: self.config.experiment_store.as_ref().map(PathBuf::from),
            seen: HashMap::new(),
        };
        let mut removed = HashSet::new();
        let mut first_of_each = Vec::new();
        for place in 0..population.len() {
            if known.unique.insert(population[place].uuid().to_owned()) {
                first_of_each.push(place);
            } else if !self.replace_or_remove(
                &mut population,
                place,
                "duplicate",
                &mut known,
                &mut removed,
            )? {
                return Ok(None);
            }
        }

        let from = Instant::now();
        for place in first_of_each {
            let is_old =
                !self.is_among_the_best(place) && known.is_from_before(population[place].uuid())?;
            if is_old
                && !self.replace_or_remove(
                    &mut population,
                    place,
                    "previous-experiment",
                    &mut known,
                    &mut removed,
                )?
            {
                return Ok(None);
            }
        }
        let previous_ms = from.elapsed().as_millis();

        if !removed.is_empty() {
            let mut place = 0..;
            population.retain(|_| place.next().is_some_and(|place| !removed.contains(&place)));
            self.notes.info(format!(
                "DeDuplication of {} creatures to {} in {}ms (previous experiment {previous_ms}ms)",
                removed.len(),
                population.len(),
                start.elapsed().as_millis(),
            ));
        }
        Ok((self.go_on)().then_some(population))
    }

    fn debug(&self, text: impl FnOnce() -> String) {
        if self.config.debug || self.config.verbose {
            self.notes.debug(text());
        }
    }

    fn is_among_the_best(&self, place: usize) -> bool {
        place as u64 <= self.config.elitism
    }

    /// Does something about the creature at `place`, and answers `false` when the run
    /// is over.
    fn replace_or_remove(
        &mut self,
        population: &mut [Member],
        place: usize,
        what: &str,
        known: &mut Known,
        removed: &mut HashSet<usize>,
    ) -> Result<bool, Error> {
        let left = population.len() - removed.len();
        if left as u64 > self.config.population_size {
            self.debug(|| {
                let place = place.saturating_sub(removed.len());
                format!("Culling {what} creature at {place} of {left}")
            });
            removed.insert(place);
            return Ok(true);
        }
        self.replace(population, place, known)
    }

    /// Finds another creature for `place`, and answers `false` when the run is over.
    fn replace(
        &mut self,
        population: &mut [Member],
        place: usize,
        known: &mut Known,
    ) -> Result<bool, Error> {
        let tries = self.config.max_dedup_retries;
        for attempt in 0..tries {
            if !(self.go_on)() {
                return Ok(false);
            }
            let child =
                self.breeder
                    .breed_one(self.stock, attempt >= TRIES_AMONG_ITS_OWN, self.new_uuid);
            let child = child.unwrap_or_else(|cause| {
                self.notes.warn(format!(
                    "[DeDuplicator] dropping invalid bred offspring (attempt {}/{tries}): {cause}",
                    attempt + 1
                ));
                None
            });
            if let Some(child) = child
                && self.is_new(&child, place, known)?
            {
                self.take(population, place, child, known);
                return Ok(true);
            }
            let Some(mutant) = self.mutant_of(&population[place])? else {
                return Ok(false);
            };
            if self.is_new(&mutant, place, known)? {
                self.take(population, place, mutant, known);
                return Ok(true);
            }
        }

        let of = population.len();
        for attempt in 1..=LAST_TRIES {
            let Some(mutant) = self.mutant_of(&population[place])? else {
                return Ok(false);
            };
            if !known.unique.contains(mutant.uuid()) {
                self.notes.warn(format!(
                    "De-duplication retry cap ({tries}) reached for creature at index {place} of \
                     {of}. Accepted unique fallback on attempt {attempt}."
                ));
            } else if attempt < LAST_TRIES {
                continue;
            } else {
                self.notes.warn(format!(
                    "De-duplication: force-accepting non-unique creature after {tries} retries + \
                     {LAST_TRIES} fallbacks for creature at index {place} of {of}."
                ));
            }
            self.take(population, place, mutant, known);
            break;
        }
        Ok(true)
    }

    /// A copy of the creature, mutated as those of this generation are, or none once
    /// the run is over.
    fn mutant_of(&mut self, member: &Member) -> Result<Option<Member>, Error> {
        let mut mutant = [member.copy()];
        mutant[0].keep_score(member.score());
        let mutated = self.mutator.mutate(&mut mutant, self.notes, self.go_on)?;
        let [mutant] = mutant;
        Ok(mutated.filter(|_| (self.go_on)()).map(|_| mutant))
    }

    fn is_new(&self, member: &Member, place: usize, known: &mut Known) -> Result<bool, Error> {
        if known.unique.contains(member.uuid()) {
            return Ok(false);
        }
        Ok(self.is_among_the_best(place) || !known.is_from_before(member.uuid())?)
    }

    fn take(&mut self, population: &mut [Member], place: usize, member: Member, known: &mut Known) {
        known.unique.insert(member.uuid().to_owned());
        self.stock.add(&member);
        population[place] = member;
    }
}

#[cfg(test)]
mod tests {
    use neat_core::mutate::MutationOperator;

    use super::super::member::tests::small;
    use super::super::mutate::Operators;
    use super::super::recorded::config;
    use super::*;
    use crate::colour::Colours;
    use crate::random::Numbers;

    /// What is left of these weights' creatures, by UUID, and what the run says of it.
    fn unique(options: &str, weights: &[f64]) -> (Vec<Member>, Vec<Member>, String) {
        let config = config(options);
        let numbers = Numbers::new(Some(7));
        let notes = Notes::new(false, Colours(false));
        let breeder = Breeder::new(&config, &numbers, 1, &notes).unwrap();
        let operators = Operators {
            operators: vec![MutationOperator::ModifyWeight],
            squashes: None,
        };
        let before: Vec<_> = weights.iter().map(|&one| Member::new(small(one))).collect();
        let after = Replacing {
            config: &config,
            breeder: &breeder,
            stock: &mut Stock::default(),
            mutator: &mut Mutator::new(&operators, &config, &numbers),
            new_uuid: &mut Numbers::uuids(Some(7)),
            notes: &notes,
            go_on: &|| true,
        };
        let after = after.keep_one_of_each(before.clone()).unwrap().unwrap();
        let said = format!("{:?}", notes.read(std::time::Duration::ZERO));
        (before, after, said)
    }

    fn uuids(members: &[Member]) -> Vec<&str> {
        members.iter().map(Member::uuid).collect()
    }

    #[test]
    fn a_duplicate_makes_way_for_another_creature() {
        let options = r#"{"populationSize":4,"mutationRate":1}"#;
        let (before, after, said) = unique(options, &[1.0, 2.0, 1.0, 3.0]);
        assert_eq!(after.len(), 4);
        assert_eq!(HashSet::<_>::from_iter(uuids(&after)).len(), 4);
        for place in [0, 1, 3] {
            assert_eq!(after[place].id(), before[place].id());
        }
        assert_eq!(said, "[]");
    }

    #[test]
    fn a_duplicate_goes_when_there_are_too_many() {
        let options = r#"{"populationSize":3,"mutationRate":1}"#;
        let (before, after, said) = unique(options, &[1.0, 1.0, 2.0, 3.0]);
        assert_eq!(uuids(&after), uuids(&before[1..]));
        assert!(
            said.contains("DeDuplication of 1 creatures to 3 in"),
            "{said}"
        );
    }

    #[test]
    fn a_duplicate_stays_when_nothing_else_is_found() {
        let options = r#"{"populationSize":2,"mutationRate":0.0011}"#;
        let (before, after, said) = unique(options, &[1.0, 1.0]);
        assert_eq!(uuids(&after), uuids(&before));
        assert!(
            said.contains("force-accepting non-unique creature after 16"),
            "{said}"
        );
    }

    #[test]
    fn what_an_earlier_run_scored_is_tried_only_among_the_best() {
        let folder = tempfile::tempdir().unwrap();
        let weights = [1.0, 2.0, 3.0, 4.0];
        for &weight in &weights {
            let path = score_file(folder.path(), Member::new(small(weight)).uuid());
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "1").unwrap();
        }
        let options = format!(
            r#"{{"populationSize":4,"elitism":1,"mutationRate":1,"experimentStore":{:?}}}"#,
            folder.path()
        );
        let (before, after, _) = unique(&options, &weights);
        assert_eq!(uuids(&after[..2]), uuids(&before[..2]));
        assert_eq!(after.len(), 4);
        for new in &after[2..] {
            assert!(!uuids(&before).contains(&new.uuid()));
        }
    }
}
