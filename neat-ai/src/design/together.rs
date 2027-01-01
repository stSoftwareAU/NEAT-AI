//! Looking for better squashes with many changed creatures in one call of the scorer.
//!
//! Each call reads all the training data, so with a lot of data it pays to ask about
//! many creatures at a time. They differ in one neuron, and the scorer can work out
//! what they have in common only once.

use std::time::{Duration, Instant};

use neat_core::{Creature, SquashTrialError};

use super::scan::remove;
use super::{Design, Failure, Found, Improvement, Scan, check, substitute, tag};
use crate::Error;
use crate::discovery::log::Level;
use crate::discovery::scoring::{Extent, Score, WORST_ERROR};
use crate::evolve::scorer_program::{Batch, Cohort};

/// The part of the time that a call may take which the next one is made to fit in.
const FITS: f64 = 0.5;

/// Says how well many creatures do in one go.
pub trait EvaluateTogether {
    /// The longest that one call may take.
    fn limit(&self) -> Option<Duration>;

    /// The results of `creatures`, each in JSON, in the same order, or `None` once `go_on`
    /// answered `false`.
    ///
    /// # Errors
    /// When none of them can be scored. A creature that cannot is no error.
    fn measure(
        &self,
        creatures: &mut dyn Iterator<Item = String>,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Batch>, Error>;
}

/// One neuron with another squash.
#[derive(Debug, Clone, Copy)]
struct Trial<'a> {
    uuid: &'a str,
    squash: &'a str,
    /// The squash that the neuron was given first, for an alternative to that.
    instead_of: Option<&'a str>,
}

/// Why there is no creature for a trial.
enum NotMade {
    /// The neuron may not have that squash, which is no mistake.
    Refused(SquashTrialError),
    Broken(Error),
}

/// How long the calls take, by the slowest so far.
#[derive(Debug, Default)]
struct Pace {
    call: Duration,
    /// For each creature in a call, in seconds.
    creature: f64,
}

impl Pace {
    fn note(&mut self, took: Duration, creatures: usize) {
        self.call = self.call.max(took);
        self.creature = self.creature.max(took.as_secs_f64() / creatures as f64);
    }

    /// How long a call with so many creatures will take.
    fn of(&self, creatures: usize) -> Duration {
        Duration::try_from_secs_f64(self.creature * creatures as f64).unwrap_or(Duration::MAX)
    }

    /// How many creatures to ask about, `most` of them unless that takes too long.
    fn fit(&self, most: usize, limit: Option<Duration>) -> usize {
        let Some(limit) = limit.map(|limit| limit.as_secs_f64() * FITS) else {
            return most;
        };
        if self.creature * most as f64 <= limit {
            return most;
        }
        ((limit / self.creature) as usize).clamp(1, most)
    }
}

/// A neuron that does better with another squash.
struct Hit<'a> {
    uuid: &'a str,
    improvement: Improvement,
}

/// One scan while it runs.
struct Run<'a> {
    scan: &'a Scan,
    design: &'a Design<'a>,
    scorer: &'a dyn EvaluateTogether,
    size: usize,
    from: Instant,
    pace: Pace,
    /// The score of the creature as it is, by the same measure.
    unchanged: Option<f64>,
    hits: Vec<Hit<'a>>,
    found: Found,
}

impl Scan {
    /// Looks at the neurons in a random order, `size` of them in each call of `scorer`.
    ///
    /// Every neuron gets its turn, and the best [`Scan::most`] improvements stay. The
    /// alternatives are tried on those after that. An improvement is in its file before
    /// the next call, and goes again when others are better. A call is not broken off
    /// when the time runs out, but none starts that would not end in time, by the
    /// slowest so far. [`Scan::threads`] counts for nothing here.
    ///
    /// # Errors
    /// As for [`Scan::run`], and when the scorer fails as a whole. A call that takes
    /// longer than it may is no error: it ends the scan, and what was found stays.
    pub fn run_together(
        &self,
        design: &Design,
        scorer: &dyn EvaluateTogether,
        size: usize,
    ) -> Result<Found, Error> {
        let neurons = self.neurons(design)?;
        let uuids = neurons.iter();
        let uuids = uuids.map(|&place| self.creature.structure().neurons[place].uuid.as_str());
        let mut run = Run {
            scan: self,
            design,
            scorer,
            size: size.max(1),
            from: Instant::now(),
            pace: Pace::default(),
            unchanged: None,
            hits: Vec::new(),
            found: Found::default(),
        };
        run.targets(&uuids.collect::<Vec<_>>())?;
        run.alternatives()?;
        design.control.go_on()?;
        let improvements = run.hits.into_iter().map(|hit| hit.improvement);
        Ok(Found {
            improvements: improvements.collect(),
            ..run.found
        })
    }
}

impl<'a> Run<'a> {
    /// Tries the target on the neurons.
    fn targets(&mut self, uuids: &[&'a str]) -> Result<(), Error> {
        let trials = uuids.iter().map(|&uuid| Trial {
            uuid,
            squash: &self.scan.target,
            instead_of: None,
        });
        let trials: Vec<_> = trials.collect();
        let mut left = &trials[..];
        while let Some(batch) = self.next(&mut left)? {
            let Some(scores) = self.ask(batch)? else {
                break;
            };
            let done = trials.len() - left.len();
            self.design.control.report_progress((done, trials.len()));
            let unchanged = self.unchanged.unwrap_or(f64::NEG_INFINITY);
            let best = self.design.best_score.max(unchanged);
            let better = scores.into_iter();
            let better = better.filter(|(_, score)| self.scan.is_better(score.score, best));
            self.keep_best(better.collect())?;
            if !self.hits.is_empty() && self.scan.is_enough(self.from.elapsed()) {
                self.found.had_enough = !left.is_empty();
                break;
            }
        }
        Ok(())
    }

    /// Tries the alternatives on the neurons that do better with the target.
    fn alternatives(&mut self) -> Result<(), Error> {
        let scan = self.scan;
        let mut trials = Vec::new();
        for hit in &self.hits {
            let neurons = &scan.creature.structure().neurons;
            let neuron = neurons.iter().find(|neuron| neuron.uuid == hit.uuid);
            let had = neuron.and_then(|neuron| neuron.squash.as_ref());
            let others = scan.alternatives.iter();
            let others = others.filter(|squash| **squash != scan.target && Some(*squash) != had);
            trials.extend(others.map(|squash| Trial {
                uuid: hit.uuid,
                squash,
                instead_of: Some(&scan.target),
            }));
        }
        let mut left = &trials[..];
        while let Some(batch) = self.next(&mut left)? {
            let Some(scores) = self.ask(batch)? else {
                break;
            };
            for (trial, score) in scores {
                let at = self.hits.iter().position(|hit| hit.uuid == trial.uuid);
                let at = at.expect("only those neurons are tried");
                if scan.is_better(score.score, self.hits[at].improvement.score) {
                    let better = self.write(trial, score)?;
                    let old = std::mem::replace(&mut self.hits[at].improvement, better);
                    self.drop_file(&old)?;
                }
            }
        }
        Ok(())
    }

    /// Takes the trials for the next call from `left`. There is none when nothing is
    /// left or the call would not end in time.
    fn next<'t>(&mut self, left: &mut &'t [Trial<'a>]) -> Result<Option<&'t [Trial<'a>]>, Error> {
        self.design.control.go_on()?;
        if left.is_empty() {
            return Ok(None);
        }
        let limit = self.scorer.limit();
        let is_slow = limit.is_some_and(|limit| self.pace.call >= limit);
        let size = self.pace.fit(self.size, limit).min(left.len());
        let looked = self.from.elapsed();
        if is_slow || looked.saturating_add(self.pace.of(size)) >= self.scan.time {
            self.found.timed_out = true;
            let text = format!(
                "Intelligent design stopped after {} ms with {} changes left to try",
                looked.as_millis(),
                left.len()
            );
            self.design.control.journal.say(Level::Warn, text);
            return Ok(None);
        }
        let (batch, rest) = left.split_at(size);
        *left = rest;
        Ok(Some(batch))
    }

    /// The scores of those `trials` that have one. There are none at all when the call
    /// took too long.
    fn ask(&mut self, trials: &[Trial<'a>]) -> Result<Option<Vec<(Trial<'a>, Score)>>, Error> {
        let Self {
            scan,
            design,
            found,
            ..
        } = self;
        // The creature as it is comes last, and only when there is something to compare it
        // with.
        let needs_unchanged = self.unchanged.is_none();
        let places = (0..trials.len())
            .map(Some)
            .chain(needs_unchanged.then_some(None));
        let mut asked: Vec<(Option<usize>, Extent)> = Vec::new();
        let mut creatures = places.filter_map(|place| {
            let made = match place {
                Some(place) => make(&scan.creature, trials[place]).map(|(creature, _)| creature),
                None if asked.is_empty() => return None,
                None => Ok(scan.creature.clone()),
            };
            let made = made.and_then(|creature| {
                let text = creature.to_json().map_err(|cause| cause.message);
                let text = text.map_err(|cause| NotMade::Broken(Error::Analysis(cause)))?;
                let extent = Extent::of(&creature).map_err(NotMade::Broken)?;
                Ok((extent, text))
            });
            match (made, place.map(|place| trials[place])) {
                (Ok((extent, text)), _) => {
                    asked.push((place, extent));
                    return Some(text);
                }
                (Err(NotMade::Refused(cause)), Some(trial)) => {
                    design.refused(trial.uuid, trial.squash, &cause);
                }
                (Err(NotMade::Broken(cause)), Some(trial)) => {
                    found.fail(|| trial.failure(cause));
                }
                (Err(_), None) => {}
            }
            None
        });
        let from = Instant::now();
        let batch = self
            .scorer
            .measure(&mut creatures, &|| !design.control.is_stopped())?;
        drop(creatures);
        let Some(batch) = batch else {
            design.control.go_on()?;
            return Ok(None);
        };
        if asked.is_empty() {
            return Ok(Some(Vec::new()));
        }
        let took = from.elapsed();
        self.pace.note(took, asked.len());
        found.calls.made += 1;
        found.calls.time += took;
        let results = match batch {
            Batch::Scored(results, cohort) => {
                found.calls.note(cohort);
                results
            }
            Batch::Late => {
                let lost = asked.iter().filter(|(place, _)| place.is_some()).count();
                found.unscored += lost;
                found.timed_out = true;
                let text = format!(
                    "The scorer took longer than it may, so {lost} changed creatures have no score"
                );
                design.control.journal.say(Level::Warn, text);
                return Ok(None);
            }
        };
        let mut scores = Vec::new();
        for ((place, extent), result) in asked.into_iter().zip(results) {
            let cannot = |why| Error::Analysis(format!("a creature cannot be scored: {why}"));
            let score = result.map_err(cannot).and_then(|measured| {
                let error = measured.error;
                let error = if error.is_finite() {
                    error
                } else {
                    WORST_ERROR
                };
                let score = extent.score(error, design.cost_of_growth)?;
                Ok(Score { error, score })
            });
            match (place.map(|place| trials[place]), score) {
                (Some(trial), Ok(score)) => {
                    found.tested += 1;
                    scores.push((trial, score));
                }
                (Some(trial), Err(cause)) => found.fail(|| trial.failure(cause)),
                // Without a score of its own, the caller's is the one to beat.
                (None, score) => {
                    let score = score.map_or(f64::NEG_INFINITY, |score| score.score);
                    self.unchanged = Some(score);
                }
            }
        }
        Ok(Some(scores))
    }

    /// Adds `better` to the improvements and keeps the best of them all.
    fn keep_best(&mut self, better: Vec<(Trial<'a>, Score)>) -> Result<(), Error> {
        enum Place<'a> {
            Old(Hit<'a>),
            New(Trial<'a>, Score),
        }
        let score = |place: &Place| match place {
            Place::Old(hit) => hit.improvement.score,
            Place::New(_, score) => score.score,
        };
        let old = std::mem::take(&mut self.hits).into_iter().map(Place::Old);
        let new = better.into_iter();
        let new = new.map(|(trial, score)| Place::New(trial, score));
        let mut all: Vec<_> = old.chain(new).collect();
        // Of equals, the first stays.
        all.sort_by(|a, b| score(b).total_cmp(&score(a)));
        let beaten = all.split_off(self.scan.most.min(all.len()));
        for place in all {
            let hit = match place {
                Place::Old(hit) => hit,
                Place::New(trial, score) => Hit {
                    uuid: trial.uuid,
                    improvement: self.write(trial, score)?,
                },
            };
            self.hits.push(hit);
        }
        for place in beaten {
            if let Place::Old(hit) = place {
                self.drop_file(&hit.improvement)?;
            }
        }
        Ok(())
    }

    /// Writes the creature of `trial` to its file.
    fn write(&self, trial: Trial, score: Score) -> Result<Improvement, Error> {
        let (mut creature, previous) = match make(&self.scan.creature, trial) {
            Ok(made) => made,
            Err(NotMade::Broken(cause)) => return Err(cause),
            Err(NotMade::Refused(cause)) => return Err(Error::invalid(cause.to_string())),
        };
        tag(&mut creature, score);
        let Trial { uuid, squash, .. } = trial;
        let folder = &self.scan.folder;
        (self.design).keep(folder, &creature, uuid, &previous, squash, score.score)
    }

    /// Removes the file of an improvement that was beaten, unless it has another
    /// improvement by now.
    fn drop_file(&self, old: &Improvement) -> Result<(), Error> {
        let mut kept = self.hits.iter().map(|hit| &hit.improvement.path);
        if kept.any(|path| *path == old.path) {
            return Ok(());
        }
        remove(&old.path)
    }
}

impl Trial<'_> {
    fn failure(&self, cause: Error) -> Failure {
        Failure {
            uuid: self.uuid.to_string(),
            squash: self.squash.to_string(),
            is_alternative: self.instead_of.is_some(),
            cause,
        }
    }
}

/// The creature for `trial`, and the squash that the neuron had before.
fn make(creature: &Creature, trial: Trial) -> Result<(Creature, String), NotMade> {
    let mut creature = creature.clone();
    if let Some(squash) = trial.instead_of {
        substitute(&mut creature, trial.uuid, squash).map_err(NotMade::Refused)?;
    }
    let previous = substitute(&mut creature, trial.uuid, trial.squash);
    let previous = previous.map_err(NotMade::Refused)?;
    check(&creature).map_err(NotMade::Broken)?;
    Ok((creature, previous))
}

impl super::Calls {
    fn note(&mut self, cohort: Cohort) {
        match cohort {
            Cohort::Hosted => self.hosted += 1,
            Cohort::FellBack(why) => {
                let known = self.fell_back.iter_mut().find(|(known, _)| *known == why);
                match known {
                    Some((_, times)) => *times += 1,
                    None => self.fell_back.push((why, 1)),
                }
            }
            Cohort::Unreported => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_fits_in_the_time_it_may_take() {
        let second = Duration::from_secs(1);
        let mut pace = Pace::default();
        assert_eq!(pace.fit(100, Some(second)), 100, "nothing is known yet");
        pace.note(second, 100);
        assert_eq!(pace.of(50), second / 2);
        assert_eq!(pace.fit(100, None), 100);
        assert_eq!(pace.fit(100, Some(second * 2)), 100);
        assert_eq!(pace.fit(100, Some(second)), 50);
        assert_eq!(pace.fit(100, Some(second / 1000)), 1);
        // A faster call changes nothing, and a slower one does.
        pace.note(second / 10, 100);
        assert_eq!(pace.fit(100, Some(second)), 50);
        pace.note(second, 10);
        assert_eq!(pace.fit(100, Some(second)), 5);
    }
}
