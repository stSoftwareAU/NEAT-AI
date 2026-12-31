//! Candidates from the fittest creature and one other.

use std::collections::HashSet;

use neat_core::{Creature, SynapseKey};

use super::pairing::Pairing;
use super::step::{StepSize, Way};
use crate::Error;
use crate::discovery::log::Log;
use crate::identity::identity;

/// A creature and how fit it is.
#[derive(Debug, Clone)]
pub struct Scored {
    /// The creature.
    pub creature: Creature,
    /// Its score. The higher one is the fitter.
    pub score: f64,
}

/// Makes candidates from one creature, beside others that are less fit.
#[derive(Debug)]
pub struct Tuner {
    fittest: Scored,
    identity: String,
    feedback_loop: bool,
    step: StepSize,
    /// The creature made smaller, once that has been tried. It takes much longer
    /// than tuning does, and comes out the same for every other creature.
    smaller: Option<Vec<Candidate>>,
}

/// Why each dropped candidate could not be made whole.
type Refused = Vec<String>;

#[derive(Debug, Clone)]
struct Candidate {
    identity: String,
    creature: Creature,
}

impl Tuner {
    /// Will make candidates from `fittest`. Without a `feedback_loop` they are all
    /// forward-only.
    pub fn new(fittest: Scored, feedback_loop: bool, step: StepSize) -> Self {
        Self {
            identity: identity(&fittest.creature),
            fittest,
            feedback_loop,
            step,
            smaller: None,
        }
    }

    /// The identity of the creature that this makes candidates from.
    pub fn identity(&self) -> &str {
        &self.identity
    }

    /// Makes a tuner for another creature that works as this one does.
    pub(super) fn for_another(&self) -> impl FnOnce(Scored) -> Self + use<> {
        let (feedback_loop, step) = (self.feedback_loop, self.step);
        move |fittest| Self::new(fittest, feedback_loop, step)
    }

    /// Candidates from the changes between `previous` and the fittest creature,
    /// each different from the others and from the fittest.
    ///
    /// First come the smaller creatures that compute the same, at most two. Then it
    /// moves biases and weights at random: once, and after that until there are
    /// `count` candidates or it has tried twice as often. With `backtrack` the
    /// values go less far beyond those of the fittest.
    ///
    /// There are none when the scores are the same, or either is not finite. Once
    /// `stop` says yes, this ends with the candidates it has.
    ///
    /// A candidate that can't be made whole is dropped, and the next one is made.
    /// `log` gets one warning per dropped candidate and a summary of the count.
    ///
    /// # Errors
    /// The memetic record of the fittest creature can't be taken over.
    pub fn improve(
        &mut self,
        previous: &Scored,
        count: usize,
        backtrack: bool,
        random: &mut dyn FnMut() -> f64,
        stop: &dyn Fn() -> bool,
        log: &mut Log,
    ) -> Result<Vec<Creature>, Error> {
        let mut refused = Refused::new();
        let found = self.candidates(previous, count, backtrack, random, stop, &mut refused);
        let dropped = refused.len();
        for cause in refused {
            log.warn(format!(
                "Fine tuning dropped a candidate from creature {} that can't be made whole: {cause}",
                self.identity
            ));
        }
        if dropped > 0 {
            log.info(format!(
                "Fine tuning from creature {}: unrepairableDropped={dropped}",
                self.identity
            ));
        }
        found
    }

    /// What [`Self::improve`] makes, with those that it drops counted in `refused`.
    fn candidates(
        &mut self,
        previous: &Scored,
        count: usize,
        backtrack: bool,
        random: &mut dyn FnMut() -> f64,
        stop: &dyn Fn() -> bool,
        refused: &mut Refused,
    ) -> Result<Vec<Creature>, Error> {
        let (score, before) = (self.fittest.score, previous.score);
        if !score.is_finite() || !before.is_finite() || score == before || stop() {
            return Ok(vec![]);
        }
        if self.smaller.is_none() {
            self.smaller = self.make_smaller(random, stop, refused);
        }
        let smaller = self.smaller.iter().flatten().cloned();
        let mut found: Vec<Creature> = Vec::new();
        let mut seen = HashSet::from([self.identity.clone()]);
        for candidate in smaller {
            if seen.insert(candidate.identity) {
                found.push(candidate.creature);
            }
        }

        let way = Way {
            forward_only: !self.feedback_loop,
            backtrack,
            step: self.step.at(score - before),
        };
        let pairing = Pairing::new(&self.fittest.creature, previous, way);
        for attempt in 0..=count.saturating_mul(2) {
            if stop() || (attempt > 0 && found.len() >= count) {
                break;
            }
            let Some(candidate) = pairing.candidate(random)? else {
                continue;
            };
            match self.finish(candidate, &pairing.probes, random) {
                Ok(candidate) => {
                    if seen.insert(candidate.identity) {
                        found.push(candidate.creature);
                    }
                }
                Err(cause) => refused.push(cause),
            }
        }
        Ok(found)
    }

    /// The creature without what does nothing, and also without its weakest
    /// connections. `None` when `stop` came first. One that can't be made smaller
    /// gives an empty list, and one that can't be made whole is counted in
    /// `refused` and left out.
    fn make_smaller(
        &self,
        random: &mut dyn FnMut() -> f64,
        stop: &dyn Fn() -> bool,
        refused: &mut Refused,
    ) -> Option<Vec<Candidate>> {
        let creature = &self.fittest.creature;
        let smaller = creature.compact_variants(self.feedback_loop, stop);
        if stop()
            && smaller
                .as_ref()
                .map_or(true, |found| found.aggressive.is_err())
        {
            return None;
        }
        let Ok(Some((safe, aggressive))) =
            smaller.map(|found| Some((found.safe?, found.aggressive.ok().flatten())))
        else {
            return Some(vec![]);
        };
        let structure = creature.structure();
        let neurons = structure.neurons.len() - structure.output;
        let smaller = [Some(safe), aggressive].into_iter().flatten();
        let smaller = smaller.filter_map(|mut creature| {
            let tags = creature.tags_mut();
            tags.set("approach", "compact");
            tags.remove("approach-logged");
            tags.set("old-neurons", &neurons.to_string());
            self.finish(creature, &[], random)
                .map_err(|cause| refused.push(cause))
                .ok()
        });
        Some(smaller.collect())
    }

    /// Make a candidate whole, and take out those of the `probes` that still do
    /// nothing. It keeps what it remembers, less what that says of parts it lost.
    /// The error is why it can't be made whole.
    fn finish(
        &self,
        mut creature: Creature,
        probes: &[SynapseKey],
        random: &mut dyn FnMut() -> f64,
    ) -> Result<Candidate, String> {
        let record = creature.memetic().cloned();
        creature
            .repair(!self.feedback_loop, random)
            .map_err(|cause| cause.to_string())?;
        if let Some(record) = record {
            creature
                .set_memetic(record)
                .map_err(|failure| failure.message)?;
        }
        if !probes.is_empty() {
            creature
                .drop_zero_weights(probes)
                .map_err(|cause| cause.to_string())?;
        }
        Ok(Candidate {
            identity: identity(&creature),
            creature,
        })
    }
}

#[cfg(test)]
mod tests;
