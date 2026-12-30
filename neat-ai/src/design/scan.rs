//! Looking for the neurons that do better with another squash.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use neat_core::{Creature, SquashTrialError, parse_squash_name};

use super::{Design, output, substitute};
use crate::Error;
use crate::discovery::log::Level;
use crate::discovery::scoring::Score;
use crate::random::{Numbers, shuffle};

/// How many failures a scan says more of than that they happened.
const MOST_FAILURES: usize = 25;

/// Tries a squash on the hidden neurons of a creature that have another one.
#[derive(Debug, Clone)]
pub struct Scan {
    /// The creature to improve.
    pub creature: Creature,
    /// The squash to try.
    pub target: String,
    /// The squashes to try next on a neuron that does better with the target.
    pub alternatives: Vec<String>,
    /// Where the improved creatures go.
    pub folder: PathBuf,
    /// How much better a score has to be.
    pub epsilon: f64,
    /// How many neurons to improve. No other neuron gets its turn after that, but
    /// those that have it still finish.
    pub most: usize,
    /// How many neurons to try at a time.
    pub threads: usize,
    /// How long to look.
    pub time: Duration,
    /// Where the random order starts from. Without it every scan has its own.
    pub seed: Option<u32>,
}

/// A neuron that does better with another squash.
#[derive(Debug, Clone, PartialEq)]
pub struct Improvement {
    /// The neuron.
    pub uuid: String,
    /// The squash that suits it.
    pub squash: String,
    /// The score of the creature with only that changed.
    pub score: f64,
    /// The file with that creature.
    pub path: PathBuf,
    /// Says all this to a person.
    pub message: String,
}

/// A changed creature that has no score.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    /// The neuron that was changed.
    pub uuid: String,
    /// The squash that it got.
    pub squash: String,
    /// Whether that was one of the alternatives.
    pub is_alternative: bool,
    /// What went wrong.
    pub cause: Error,
}

/// What a scan found.
#[derive(Debug, Clone, Default)]
pub struct Found {
    /// The neurons that do better, in the order of the scan.
    pub improvements: Vec<Improvement>,
    /// How many changed creatures got a score.
    pub tested: usize,
    /// How many changed creatures got none.
    pub failed: usize,
    /// Why, for the first of those.
    pub failures: Vec<Failure>,
    /// Whether time ran out before every neuron had its turn.
    pub timed_out: bool,
}

/// One scan while it runs.
struct Run<'a> {
    scan: &'a Scan,
    design: &'a Design<'a>,
    deadline: Option<Instant>,
    /// The neurons to try, by their place in the creature.
    neurons: Vec<usize>,
    timed_out: AtomicBool,
    improved: AtomicUsize,
    /// The score of the creature as it is. See [`Run::beats_the_creature`].
    unchanged: OnceLock<f64>,
    /// The first mistake that no other neuron can make good.
    broken: OnceLock<Error>,
    tally: Mutex<Tally>,
}

#[derive(Default)]
struct Tally {
    neurons_done: usize,
    tested: usize,
    failed: usize,
    failures: Vec<Failure>,
}

impl Scan {
    /// Looks at the neurons in a random order.
    ///
    /// A neuron that may not take a squash is left out, and a creature that cannot be
    /// scored is counted. Each improvement is in its file before the scan goes on, so
    /// it is there whatever happens next. A file that cannot be written ends the scan.
    pub fn run(&self, design: &Design) -> Result<Found, Error> {
        for squash in std::iter::once(&self.target).chain(&self.alternatives) {
            parse_squash_name(squash).map_err(|cause| Error::invalid(cause.to_string()))?;
        }
        let listed = self.creature.structure().neurons.iter().enumerate();
        let listed = listed.filter(|(_, neuron)| {
            neuron.neuron_type == "hidden" && neuron.squash.as_deref() != Some(&self.target)
        });
        let mut neurons: Vec<_> = listed.map(|(place, _)| place).collect();
        if neurons.is_empty() {
            design.control.say(
                "Intelligent design skipped — no hidden neurons to scan for squash improvements",
            );
            return Ok(Found::default());
        }
        let numbers = Numbers::new(self.seed);
        shuffle(&mut neurons, &mut || numbers.next());
        let run = Run {
            scan: self,
            design,
            deadline: Instant::now().checked_add(self.time),
            neurons,
            timed_out: AtomicBool::new(false),
            improved: AtomicUsize::new(0),
            unchanged: OnceLock::new(),
            broken: OnceLock::new(),
            tally: Mutex::default(),
        };
        run.all()
    }
}

impl Run<'_> {
    fn all(self) -> Result<Found, Error> {
        let next = AtomicUsize::new(0);
        let results: Vec<_> = self.neurons.iter().map(|_| OnceLock::new()).collect();
        let work = || {
            while self.improved.load(Ordering::Relaxed) < self.scan.most
                && let at = next.fetch_add(1, Ordering::Relaxed)
                && let Some(&place) = self.neurons.get(at)
                && self.go_on()
            {
                match self.neuron(place) {
                    Ok(Some(better)) => results[at].set(better).expect("each has one turn"),
                    Ok(None) => {}
                    // The first mistake stands.
                    Err(cause) => drop(self.broken.set(cause)),
                }
            }
        };
        thread::scope(|scope| {
            for _ in 0..self.scan.threads.clamp(1, self.neurons.len()) {
                scope.spawn(work);
            }
        });
        if let Some(cause) = self.broken.into_inner() {
            return Err(cause);
        }
        self.design.control.go_on()?;
        let timed_out = self.timed_out.into_inner();
        if timed_out {
            let warning = format!("Timeout after: {}ms", self.scan.time.as_millis());
            self.design.control.journal.say(Level::Warn, warning);
        }
        let tally = self.tally.into_inner();
        let tally = tally.unwrap_or_else(PoisonError::into_inner);
        let improvements = results.into_iter().filter_map(OnceLock::into_inner);
        Ok(Found {
            improvements: improvements.collect(),
            tested: tally.tested,
            failed: tally.failed,
            failures: tally.failures,
            timed_out,
        })
    }

    fn go_on(&self) -> bool {
        if self.deadline.is_some_and(|end| Instant::now() >= end) {
            self.timed_out.store(true, Ordering::Relaxed);
        }
        !self.timed_out.load(Ordering::Relaxed)
            && self.broken.get().is_none()
            && !self.design.control.is_stopped()
    }

    /// Tries the target on the neuron at `place`, and the alternatives when that is
    /// better.
    fn neuron(&self, place: usize) -> Result<Option<Improvement>, Error> {
        let scan = self.scan;
        let neuron = &scan.creature.structure().neurons[place];
        let uuid = neuron.uuid.as_str();
        let first = self.attempt(&scan.creature, uuid, &scan.target, false);
        let Some((creature, previous, score)) = first else {
            return Ok(None);
        };
        if !self.is_better(score, self.design.best_score) || !self.beats_the_creature(score) {
            return Ok(None);
        }
        let mut best = self.keep(&creature, uuid, &previous, &scan.target, score)?;
        self.improved.fetch_add(1, Ordering::Relaxed);
        for squash in &scan.alternatives {
            if *squash == scan.target || Some(squash) == neuron.squash.as_ref() {
                continue;
            }
            if !self.go_on() {
                break;
            }
            let Some((creature, previous, score)) = self.attempt(&creature, uuid, squash, true)
            else {
                continue;
            };
            if self.is_better(score, best.score) {
                let better = self.keep(&creature, uuid, &previous, squash, score)?;
                let old = std::mem::replace(&mut best, better).path;
                if old != best.path {
                    let fail =
                        |cause| Error::file(&old, "remove a creature that was beaten", cause);
                    fs::remove_file(&old).map_err(fail)?;
                }
            }
        }
        Ok(Some(best))
    }

    fn is_better(&self, score: Score, best: f64) -> bool {
        score.score - best > self.scan.epsilon
    }

    /// Whether `score` is better than that of the creature as it is, by the same
    /// measure. The caller's best score can come from another scorer, which rounds in
    /// another way, and a change that does nothing would pass for an improvement.
    fn beats_the_creature(&self, score: Score) -> bool {
        let unchanged = self.unchanged.get_or_init(|| {
            let mut creature = self.scan.creature.clone();
            let go_on = &mut || !self.design.control.is_stopped();
            let found = self.design.score(&mut creature, go_on);
            // Without a score of its own, the caller's is the one to beat.
            let found = found.ok().flatten();
            found.map_or(f64::NEG_INFINITY, |found| found.score)
        });
        self.is_better(score, *unchanged)
    }

    /// `creature` with another squash on one neuron, the squash that it had, and how
    /// well it does. `None` when there is no such creature, or no score for it.
    fn attempt(
        &self,
        creature: &Creature,
        uuid: &str,
        squash: &str,
        is_alternative: bool,
    ) -> Option<(Creature, String, Score)> {
        let mut creature = creature.clone();
        let previous = match substitute(&mut creature, uuid, squash) {
            Ok(previous) => previous,
            Err(cause) => {
                self.refused(uuid, squash, &cause);
                return None;
            }
        };
        let score = self.design.score(&mut creature, &mut || self.go_on());
        let score = score.transpose()?;

        let mut tally = self.tally.lock().unwrap_or_else(PoisonError::into_inner);
        if !is_alternative {
            tally.neurons_done += 1;
            let progress = (tally.neurons_done, self.neurons.len());
            self.design.control.report_progress(progress);
        }
        match score {
            Ok(score) => {
                tally.tested += 1;
                Some((creature, previous, score))
            }
            Err(cause) => {
                tally.failed += 1;
                if tally.failures.len() < MOST_FAILURES {
                    tally.failures.push(Failure {
                        uuid: uuid.to_string(),
                        squash: squash.to_string(),
                        is_alternative,
                        cause,
                    });
                }
                None
            }
        }
    }

    fn refused(&self, uuid: &str, squash: &str, cause: &SquashTrialError) {
        let text = format!("Neuron {uuid} cannot adopt {squash}: {cause}, skipping.");
        self.design.control.say(text);
    }

    /// Writes an improved creature to its file.
    fn keep(
        &self,
        creature: &Creature,
        uuid: &str,
        previous: &str,
        squash: &str,
        score: Score,
    ) -> Result<Improvement, Error> {
        let message = format!(
            "Neuron {} {previous} -> {squash}, {}",
            output::short(uuid),
            self.design.improved(score.score)
        );
        self.design.control.say(message.as_str());
        let path = output::path(&self.scan.folder, squash, uuid);
        output::write(&path, creature)?;
        Ok(Improvement {
            uuid: uuid.to_string(),
            squash: squash.to_string(),
            score: score.score,
            path,
            message,
        })
    }
}
