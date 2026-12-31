//! Scores the creatures of a generation.
//!
//! The scorer that is a program of its own takes the creatures it can, all in one
//! call, when the options ask for it. Threads score the others with the same code,
//! which is a part of this library.

use std::cmp::Reverse;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use neat_core::Creature;
use rust_scorer::cost::CostKind;

use super::corpus::Corpus;
use super::racing::{Race, Summary, below_the_scored};
use super::scorer_program::{Program, Task};
use crate::Error;
use crate::discovery::log::Log;
use crate::discovery::scoring::{Evaluate, Scorer, score_of};
use crate::js_text::{number, to_fixed};
use crate::options::{Racing, RustScorer};

/// How long to wait for a score before asking whether to go on.
const PATIENCE: Duration = Duration::from_millis(20);

/// How to score creatures.
#[derive(Debug, Clone, Copy)]
pub struct Fitness<'a> {
    /// The folder with the training data.
    pub data: &'a Path,
    /// The cost function.
    pub cost: CostKind,
    /// How much each output counts, when they differ.
    pub output_weights: Option<&'a [f32]>,
    /// Whether a creature with loops remembers one record for the next.
    pub feedback_loop: bool,
    /// What a neuron or synapse takes off the score.
    pub cost_of_growth: f64,
    /// The scorer that is a program of its own.
    pub program: &'a RustScorer,
    /// Where the program finds its creatures.
    pub temporary: &'a Path,
    /// When to give up a creature that cannot win.
    pub racing: &'a Racing,
    /// How many creatures to score on every record, however bad they are.
    pub fewest: usize,
    /// How many creatures the library scores at a time.
    pub threads: usize,
}

/// A creature to score.
#[derive(Debug, Clone, Copy)]
pub struct Entrant<'a> {
    /// The UUID of its content.
    pub name: &'a str,
    /// The creature.
    pub creature: &'a Creature,
}

/// How well a creature does.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scored {
    /// Its mean error, which is infinite when it cannot be used.
    pub error: f64,
    /// Its score.
    pub score: f64,
    /// How long that took, in milliseconds.
    pub ms: f64,
    /// The records that it had seen when it was given up, if it was.
    pub given_up_after: Option<u64>,
}

/// The scores of a generation.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Scores {
    /// How well each creature does, in the order they were given.
    pub creatures: Vec<Scored>,
    /// The records in the training data.
    pub records: u64,
    /// What became of the race, if there was one.
    pub race: Option<Summary>,
    /// How many times the program was called.
    pub calls: usize,
    /// How many creatures got their score from the program.
    pub by_program: usize,
    /// How many got it from the library.
    pub by_library: usize,
    /// How long the threads of the library worked on that together, in
    /// milliseconds.
    pub library_ms: f64,
    /// The time that turning errors into scores took, in milliseconds.
    pub scoring_ms: f64,
}

/// The mean error of a creature, or why it has none.
struct Measured {
    error: Result<f64, String>,
    ms: f64,
    given_up_after: Option<u64>,
    by_program: bool,
}

impl Fitness<'_> {
    /// Scores `entrants`. `scored` holds the names and scores of the others in the
    /// population, which have one already. This answers `None` once `go_on`
    /// answered `false`.
    ///
    /// # Errors
    /// [`Error::Data`] when the training data cannot be used, and
    /// [`Error::Scorer`] when the program fails. A creature that cannot be scored
    /// is no error: it gets the worst score there is, and `log` says why.
    pub fn score(
        &self,
        entrants: &[Entrant],
        scored: &[(&str, f64)],
        log: &mut Log,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Scores>, Error> {
        let Some(first) = entrants.first() else {
            return Ok(Some(Scores::default()));
        };
        let shape = first.creature.structure();
        let corpus = Corpus::open(self.data, shape.input, shape.output)?;
        let mut scores = Scores {
            records: corpus.records,
            ..Scores::default()
        };
        let mut measured: Vec<Option<Measured>> = entrants.iter().map(|_| None).collect();

        let program = (self.program.enabled && self.program.batch)
            .then(|| self.usable_program(log))
            .flatten();
        let (batch, rest) = self.divide(entrants, program.as_ref(), log);
        if let (Some(program), false) = (&program, batch.is_empty()) {
            let mut race = self.race(program, corpus.records, scored, log);
            let from = Instant::now();
            let creatures: Result<Vec<_>, Error> = batch
                .iter()
                .map(|&at| Ok((entrants[at].name, json(entrants[at].creature)?)))
                .collect();
            let creatures = creatures?;
            scores.calls = 1;
            let results = program.score(
                &creatures,
                self.task(),
                race.as_mut(),
                self.temporary,
                go_on,
            )?;
            let Some(results) = results else {
                return Ok(None);
            };
            let ms = milliseconds(from) / batch.len() as f64;
            for (&at, result) in batch.iter().zip(results) {
                let name = entrants[at].name;
                let given_up = race.as_ref().is_some_and(|race| race.has_abandoned(name));
                measured[at] = Some(Measured {
                    error: Ok(result.error),
                    ms,
                    given_up_after: given_up.then_some(result.records),
                    by_program: true,
                });
            }
            scores.race = race.map(|race| race.summary(batch.len()));
        }
        let library = self.in_library(entrants, rest, corpus.files, go_on);
        let Some(library) = library else {
            return Ok(None);
        };
        for (at, result) in library {
            scores.library_ms += result.ms;
            measured[at] = Some(result);
        }

        let measured = measured
            .into_iter()
            .map(|measured| measured.expect("one each"));
        let measured: Vec<_> = measured.collect();
        self.rank(entrants, scored, measured, &mut scores, log);
        Ok(Some(scores))
    }

    /// The mean error of one creature, or `None` once `go_on` answered `false`.
    ///
    /// # Errors
    /// Those of [`score`](Self::score), and one when the creature cannot be scored.
    pub fn error(
        &self,
        creature: &Creature,
        log: &mut Log,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<f64>, Error> {
        let shape = creature.structure();
        let corpus = Corpus::open(self.data, shape.input, shape.output)?;
        let forgets = shape.forward_only || !self.feedback_loop;
        if self.program.enabled
            && forgets
            && let Some(program) = self.usable_program(log)
            && (shape.forward_only || program.takes_loops())
        {
            let creatures = [("creature", json(creature)?)];
            let results = program.score(&creatures, self.task(), None, self.temporary, go_on)?;
            return Ok(results.map(|results| results[0].error));
        }
        self.scorer(corpus.files).error(creature, &mut || go_on())
    }

    /// The code in this library that scores one creature.
    fn scorer(&self, files: Vec<PathBuf>) -> Scorer {
        Scorer {
            files,
            cost: self.cost,
            output_weights: self.output_weights.map(<[f32]>::to_vec),
            feedback_loop: self.feedback_loop,
        }
    }

    fn task(&self) -> Task<'_> {
        Task {
            data: self.data,
            cost: self.cost,
            output_weights: self.output_weights,
        }
    }

    /// The program, if it knows how to do this.
    fn usable_program(&self, log: &mut Log) -> Option<Program> {
        let program = Program::find(self.program, self.task());
        program
            .map_err(|why| warn_once(log, format!("[NEAT-AI] The library scores instead: {why}")))
            .ok()
    }

    /// The places of the creatures for the program, and of those for the library.
    fn divide(
        &self,
        entrants: &[Entrant],
        program: Option<&Program>,
        log: &mut Log,
    ) -> (Vec<usize>, Vec<usize>) {
        let everyone = 0..entrants.len();
        let Some(program) = program else {
            return (Vec::new(), everyone.collect());
        };
        let forward_only = |&at: &usize| entrants[at].creature.structure().forward_only;
        // The program forgets each record before the next.
        let takes_loops = program.takes_loops() && !self.feedback_loop;
        let (batch, rest): (Vec<_>, Vec<_>) =
            everyone.partition(|at| takes_loops || forward_only(at));
        let straight = batch.iter().filter(|at| forward_only(at)).count();
        log.info(format!(
            "[NEAT-AI] Batch scorer partition: {straight} forwardOnly batched, {} recurrent \
             batched, {} per-creature",
            batch.len() - straight,
            rest.len()
        ));
        (batch, rest)
    }

    /// The race that `program` is to hold, if there is one.
    fn race<'a>(
        &'a self,
        program: &Program,
        records: u64,
        scored: &[(&'a str, f64)],
        log: &mut Log,
    ) -> Option<Race<'a>> {
        if !self.racing.enabled {
            return None;
        }
        if let Some(why) = program.cannot_race() {
            warn_once(
                log,
                format!("[NEAT-AI] Every creature is scored on all records: {why}"),
            );
            return None;
        }
        let exempt = scored.iter().map(|&(name, _)| name);
        Some(Race::new(self.racing, exempt, records, self.fewest))
    }

    /// Scores the creatures at the places `left`, the largest first, on threads of
    /// its own.
    fn in_library(
        &self,
        entrants: &[Entrant],
        mut left: Vec<usize>,
        files: Vec<PathBuf>,
        go_on: &dyn Fn() -> bool,
    ) -> Option<Vec<(usize, Measured)>> {
        left.sort_by_key(|&at| Reverse(entrants[at].creature.structure().synapses.len()));
        let scorer = self.scorer(files);
        let next = AtomicUsize::new(0);
        let stopped = AtomicBool::new(false);
        let (tell, heard) = channel();
        let work = |tell: Sender<_>| {
            while !stopped.load(Ordering::Relaxed)
                && let Some(&at) = left.get(next.fetch_add(1, Ordering::Relaxed))
            {
                let from = Instant::now();
                let error = scorer.error(entrants[at].creature, &mut || {
                    !stopped.load(Ordering::Relaxed)
                });
                let Some(error) = error.map_err(|cause| cause.to_string()).transpose() else {
                    return;
                };
                let measured = Measured {
                    error,
                    ms: milliseconds(from),
                    given_up_after: None,
                    by_program: false,
                };
                if tell.send((at, measured)).is_err() {
                    return;
                }
            }
        };
        thread::scope(|scope| {
            for _ in 0..self.threads.max(1).min(left.len()) {
                let tell = tell.clone();
                scope.spawn(|| work(tell));
            }
            drop(tell);
            let mut results = Vec::with_capacity(left.len());
            loop {
                match heard.recv_timeout(PATIENCE) {
                    Ok(result) => results.push(result),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return Some(results),
                }
                if !go_on() {
                    stopped.store(true, Ordering::Relaxed);
                    return None;
                }
            }
        })
    }

    /// Turns the errors into scores.
    fn rank(
        &self,
        entrants: &[Entrant],
        scored: &[(&str, f64)],
        measured: Vec<Measured>,
        scores: &mut Scores,
        log: &mut Log,
    ) {
        let from = Instant::now();
        let mut worst = scored
            .iter()
            .map(|&(_, score)| score)
            .filter(|score| score.is_finite())
            .min_by(f64::total_cmp);
        let mut given_up = Vec::new();
        for (at, (entrant, measured)) in entrants.iter().zip(measured).enumerate() {
            let mut result = Scored {
                error: f64::INFINITY,
                score: f64::NEG_INFINITY,
                ms: measured.ms,
                given_up_after: measured.given_up_after,
            };
            let given_up_here = measured.given_up_after.is_some();
            let ranked = measured.error.and_then(|error| {
                if !error.is_finite() || error < 0.0 {
                    return Err(format!("its mean error is {}", number(error)));
                }
                if given_up_here {
                    // Its score follows from those of the others.
                    return Ok((error, f64::NEG_INFINITY));
                }
                let score = score_of(entrant.creature, error, self.cost_of_growth);
                Ok((error, score.map_err(|cause| cause.to_string())?))
            });
            match ranked {
                Ok((error, score)) => {
                    result.error = error;
                    result.score = score;
                    if given_up_here {
                        given_up.push((at, (error, entrant.name)));
                    } else if score.is_finite() {
                        worst = Some(worst.map_or(score, |worst| worst.min(score)));
                    }
                    match measured.by_program {
                        true => scores.by_program += 1,
                        false => scores.by_library += 1,
                    }
                }
                Err(why) => log.warn(format!(
                    "[NEAT-AI] The creature {} gets the worst score: {why}",
                    entrant.name
                )),
            }
            scores.creatures.push(result);
        }
        let (places, errors): (Vec<_>, Vec<_>) = given_up.into_iter().unzip();
        for (at, score) in places.into_iter().zip(below_the_scored(worst, &errors)) {
            let creature = &mut scores.creatures[at];
            creature.score = score;
            if score.is_infinite() {
                creature.error = f64::INFINITY;
            }
        }
        scores.scoring_ms = milliseconds(from);
        if let Some(race) = scores.race.filter(|race| race.abandoned > 0) {
            log.info(format!(
                "[NEAT-AI] Racing: {}/{} creatures abandoned at mean corpus fraction {}, saving \
                 {}% of the generation's record scoring",
                race.abandoned,
                race.raced,
                to_fixed(race.mean_abandon_fraction, 3),
                to_fixed(race.records_saved_fraction * 100.0, 1),
            ));
        }
    }
}

/// The creature as the program reads it.
fn json(creature: &Creature) -> Result<String, Error> {
    creature
        .to_json()
        .map_err(|cause| Error::invalid(cause.message))
}

fn milliseconds(from: Instant) -> f64 {
    from.elapsed().as_secs_f64() * 1000.0
}

/// Says `text` the first time only, for it holds for every generation.
fn warn_once(log: &mut Log, text: String) {
    static SAID: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);
    let mut said = SAID.lock().unwrap_or_else(PoisonError::into_inner);
    if said.insert(text.clone()) {
        log.warn(text);
    }
}

#[cfg(test)]
mod tests;
