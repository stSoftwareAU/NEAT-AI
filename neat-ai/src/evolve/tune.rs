//! The variants of the fittest creature that join the next generation.

use std::collections::HashMap;

use super::approach;
use super::member::Member;
use super::state::State;
use super::stock::Stock;
use crate::discovery::log::Log;
use crate::discovery::search::now;
use crate::error::Error;
use crate::random::Numbers;
use crate::tuning::{self, Generation, Partner, Peers, Remembering, Scored, Share, StepSize};

const NO_PREVIOUS: &str = "Failed to find previous fittest creature, all the same score as \
     fittest. Skipping fine tuning.";

impl State {
    /// Whether the time of the run is up.
    pub(super) fn is_past_end(&self) -> bool {
        self.ends.end.is_some_and(|end| now() >= end)
    }

    /// Variants of the `fittest`, by what made it better than others. They join the
    /// `stock` too. Once `go_on` answers `false`, or the time of the run is up, it makes
    /// no more.
    pub(super) fn tune(
        &self,
        fittest: &mut Member,
        stock: &mut Stock,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Vec<Member>, Error> {
        let is_over = || !go_on() || self.is_past_end();
        if is_over() {
            return Ok(Vec::new());
        }
        let config = &*self.means.config;
        let previous = self.fittest.as_ref();
        let species = stock.species_like(fittest.creature());
        let shape = fittest.creature().structure();
        let neurons = shape.input + shape.neurons.len();
        let closest = stock.genus.closest(fittest.uuid(), neurons);
        let closest = closest.map_or_else(Vec::new, |species| stock.uuids_of(species));

        let mut members: HashMap<&str, &Member> = HashMap::new();
        let all = previous.into_iter().chain(&self.members);
        for member in all.chain(stock.members()) {
            members.entry(member.uuid()).or_insert(member);
        }
        let remembering = stock.members().iter().filter_map(|member| {
            let memetic = member.creature().memetic()?;
            Some(Remembering {
                uuid: member.uuid().to_owned(),
                score: score_of(member),
                score_before: memetic.get("score")?.as_number().unwrap_or(f64::NAN),
            })
        });
        let peers = Peers {
            previous: previous.map(peer),
            population: self.members.iter().map(peer).collect(),
            species: species.map(|species| stock.uuids_of(species)),
            closest_species: closest,
            remembering: remembering.collect(),
        };
        let share = &config.fine_tune_population;
        let share = Share {
            min: share.min_population_fraction,
            max: share.max_population_fraction,
            base: share.base_population_fraction,
        };
        let filled =
            self.members.len() + config.elitism as usize + self.heavy.settled().trained.len();
        let size = self
            .tuned
            .size(&share, config.population_size as usize, filled);
        let step = &config.quantum_step;
        let step = StepSize {
            min: step.min_step,
            max: step.max_step,
            error_scale: step.error_scale,
        };
        let random = Numbers::new(self.numbers.step_seed());
        let random = &mut || random.next();
        let source = with_score(fittest);
        let tuning = Generation::new(source, peers, size, config.feedback_loop, step)?;
        let Some(mut tuning) = tuning else {
            self.notes.warn(NO_PREVIOUS);
            return Ok(Vec::new());
        };

        let restored = |tag: &str| {
            let tags = tuning.restored()?.creature.tags();
            tags.get(tag).map(str::to_owned)
        };
        match tuning.source() {
            Some(Partner::Member(uuid) | Partner::Retry(uuid)) => {
                let source = found(&members, uuid)?;
                let tag = |tag: &str| source.tag(tag).map(str::to_owned);
                approach::say(fittest, &tag, &self.notes)?;
            }
            Some(Partner::Restored) => approach::say(fittest, &restored, &self.notes)?,
            None => {}
        }

        let mut tuned = Vec::new();
        while !is_over() {
            let beside = match tuning.partner(random)? {
                None => break,
                Some(Partner::Restored) => None,
                Some(Partner::Member(uuid) | Partner::Retry(uuid)) => {
                    Some(with_score(found(&members, uuid)?))
                }
            };
            let mut log = Log::default();
            let creatures = tuning.tune(beside, random, &is_over, &mut log);
            self.notes.add(log);
            tuned.extend(creatures?.into_iter().map(Member::new));
        }
        for member in &tuned {
            stock.add(member);
        }
        Ok(tuned)
    }
}

fn score_of(member: &Member) -> f64 {
    member.score().unwrap_or(f64::NAN)
}

fn peer(member: &Member) -> tuning::Member {
    tuning::Member {
        uuid: member.uuid().to_owned(),
        score: score_of(member),
    }
}

fn with_score(member: &Member) -> Scored {
    Scored {
        creature: member.creature().clone(),
        score: score_of(member),
    }
}

fn found<'a>(members: &HashMap<&str, &'a Member>, uuid: &str) -> Result<&'a Member, Error> {
    let member = members.get(uuid).copied();
    member.ok_or_else(|| Error::invalid(format!("there is no creature {uuid} to tune beside")))
}
