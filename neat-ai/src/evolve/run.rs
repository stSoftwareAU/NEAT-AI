//! A run of evolution from its first population to its last.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use neat_core::Creature;
use neat_core::cost::{is_better_champion, should_stop_early};
use serde::Serialize;

use super::events::{Generation, Happening, Notes};
use super::generation::Step;
use super::heavy::{Dropped, Ends};
use super::member::Member;
use super::play::{Episodes, Milestone, is_milestone};
use super::regressions::Totals;
use super::report;
use super::state::{Given, State};
use super::statistics::{Improvement, PhaseTotals, Point, ScorerTotals};
use super::watchdog::{self, Watchdog};
use crate::budget::Deadlines;
use crate::checkpoint::Save;
use crate::colour::Style;
use crate::discovery::search::duration::short;
use crate::discovery::search::now;
use crate::error::Error;
use crate::js_text::{number, to_fixed};

#[cfg(test)]
mod tests;

/// How long the threads of a run get to end.
const TO_END: Duration = Duration::from_secs(5);
/// How many creatures are written at a time.
const WRITTEN_AT_ONCE: usize = 8;

/// Why a run did not end by itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Cut {
    /// Its time and the time to end after that were over.
    HardDeadline,
    /// Not even the first generation was complete by then.
    FirstGenerationWedged,
    /// Its time was over while it still waited for trainings or discoveries.
    Overrun,
}

/// What a run came to.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// The error of the best creature, and its score.
    pub error: f64,
    #[allow(missing_docs)]
    pub score: f64,
    /// How many generations were complete.
    pub generation: u32,
    /// How many milliseconds it took.
    pub time: f64,
    /// Where that time went.
    pub phase_timing_totals: PhaseTotals,
    /// What scored the creatures.
    pub scorer_utilisation: ScorerTotals,
    /// What the trainings came to.
    pub training_outcomes: Totals,
    /// How the best score rose.
    pub score_improvement: Improvement,
    /// Why it was cut short, if it was.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub termination_reason: Option<Cut>,
}

/// A run of evolution, which knows the best creature so far whatever happens to it.
#[derive(Debug)]
pub(super) struct Run {
    notes: Arc<Notes>,
    /// When it began, and when it has to end.
    start: f64,
    deadlines: Option<Deadlines>,
    /// Whether somebody asked it to stop.
    stop: Arc<AtomicBool>,
    best: Option<Member>,
    error: f64,
    score: f64,
    generation: u32,
    /// When the last generation was complete, and when one was last in the log.
    completed: f64,
    logged: f64,
    phases: PhaseTotals,
    scorer: ScorerTotals,
    points: Vec<Point>,
    cut: Option<Cut>,
    /// The last generation, if the run tells of milestones and has not told of that one.
    untold: Option<Milestone>,
    /// What still watches a run that is over, until its caller has heard of that.
    watchdog: Option<Watchdog>,
}

/// Whether a run goes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    Generation,
    End,
}

impl Run {
    /// A run that began at `start`. It ends after the generation in which `stop`
    /// becomes true, if nothing else ends it first.
    pub(super) fn new(
        notes: Arc<Notes>,
        start: f64,
        deadlines: Option<Deadlines>,
        stop: Arc<AtomicBool>,
    ) -> Self {
        Self {
            notes,
            start,
            deadlines,
            stop,
            best: None,
            error: f64::INFINITY,
            score: f64::NEG_INFINITY,
            generation: 0,
            completed: start,
            logged: start,
            phases: PhaseTotals::default(),
            scorer: ScorerTotals::default(),
            points: Vec::new(),
            cut: None,
            untold: None,
            watchdog: None,
        }
    }

    /// The best creature that a complete generation had.
    pub(super) fn best(&self) -> Option<&Member> {
        self.best.as_ref()
    }

    /// What watches a run of which the caller is a part. The caller can be stuck as well
    /// as the run, so it is watched until it has heard of the end.
    pub(super) fn take_watchdog(&mut self) -> Option<Watchdog> {
        self.watchdog.take()
    }

    /// Evolves the creature `first` with the `others`.
    ///
    /// The population is saved at the end if there is somewhere to save it to, also
    /// when the run was cut short, but not when it failed.
    pub(super) fn go(
        &mut self,
        mut given: Given,
        first: Creature,
        others: Vec<Creature>,
    ) -> Result<Outcome, Error> {
        given.ends = Ends {
            end: self.deadlines.map(|ends| ends.end),
            hard: self.deadlines.map(|ends| ends.hard),
        };
        let mut state = State::new(given, Arc::clone(&self.notes))?;
        let watch = |ends| {
            let end = watchdog::end_process;
            Watchdog::start(&state.here, self.start, ends, watchdog::MARGIN, end)
        };
        let watchdog = self.deadlines.map(watch).transpose()?;

        let evolved = self.evolve(&mut state, first, others);
        state.here.at("end");
        let saved = evolved.and_then(|()| match &state.means.config.creature_store {
            Some(folder) => save(&state, folder.as_ref()),
            None => Ok(()),
        });
        let training_outcomes = state.heavy.regressions().totals();
        let here = Arc::clone(&state.here);
        let plays = state.episodes.as_ref().is_some_and(Episodes::plays);
        let caller_scores = state.means.corpus.is_none() && !plays;
        self.tear_down(state);
        here.at("caller");
        self.watchdog = watchdog.filter(|_| caller_scores);
        saved?;
        if let Some(last) = self.untold.take() {
            self.notes.happened(Happening::EvolverlMilestone(last));
        }

        let time = now() - self.start;
        Ok(Outcome {
            error: self.error,
            score: self.score,
            generation: self.generation,
            time,
            phase_timing_totals: self.phases.of_run(time),
            scorer_utilisation: self.scorer,
            training_outcomes,
            score_improvement: Improvement::of(&self.points),
            termination_reason: self.cut,
        })
    }

    fn evolve(
        &mut self,
        state: &mut State,
        first: Creature,
        others: Vec<Creature>,
    ) -> Result<(), Error> {
        let ends = self.deadlines;
        let first_end = ends.map(|ends| ends.first_generation);
        let hard_end = ends.map(|ends| ends.hard);
        state.here.at("population");
        if !state.populate(first, others, &|| is_before(first_end))? {
            self.give_up_first(state);
            return Ok(());
        }
        self.completed = now();
        self.logged = self.completed;
        let mut is_last = false;
        loop {
            let end = if self.generation == 0 {
                first_end
            } else {
                hard_end
            };
            let Some(step) = state.step(&|| is_before(end))? else {
                if self.generation == 0 {
                    self.give_up_first(state);
                } else {
                    self.notes.warn(format!(
                        "[Neat] Hard deadline (timeoutMinutes + grace) exceeded during generation \
                         {} — abandoning the in-flight generation and keeping the {} generation(s) \
                         already evolved",
                        self.generation + 1,
                        self.generation
                    ));
                    self.give_up(state);
                }
                return Ok(());
            };
            self.generation += 1;
            state.here.completed(self.generation);
            state.here.at("results");
            let next = self.complete(state, step)?;
            if next == Next::Generation {
                continue;
            }
            if is_last || self.end(state)? == Next::End {
                return Ok(());
            }
            is_last = true;
        }
    }

    /// Takes a generation in that is complete. Says whether the run needs another.
    fn complete(&mut self, state: &State, step: Step) -> Result<Next, Error> {
        let config = Arc::clone(&state.means.config);
        let Step {
            fittest,
            average,
            mut phases,
            throughput,
            scorer,
            operators,
            episode_steps,
        } = step;
        let score = fittest.rank();
        let best_uuid = fittest.uuid().to_owned();
        let tells = state.episodes.as_ref().is_some_and(|it| it.statistics);
        let milestone = tells.then(|| Milestone::of(self.generation, &fittest, episode_steps));
        let is_better = is_better_champion(score, self.score);
        if is_better {
            self.error = error_of(&fittest, score)?;
            self.score = score;
            self.best = Some(fittest);
        }
        let now = now();
        if let (true, Some(folder)) = (config.checkpoint_every_generation, &config.creature_store) {
            let start = Instant::now();
            save(state, folder.as_ref())?;
            phases.checkpoint_write_ms = Some(start.elapsed().as_secs_f64() * 1000.0);
        }
        self.phases.add(&phases);
        self.scorer.add(&scorer);
        if is_better {
            self.points.push(Point {
                generation: self.generation,
                time_ms: now - self.start,
                scored_count: self.scorer.scored(),
                score,
            });
        }
        // Somebody may set the clock back in the meantime.
        let elapsed_ms = (now - self.completed).max(0.0);
        let (average_neurons, average_synapses) = report::sizes(&state.members);
        let warmup = (state.warmup.generations > 0.0).then_some(&state.warmup);
        self.notes
            .happened(Happening::GenerationComplete(Box::new(Generation {
                generation: self.generation,
                best_uuid,
                best_fitness: score,
                average_fitness: average,
                population_size: state.members.len(),
                average_neurons,
                average_synapses,
                elapsed_ms,
                phase_timing: phases,
                throughput,
                current_generation: warmup.map(|warmup| warmup.current),
                warmup_lock_active: warmup.map(|warmup| warmup.is_locked()),
                squash_histogram: report::squashes(&state.members),
                mutation_operators: operators,
            })));
        self.completed = now;
        if let Some(mut milestone) = milestone {
            milestone.generation_wall_clock_ms = elapsed_ms;
            if is_milestone(self.generation) {
                self.untold = None;
                self.notes.happened(Happening::EvolverlMilestone(milestone));
            } else {
                self.untold = Some(milestone);
            }
        }
        if state.plateau.is_flat() {
            self.notes.happened(Happening::PlateauDetected {
                generation: self.generation,
                stagnation_count: state.plateau.generations(),
                plateau_threshold: config.plateau_detection.window_size,
                improvement_rate: state.plateau.rate(),
                mutation_multiplier: state.plateau.multiplier(),
            });
        }
        let is_done = self.is_stopped()
            || self.deadlines.is_some_and(|ends| now > ends.end)
            || should_stop_early(self.error, config.target_error, &config.cost_name)
            || f64::from(self.generation) >= config.iterations;
        let every = config.log;
        if every > 0 && (is_done || u64::from(self.generation).is_multiple_of(every)) {
            self.say_generation(score, average, now, every);
        }
        Ok(if is_done { Next::End } else { Next::Generation })
    }

    fn say_generation(&mut self, score: f64, average: f64, now: f64, every: u64) {
        let yellow = |text: String| self.notes.colours().paint(Style::Yellow, text);
        let mean = if average.is_finite() {
            format!(" (avg: {})", yellow(to_fixed(average, 4)))
        } else {
            String::new()
        };
        self.notes.info(format!(
            "Generation {} score {}{mean} error {} {}time {}",
            self.generation,
            number(score),
            number(self.error),
            if every > 1 { "avg " } else { "" },
            yellow(short(((now - self.logged) / every as f64).round()))
        ));
        self.logged = now;
    }

    /// Ends the run, unless a training or a discovery made a creature that joins in one
    /// more generation. It waits for those that still go on.
    fn end(&mut self, state: &mut State) -> Result<Next, Error> {
        state.heavy.close();
        let is_late = self.deadlines.is_some_and(|ends| now() > ends.overrun);
        state.heavy.look();
        if is_late && (has_work(state) || state.heavy.settled().has_creatures()) {
            self.cut = Some(Cut::Overrun);
            self.notes.warn(
                "[Neat] Training over-run: elapsed exceeded expected duration — stopping new \
                 generations and finishing with the evolved population",
            );
        }
        let hard = self.deadlines.map(|ends| ends.hard);
        let mut waited = 0;
        while has_work(state) && !self.is_stopped() && is_before(hard) {
            let (searches, trainings) = (state.heavy.searches(), state.heavy.trainings());
            let count = searches + trainings;
            if count != waited && count > 0 {
                self.notes.info(format!(
                    "[Neat] Awaiting {count} in-flight task(s) ({searches} discovery, {trainings} \
                     training)"
                ));
            }
            waited = count;
            let stop = &self.stop;
            state.heavy.wait(Instant::now() + LONG, &|| {
                !stop.load(Ordering::Relaxed) && is_before(hard)
            });
        }
        if self.is_stopped() {
            return Ok(Next::End);
        }
        if !is_before(hard) {
            self.give_up(state);
            return Ok(Next::End);
        }
        let settled = state.heavy.settled();
        if !settled.has_creatures() {
            // There is nothing to add, but whoever listens still hears of it.
            if let Some(best) = &self.best {
                state.heavy.take_settled().merge(best, &self.notes)?;
            }
            return Ok(Next::End);
        }
        self.notes.info(format!(
            "[Neat] Running one more generation to merge {} settled result(s) (training: {}, \
             discovery: {}) before finishing",
            settled.len(),
            settled.trained.len(),
            settled.found.len() + settled.replayed.len()
        ));
        Ok(Next::Generation)
    }

    fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    /// Drops all that goes on once the last deadline is over.
    fn give_up(&mut self, state: &mut State) {
        self.cut = Some(Cut::HardDeadline);
        let phase = state.here.phase();
        let (count, dropped) = in_flight(&state.heavy.drop_all());
        self.notes.warn(format!(
            "[Neat] Hard deadline (timeoutMinutes + grace) exceeded in {phase} — abandoning \
             {count} in-flight task(s){}",
            if count > 0 {
                format!(" {dropped}")
            } else {
                String::new()
            }
        ));
    }

    fn give_up_first(&mut self, state: &mut State) {
        self.cut = Some(Cut::FirstGenerationWedged);
        let phase = state.here.phase();
        let (_, dropped) = in_flight(&state.heavy.drop_all());
        self.notes.error(format!(
            "[Neat] First generation wedged after {}s (first-generation bound passed) — stalled in \
             {phase}; in-flight: {dropped} — abandoning generation 1; no generation was evolved",
            ((now() - self.start) / 1000.0).round()
        ));
    }

    /// Ends the threads, and says what is lost.
    fn tear_down(&self, state: State) {
        let mut heavy = state.heavy;
        heavy.look();
        let dropped = heavy.drop_all();
        let settled = heavy.take_settled();
        let late = "it settled after the last generation's results were processed";
        for (what, ids) in [
            ("Training", dropped.trainings),
            ("Discovery", dropped.searches),
        ] {
            for id in ids {
                self.notes.warn(format!(
                    "{what} {id} abandoned at teardown: the run ended before it settled"
                ));
            }
        }
        let trained = settled
            .trained
            .iter()
            .filter(|training| training.error.is_finite())
            .map(|training| ("Training", &training.id));
        let found = settled
            .found
            .iter()
            .filter(|search| search.creature.is_some())
            .map(|search| ("Discovery", &search.id));
        for (what, id) in trained.chain(found) {
            self.notes
                .warn(format!("{what} {id} discarded at teardown: {late}"));
        }
        let running = heavy.stop(TO_END);
        if running > 0 {
            self.notes.warn(format!(
                "[evolveDir] {running} native call(s) that nobody waits for still run; each ends \
                 by itself, or with this process at the latest"
            ));
        }
    }
}

/// As good as for ever.
const LONG: Duration = Duration::from_hours(1);

fn is_before(end: Option<f64>) -> bool {
    end.is_none_or(|end| now() <= end)
}

fn has_work(state: &State) -> bool {
    let heavy = &state.heavy;
    heavy.trainings() + heavy.searches() > 0 || heavy.is_replaying()
}

/// How many trainings and discoveries were `dropped`, and which.
fn in_flight(dropped: &Dropped) -> (usize, String) {
    let Dropped {
        trainings,
        searches,
    } = dropped;
    let count = trainings.len() + searches.len();
    let ids: Vec<_> = searches.iter().chain(trainings).map(|id| &**id).collect();
    let ids = if count > 0 {
        ids.join(", ")
    } else {
        "none".to_owned()
    };
    let text = format!(
        "{ids} ({} discovery, {} training)",
        searches.len(),
        trainings.len()
    );
    (count, text)
}

/// The error of a creature with this `score`, which the error can only make lower.
fn error_of(fittest: &Member, score: f64) -> Result<f64, Error> {
    let refused = |why: &str| Err(Error::invalid(why));
    let Some(error) = fittest.tagged_number("error") else {
        return refused("No error tag found");
    };
    if !error.is_finite() {
        return refused("Error is not finite");
    }
    if error < 0.0 {
        return refused("Error is negative");
    }
    if score - 1.0 > -error + 1e-10 {
        return Err(Error::invalid(format!(
            "Score (absolute) less than error (score={}, error={})",
            number(score),
            number(error)
        )));
    }
    Ok(error)
}

/// Saves the population to `folder`, in the place of the one that is there.
fn save(state: &State, folder: &Path) -> Result<(), Error> {
    let members = &state.members;
    let mut save = Save::begin(folder, state.warmup)?;
    let mut left_out = 0;
    let places: Vec<_> = members.iter().zip(1..).collect();
    for some in places.chunks(WRITTEN_AT_ONCE) {
        let creatures = some.iter();
        let creatures = creatures.map(|(member, place)| (*place, member.creature().clone()));
        for (place, cause) in save.add(creatures.collect())? {
            left_out += 1;
            state.notes.warn(format!(
                "[CheckpointWriter] Skipping creature {} at place {place}, which cannot be saved: \
                 {cause}",
                members[place - 1].uuid()
            ));
        }
    }
    save.commit(left_out)?;
    if left_out > 0 {
        state.notes.warn(format!(
            "[CheckpointWriter] Skipped {left_out} of {} creature(s); wrote {}",
            members.len(),
            members.len() - left_out
        ));
    }
    Ok(())
}
