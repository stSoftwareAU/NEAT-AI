//! The candidates of a whole generation.

use std::collections::HashSet;

use neat_core::{Creature, JsonValue, RestoreError};

use super::retry::{Past, choose, front};
use super::step::StepSize;
use super::tuner::{Scored, Tuner};
use crate::Error;
use crate::discovery::log::Log;
use crate::identity::identity;

/// How often to choose another two creatures while there are too few candidates.
const ROUNDS: usize = 12;

/// How many candidates to make beside a creature that was put back.
const BESIDE_RESTORED: usize = 2;

/// A creature of the population, by its identity.
#[derive(Debug, Clone, PartialEq)]
pub struct Member {
    /// Its identity.
    pub uuid: String,
    /// Its score.
    pub score: f64,
}

/// A creature that remembers what it was made from.
#[derive(Debug, Clone, PartialEq)]
pub struct Remembering {
    /// Its identity.
    pub uuid: String,
    /// Its score.
    pub score: f64,
    /// The score it had before the changes it remembers.
    pub score_before: f64,
}

/// Those that the fittest creature may be tuned beside.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Peers {
    /// The fittest creature of the generation before, if there was one.
    pub previous: Option<Member>,
    /// The whole population, fittest first.
    pub population: Vec<Member>,
    /// The identities of the fittest creature's species. `None` when it is of none.
    pub species: Option<Vec<String>>,
    /// The identities of the species most like it.
    pub closest_species: Vec<String>,
    /// The creatures of the genus that remember what they were made from.
    pub remembering: Vec<Remembering>,
}

/// Which creature [`Generation::tune`] is to work with next.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Partner {
    /// The one with this identity, beside the fittest creature.
    Member(String),
    /// The fittest creature as it was before the changes it remembers. The
    /// generation has it.
    Restored,
    /// The one with this identity, beside itself as it was before.
    Retry(String),
}

/// Chooses creatures to tune the fittest one beside, and makes the candidates.
///
/// The creatures themselves can be too large to have all at hand. So this asks for
/// one at a time: [`Self::partner`] says which, and [`Self::tune`] takes it.
#[derive(Debug)]
pub struct Generation {
    tuner: Tuner,
    /// With its identity.
    restored: Option<(String, Scored)>,
    peers: Peers,
    /// The members of the population that are less fit, in the order to choose from.
    less_fit: Vec<Member>,
    /// The ones that the fittest creature was tuned beside already.
    tuned: HashSet<String>,
    size: usize,
    found: usize,
    source: Option<Partner>,
    step: Step,
    wanted: Option<Wanted>,
}

/// Where a generation is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    /// The one that the fittest creature most likely came from.
    Source,
    /// The fittest one as it was, or another one as that was.
    Before,
    /// One of the same species, in this round.
    Species(usize),
    /// One of the whole population, in this round.
    Population(usize),
    Done,
}

#[derive(Debug)]
struct Wanted {
    partner: Partner,
    count: usize,
}

impl Generation {
    /// A generation that is to have `size` candidates from what `fittest` makes with
    /// `peers`. `None` when all of them are as fit as it is and it remembers nothing.
    ///
    /// # Errors
    /// One of the peers has no score, or a higher one than the fittest creature.
    pub fn new(
        fittest: Scored,
        peers: Peers,
        size: usize,
        feedback_loop: bool,
        step: StepSize,
    ) -> Result<Option<Self>, Error> {
        let score = fittest.score;
        let restored = restored(&fittest)?;
        let tuner = Tuner::new(fittest, feedback_loop, step);
        let mut known = HashSet::from([tuner.identity().to_string()]);
        let mut less_fit = Vec::new();
        let previous = peers.previous.iter().map(|member| (member, true));
        let population = peers.population.iter().map(|member| (member, false));
        for (member, is_previous) in previous.chain(population) {
            if !known.insert(member.uuid.clone()) {
                continue;
            }
            if member.score.is_nan() || score.is_nan() {
                return Err(Error::invalid(if is_previous {
                    "Previous fittest has no score, excluded from fine tune population".to_string()
                } else {
                    format!("Creature {} has invalid score", member.uuid)
                }));
            }
            if member.score > score {
                return Err(Error::invalid(
                    "Previous fittest has a higher score than fittest, this should not happen",
                ));
            }
            if member.score < score {
                less_fit.push(member.clone());
            }
        }
        if restored.is_none() && less_fit.is_empty() {
            return Ok(None);
        }
        let is_previous = |member: &&Member| {
            let previous = peers.previous.as_ref();
            previous.is_some_and(|previous| previous.uuid == member.uuid)
        };
        let source = match (less_fit.first(), &restored) {
            (first, Some((uuid, _))) if first.filter(is_previous).is_none() => {
                (uuid != tuner.identity()).then_some(Partner::Restored)
            }
            (first, _) => first.map(|first| Partner::Member(first.uuid.clone())),
        };
        Ok(Some(Self {
            source,
            tuned: HashSet::from([tuner.identity().to_string()]),
            tuner,
            restored,
            peers,
            less_fit,
            size,
            found: 0,
            step: Step::Source,
            wanted: None,
        }))
    }
    /// How many candidates this is to have.
    pub fn size(&self) -> usize {
        self.size
    }

    /// The fittest creature as it was before the changes it remembers.
    pub fn restored(&self) -> Option<&Scored> {
        self.restored.as_ref().map(|(_, restored)| restored)
    }

    /// The one that the fittest creature most likely came from: the fittest of the
    /// generation before, or else the restored one, or else the fittest of the
    /// others.
    pub fn source(&self) -> Option<&Partner> {
        self.source.as_ref()
    }

    /// The creature to give [`Self::tune`] next. `None` once there are enough
    /// candidates, or no creatures left to make them with.
    ///
    /// # Errors
    /// The fittest creature is of no species, and one was to be chosen from it.
    pub fn partner(&mut self, random: &mut dyn FnMut() -> f64) -> Result<Option<&Partner>, Error> {
        while self.wanted.is_none() && self.step != Step::Done {
            let left = self.size.saturating_sub(self.found);
            (self.wanted, self.step) = match self.step {
                Step::Source => (self.beside_source(), Step::Before),
                Step::Before => (self.before(random), Step::Species(1)),
                Step::Species(round) if left > 0 && round <= ROUNDS => {
                    (self.of_species(left, random)?, Step::Population(round))
                }
                Step::Population(round) if left > 0 && !self.less_fit.is_empty() => {
                    (self.less_fit(left, random), Step::Species(round + 1))
                }
                _ => (None, Step::Done),
            };
        }
        Ok(self.wanted.as_ref().map(|wanted| &wanted.partner))
    }

    /// The candidates made with the creature that [`Self::partner`] named last.
    /// `creature` is that one, and is not looked at for [`Partner::Restored`].
    /// `log` gets what [`Tuner::improve`] says of those that it drops.
    ///
    /// # Errors
    /// No creature was asked for, it was not given, or [`Tuner::improve`] failed.
    pub fn tune(
        &mut self,
        creature: Option<Scored>,
        random: &mut dyn FnMut() -> f64,
        stop: &dyn Fn() -> bool,
        log: &mut Log,
    ) -> Result<Vec<Creature>, Error> {
        let wanted = self.wanted.take();
        let wanted = wanted.ok_or_else(|| Error::invalid("No creature is wanted for tuning"))?;
        let given = || creature.ok_or_else(|| Error::invalid("The creature to tune is missing"));
        let tuner = &mut self.tuner;
        let found = match (&wanted.partner, &self.restored) {
            (Partner::Restored, Some((_, restored))) => {
                tuner.improve(restored, wanted.count, false, random, stop, log)?
            }
            (Partner::Retry(_), _) => {
                retry(
                given()?,
                tuner.for_another(),
                wanted.count,
                random,
                stop,
                log,
            )?
            }
            _ => tuner.improve(&given()?, wanted.count, false, random, stop, log)?,
        };
        self.found += found.len();
        Ok(found)
    }

    fn beside_source(&mut self) -> Option<Wanted> {
        let partner = self.source.clone()?;
        self.tuned.extend(match &partner {
            Partner::Restored => self.restored.as_ref().map(|(uuid, _)| uuid.clone()),
            Partner::Member(uuid) | Partner::Retry(uuid) => Some(uuid.clone()),
        });
        Some(Wanted {
            partner,
            count: self.size.saturating_sub(1),
        })
    }

    fn before(&mut self, random: &mut dyn FnMut() -> f64) -> Option<Wanted> {
        let partner = match &self.restored {
            Some((uuid, _)) => self.tuned.insert(uuid.clone()).then_some(Partner::Restored),
            None => {
                let remembering = &self.peers.remembering;
                let pasts: Vec<_> = remembering
                    .iter()
                    .map(|creature| Past {
                        score: creature.score,
                        before: creature.score_before,
                    })
                    .collect();
                choose(&pasts, random).map(|at| Partner::Retry(remembering[at].uuid.clone()))
            }
        };
        partner.map(|partner| Wanted {
            partner,
            count: BESIDE_RESTORED,
        })
    }

    /// One of the fittest creature's species, or of the one most like it when it was
    /// tuned beside all of its own. The first of them are the likeliest.
    fn of_species(
        &mut self,
        count: usize,
        random: &mut dyn FnMut() -> f64,
    ) -> Result<Option<Wanted>, Error> {
        let Some(species) = &self.peers.species else {
            return Err(Error::invalid(format!(
                "No species found for creature {}",
                self.tuner.identity()
            )));
        };
        let new = |species: &[String]| -> Vec<String> {
            let new = species.iter().filter(|uuid| !self.tuned.contains(*uuid));
            new.cloned().collect()
        };
        let mut eligible = new(species);
        if eligible.is_empty() && !species.is_empty() {
            eligible = new(&self.peers.closest_species);
        }
        if eligible.is_empty() {
            return Ok(None);
        }
        let uuid = eligible.swap_remove(likely_first(eligible.len(), random));
        self.tuned.insert(uuid.clone());
        Ok(Some(Wanted {
            partner: Partner::Member(uuid),
            count,
        }))
    }

    /// One of the less fit creatures, most often one near the front. Each has one
    /// turn, whether or not it had one for another reason.
    fn less_fit(&mut self, count: usize, random: &mut dyn FnMut() -> f64) -> Option<Wanted> {
        let member = self.less_fit.remove(front(self.less_fit.len(), random)?);
        self.tuned.insert(member.uuid.clone());
        Some(Wanted {
            partner: Partner::Member(member.uuid),
            count,
        })
    }
}

/// `creature` as it was before the changes it remembers, with the identity it has
/// then. `None` when it remembers none, or can't be put back, or has no score for
/// then: nothing is tuned beside a creature without one.
fn restored(creature: &Scored) -> Result<Option<(String, Scored)>, Error> {
    let Some(record) = creature.creature.memetic() else {
        return Ok(None);
    };
    let score = record.get("score").and_then(JsonValue::as_number);
    let Some(score) = score.filter(|score| score.is_finite()) else {
        return Ok(None);
    };
    let whole = creature.creature.restored(record, Some(creature.score));
    let whole = whole.map_err(|cause: RestoreError| Error::invalid(cause.to_string()))?;
    Ok(whole.map(|creature| {
        let uuid = identity(&creature);
        (uuid, Scored { creature, score })
    }))
}

/// Tune `creature` beside itself as it was before the changes it remembers. When
/// those made it worse, tune the one it was, with this one beside it.
fn retry(
    creature: Scored,
    tuner: impl FnOnce(Scored) -> Tuner,
    count: usize,
    random: &mut dyn FnMut() -> f64,
    stop: &dyn Fn() -> bool,
    log: &mut Log,
) -> Result<Vec<Creature>, Error> {
    let Some((_, before)) = restored(&creature)? else {
        return Ok(vec![]);
    };
    let better = creature.score > before.score;
    let (approach, fittest, other) = if better {
        ("retry", creature, before)
    } else {
        ("backtrack", before, creature)
    };
    let mut found = tuner(fittest).improve(&other, count, !better, random, stop, log)?;
    for candidate in &mut found {
        candidate.tags_mut().set("approach", approach);
    }
    Ok(found)
}

/// Choose one of `count` places, the first with twice the chance of the second and
/// three times that of the third.
fn likely_first(count: usize, random: &mut dyn FnMut() -> f64) -> usize {
    let chance = |place: usize| 1.0 / (place + 1) as f64;
    let mut left = random() * (0..count).map(chance).sum::<f64>();
    let chosen = (0..count).find(|&place| {
        left -= chance(place);
        left <= 0.0
    });
    chosen.unwrap_or_default()
}
