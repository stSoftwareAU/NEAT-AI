//! The work that goes on beside the generations: trainings, searches for a better
//! structure, and replays of what earlier searches found.

mod controls;
mod minutes;
mod replaying;
mod searching;
mod training;

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use neat_ai_backpropagation::system_epoch_ms;
use rust_scorer::cost::CostKind;

use super::corpus::Corpus;
use super::events::{Discovered, Happening, Notes};
use super::last_eight;
use super::member::Member;
use super::regressions::{Limits as SkipLimits, Reason, Regressions};
use super::results::{Found, Results};
use super::statistics::Work;
use crate::Error;
use crate::budget::{Allowance, is_overdue, is_worth_training};
use crate::colour::{Colours, Style};
use crate::discovery::gpu::Gpu;
use crate::discovery::log::Log;
use crate::discovery::replay;
use crate::discovery::search::Control;
use crate::js_text::{number, to_fixed};
use crate::options::{Environment, EvolveConfig};
use crate::threads::{Done, Failure, Length, Limits, Stop, Threads, Ticket};

pub(super) use controls::Controls;
use training::Lesson;

#[cfg(test)]
mod tests;

/// What the work is done with, which is the same for all of a run.
#[derive(Debug, Clone)]
pub(super) struct Means {
    pub config: Arc<EvolveConfig>,
    /// The training data, if there is any. Without it there is nothing to train, to
    /// search or to replay with.
    pub corpus: Option<Arc<Corpus>>,
    pub environment: Arc<Environment>,
    /// What the errors are measured by.
    pub cost: CostKind,
    /// What the searches have their GPU from.
    pub gpu: Gpu,
    pub colours: Colours,
}

/// How long a training may go on past its deadline, in milliseconds, before it counts
/// as stuck. It stops by itself long before that when all is well.
const GRACE_MS: f64 = 30_000.0;
/// From this many creatures on, those are forgotten that were trained a while ago.
const MOST_ASKED: usize = 1000;
/// How long ago that is.
const A_WHILE: Duration = Duration::from_mins(1);
/// The least time to search in, in minutes, before there was a search to go by.
const LEAST_SEARCH: f64 = 2.0;
const MINUTE: f64 = 60_000.0;
/// How often a wait looks for trainings that are stuck.
const LOOK: Duration = Duration::from_millis(100);
/// More than there ever are, as few start and those that wait are counted.
const MOST_WAITING: usize = 1 << 16;

/// When a run is out of time, in milliseconds since the Unix epoch.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(super) struct Ends {
    /// When it starts nothing new, if it has an end.
    pub end: Option<f64>,
    /// When it drops what it is doing.
    pub hard: Option<f64>,
}

/// What a job came to, with what it said on the way.
#[derive(Debug)]
struct Answer {
    log: Log,
    made: Result<Made, Error>,
}

#[derive(Debug)]
enum Made {
    Lesson(Box<Lesson>),
    Found(Box<Found>),
    Replayed(Box<replay::Outcome>),
}

/// A job that has not ended.
#[derive(Debug)]
struct Task {
    uuid: String,
    since: Instant,
    kind: Kind,
}

#[derive(Debug)]
enum Kind {
    Training {
        deadline: Option<f64>,
        /// Whether only the small steps after the training are left, which have no
        /// deadline.
        is_trained: Arc<AtomicBool>,
    },
    Search(Arc<Control>),
    Replay(Arc<Control>),
}

/// The jobs that were dropped before they ended, by the ends of their creatures'
/// names.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Dropped {
    pub trainings: Vec<String>,
    pub searches: Vec<String>,
}

/// How many trainings a run may have going on at the same time: one for each of its
/// `threads`, or only `heavyTaskWorkerCount` when they may not borrow from the others.
/// One or two threads are never shared out.
fn trainings_at_once(config: &EvolveConfig) -> usize {
    let is_shared_out = config.threads > 2 && !config.allow_pool_borrowing;
    let trainings = if is_shared_out {
        config.heavy_task_worker_count
    } else {
        config.threads
    };
    (trainings as usize).max(1)
}

/// The work beside the generations of one run, on threads of its own.
pub(super) struct Heavy {
    means: Means,
    notes: Arc<Notes>,
    controls: Arc<Controls>,
    ends: Ends,
    threads: Threads<Answer>,
    /// How many trainings go on at a time.
    trainings: usize,
    /// How many trainings and searches together.
    lanes: usize,
    tasks: BTreeMap<Ticket, Task>,
    /// What to replay after the replay that goes on.
    next_replay: Option<replaying::Order>,
    /// When the training of each creature was asked for.
    asked: HashMap<String, Instant>,
    regressions: Regressions,
    /// How long the last search took, in milliseconds.
    last_search: Option<f64>,
    settled: Results,
    /// When jobs began and ended since the last [`Self::work_since`].
    spans: Vec<(Instant, Instant)>,
    is_closed: bool,
}

impl Heavy {
    /// Starts the threads. Others can look after its searches through `controls`.
    ///
    /// # Errors
    ///
    /// When the operating system gives none.
    pub(super) fn start(
        means: Means,
        ends: Ends,
        controls: Arc<Controls>,
        notes: &Arc<Notes>,
    ) -> Result<Self, Error> {
        let trainings = trainings_at_once(&means.config);
        let lanes = trainings.saturating_add(means.config.max_concurrent_discoveries as usize);
        // The one more is for the replays, so that they never wait for the rest.
        let limits = Limits {
            threads: lanes + 1,
            long: lanes,
            waiting: MOST_WAITING,
        };
        let (threads, started) = Threads::start("neat-ai-heavy", limits)?;
        for why in started.refused {
            notes.warn(format!("[Neat] A thread for heavy work is missing: {why}"));
        }
        Ok(Self {
            regressions: Regressions::new(SkipLimits::from(&*means.config)),
            means,
            notes: Arc::clone(notes),
            controls,
            ends,
            threads,
            trainings,
            lanes,
            tasks: BTreeMap::new(),
            next_replay: None,
            asked: HashMap::new(),
            last_search: None,
            settled: Results::default(),
            spans: Vec::new(),
            is_closed: false,
        })
    }

    /// What the trainings did so far.
    pub(super) const fn regressions(&self) -> &Regressions {
        &self.regressions
    }

    /// Lets nothing new start. What goes on goes on.
    pub(super) fn close(&mut self) {
        self.is_closed = true;
        self.next_replay = None;
    }

    /// How many trainings go on.
    pub(super) fn trainings(&self) -> usize {
        self.count(|kind| matches!(kind, Kind::Training { .. }))
    }

    /// How many searches go on.
    pub(super) fn searches(&self) -> usize {
        self.count(|kind| matches!(kind, Kind::Search(_)))
    }

    /// Whether a replay goes on.
    pub(super) fn is_replaying(&self) -> bool {
        self.count(|kind| matches!(kind, Kind::Replay(_))) > 0
    }

    fn count(&self, which: impl Fn(&Kind) -> bool) -> usize {
        self.tasks.values().filter(|task| which(&task.kind)).count()
    }

    /// Starts to train `source`, which has a score, if there is a thread for it. Not
    /// when it was trained already or training made it worse too often. It may take as
    /// long as `minutes` says.
    pub(super) fn train(
        &mut self,
        source: &Member,
        minutes: Allowance,
        seed: impl FnOnce() -> Option<u32>,
    ) {
        let uuid = source.uuid();
        let Some(corpus) = self.means.corpus.clone() else {
            return;
        };
        let is_same = |task: &Task| matches!(task.kind, Kind::Training { .. }) && task.uuid == uuid;
        if self.is_closed || self.tasks.values().any(is_same) {
            return;
        }
        let id = self.blue(uuid);
        let now = system_epoch_ms() as f64;
        let ends = self.ends.end.into_iter().chain(self.ends.hard);
        let deadline = minutes.deadline(now, ends);
        if !is_worth_training(now, deadline) {
            let left = deadline.map_or(0.0, |deadline| (deadline - now).max(0.0));
            self.notes.warn(format!(
                "[Neat] Skipping training {id}: implausibly small budget of {}ms. Likely \
                 misconfiguration or the run is out of time; not dispatching a task that can \
                 only time out.",
                number(left)
            ));
            return;
        }
        if self.asked.contains_key(uuid) || self.is_left_out(uuid) {
            return;
        }
        // It would lose the time that it waits, so it is asked for again later.
        if self.trainings() >= self.trainings {
            self.notes
                .warn("[Neat] No workers available for training".to_owned());
            return;
        }

        let order = training::Order {
            source: source.clone(),
            deadline,
            end: self.ends.end,
            seed: seed(),
        };
        let is_trained = Arc::new(AtomicBool::new(false));
        let kind = Kind::Training {
            deadline,
            is_trained: Arc::clone(&is_trained),
        };
        let means = self.means.clone();
        let is_started = self.begin(uuid, kind, Length::Long, move |stop, log| {
            let is_trained = || is_trained.store(true, Ordering::Relaxed);
            let lesson = means.train(&corpus, &order, &is_trained, &|| stop.asked(), log)?;
            Ok(Made::Lesson(Box::new(lesson)))
        });
        if is_started {
            let now = Instant::now();
            self.asked.insert(uuid.to_owned(), now);
            if self.asked.len() > MOST_ASKED {
                self.asked.retain(|_, &mut asked| now - asked <= A_WHILE);
            }
            self.notes.info(format!("Training {id} scheduled"));
        }
    }

    /// Whether training did the creature or the population no good lately. Says so.
    fn is_left_out(&mut self, uuid: &str) -> bool {
        let Some(skip) = self.regressions.skip(uuid) else {
            return false;
        };
        self.notes.happened(Happening::TrainingSkipped {
            uuid: uuid.to_owned(),
            reason: skip.reason,
            threshold: skip.threshold,
            consecutive_no_progress: skip.streak,
            total_skipped: u64::from(skip.total),
        });
        let line = || skip.line(uuid, self.means.colours);
        if skip.is_first && skip.reason != Reason::Creature {
            self.notes.warn(line());
        } else {
            self.notes.detail(line);
        }
        true
    }

    /// Starts to search for a better structure for `source`, when there is time and
    /// not enough searches go on.
    pub(super) fn search(
        &mut self,
        source: &Member,
        minutes: Allowance,
        seed: impl FnOnce() -> Option<u32>,
    ) {
        let Some(corpus) = self.means.corpus.clone() else {
            return;
        };
        // A run without an end has no time to share out.
        let left = match minutes {
            Allowance::Minutes(left) => left,
            Allowance::Unlimited => 0.0,
            Allowance::Spent => return,
        };
        let last = self.last_search.filter(|&ms| ms > 0.0);
        let needed = last.map_or(LEAST_SEARCH, |ms| (ms / MINUTE).ceil() + 1.0);
        if left < needed {
            self.notes.detail(|| {
                format!(
                    "Skipping discovery: insufficient time ({}m remaining, {}m estimated)",
                    number(left),
                    number(needed)
                )
            });
            return;
        }
        let config = &self.means.config;
        if config.discovery_sample_rate <= 0.0
            || config.discovery_record_time_out_minutes <= 0.0
            || self.is_closed
            || self.searches() as u64 >= config.max_concurrent_discoveries
        {
            return;
        }

        let uuid = source.uuid();
        let id = self.blue(uuid);
        self.notes.detail(|| format!("Discovery {id} scheduled"));
        let order = searching::Order {
            source: source.clone(),
            parts: self.means.time_to_search(source, left, &self.notes),
            hard_deadline: self.ends.hard,
            seed: seed(),
        };
        let (control, means) = (self.controls.open(), self.means.clone());
        let kind = Kind::Search(Arc::clone(&control));
        self.begin(uuid, kind, Length::Long, move |_, _| {
            let found = means.search(&corpus, &order, &control)?;
            Ok(Made::Found(Box::new(found)))
        });
    }

    /// Tries on `source` what earlier searches found, or does so once the replay that
    /// goes on has ended. Then only the last creature that was asked for gets its turn.
    pub(super) fn replay(
        &mut self,
        source: &Member,
        minutes: Allowance,
        seed: impl FnOnce() -> Option<u32>,
    ) {
        let minutes = match minutes {
            Allowance::Minutes(left) => Some(left),
            Allowance::Unlimited | Allowance::Spent => None,
        };
        if self.is_closed {
            return;
        }
        let order = self.means.replay_of(source, minutes, self.ends.hard, seed);
        if order.is_some() {
            self.next_replay = order;
            self.replay_next();
        }
    }

    fn replay_next(&mut self) {
        if self.is_replaying() {
            return;
        }
        let Some(order) = self.next_replay.take() else {
            return;
        };
        let Some(corpus) = self.means.corpus.clone() else {
            return;
        };
        let (control, means) = (self.controls.open(), self.means.clone());
        let kind = Kind::Replay(Arc::clone(&control));
        let uuid = order.source.uuid().to_owned();
        self.begin(&uuid, kind, Length::Short, move |_, _| {
            let outcome = means.replay(&corpus, &order, &control)?;
            Ok(Made::Replayed(Box::new(outcome)))
        });
    }

    /// Gives a job to the threads. Says why when they don't take it.
    fn begin(
        &mut self,
        uuid: &str,
        kind: Kind,
        length: Length,
        work: impl FnOnce(&Stop, &mut Log) -> Result<Made, Error> + Send + 'static,
    ) -> bool {
        let ticket = self.threads.submit(length, None, move |stop| {
            let mut log = Log::default();
            let made = work(stop, &mut log);
            Ok(Answer { log, made })
        });
        match ticket {
            Ok(ticket) => {
                let task = Task {
                    uuid: uuid.to_owned(),
                    since: Instant::now(),
                    kind,
                };
                self.tasks.insert(ticket, task);
                true
            }
            Err(_) => {
                let what = match kind {
                    Kind::Training { .. } => "training",
                    Kind::Search(_) => "discovery",
                    Kind::Replay(_) => "discovery replay",
                };
                let line = format!("[Neat] No workers available for {what}");
                self.notes.warn(line);
                false
            }
        }
    }

    /// Takes in what has ended by now, and gives up the trainings that are stuck.
    pub(super) fn look(&mut self) {
        while let Some(done) = self.threads.next(Duration::ZERO) {
            self.settle(done);
        }
        self.give_up_stuck(system_epoch_ms() as f64);
        self.controls.look_after(None, &self.notes);
    }

    /// Waits until a job has ended, `until` comes, or `go_on` says no.
    pub(super) fn wait(&mut self, until: Instant, go_on: &dyn Fn() -> bool) {
        // Each job that ends leaves a span.
        let ended = self.spans.len();
        self.look();
        while !self.tasks.is_empty() && self.spans.len() == ended && go_on() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            if let Some(done) = self.threads.next(left.min(LOOK)) {
                self.settle(done);
            }
            self.look();
        }
    }

    fn settle(&mut self, done: Done<Answer>) {
        let Some(task) = self.tasks.remove(&done.ticket) else {
            return;
        };
        let now = Instant::now();
        self.spans.push((task.since, now));
        // What it said comes before what is said about it.
        self.controls.look_after(None, &self.notes);
        let made = match done.result {
            Ok(Answer { log, made }) => {
                self.notes.add(log);
                made.map_err(|cause| cause.to_string())
            }
            Err(Failure::Error(cause)) => Err(cause.to_string()),
            Err(Failure::Panic(message)) => Err(message),
            Err(Failure::Overdue) => Err("it took longer than it may".to_owned()),
        };
        match made {
            Ok(Made::Lesson(lesson)) => {
                if let Some(effect) = lesson.effect {
                    self.regressions.record(&task.uuid, effect, now);
                }
                self.settled.trained.push(lesson.trained);
            }
            Ok(Made::Found(found)) => {
                self.last_search = Some(found.ms);
                self.settled.found.push(*found);
            }
            Ok(Made::Replayed(outcome)) => self.settled.replayed.push(*outcome),
            Err(cause) => self.say_failed(task, &cause, now),
        }
        self.replay_next();
    }

    fn say_failed(&mut self, task: Task, cause: &str, now: Instant) {
        let id = last_eight(&task.uuid);
        let line = match task.kind {
            Kind::Training { .. } => format!("Training failed for creature {id}: {cause}"),
            Kind::Search(_) => {
                let seconds = to_fixed((now - task.since).as_secs_f64(), 1);
                format!("[Neat] Discovery failed for creature {id} after {seconds}s: {cause}")
            }
            Kind::Replay(_) => format!("[DiscoveryReplayQueue] Replay failed: {cause}"),
        };
        self.notes.error(line);
        if matches!(task.kind, Kind::Search(_)) {
            self.settled.found.push(Found {
                id: task.uuid,
                outcome: Discovered::NoChange,
                candidates: 0,
                ms: 0.0,
                creature: None,
            });
        }
    }

    /// Gives up the trainings that go on long after their time.
    fn give_up_stuck(&mut self, now: f64) {
        let is_stuck = |task: &Task| match &task.kind {
            Kind::Training {
                deadline,
                is_trained,
            } => !is_trained.load(Ordering::Relaxed) && is_overdue(now, *deadline, GRACE_MS),
            Kind::Search(_) | Kind::Replay(_) => false,
        };
        let stuck = self.drop_where(is_stuck).trainings;
        if !stuck.is_empty() {
            self.notes.warn(format!(
                "[Neat] Stuck-task watchdog abandoning {} training request(s) still unanswered \
                 after deadline + grace: {}",
                stuck.len(),
                stuck.join(", ")
            ));
        }
    }

    /// Drops all that goes on, and whatever it would still come to.
    pub(super) fn drop_all(&mut self) -> Dropped {
        self.close();
        self.drop_where(|_| true)
    }

    fn drop_where(&mut self, which: impl Fn(&Task) -> bool) -> Dropped {
        let mut dropped = Dropped::default();
        let now = Instant::now();
        for (ticket, task) in self.tasks.extract_if(.., |_, task| which(task)) {
            self.threads.cancel(ticket);
            self.spans.push((task.since, now));
            let id = last_eight(&task.uuid).to_owned();
            match task.kind {
                Kind::Training { .. } => dropped.trainings.push(id),
                Kind::Search(control) => {
                    control.stop("the run no longer waits for this search");
                    dropped.searches.push(id);
                }
                Kind::Replay(control) => control.stop("the run no longer waits for this replay"),
            }
        }
        dropped
    }

    /// What has settled since the last call.
    pub(super) fn take_settled(&mut self) -> Results {
        std::mem::take(&mut self.settled)
    }

    /// The results that wait for [`Self::take_settled`].
    pub(super) const fn settled(&self) -> &Results {
        &self.settled
    }

    /// How busy its threads were from `start` until now.
    pub(super) fn work_since(&mut self, start: Instant) -> Work {
        let now = Instant::now();
        let going = self.tasks.values().map(|task| (task.since, now));
        let spans = self.spans.drain(..).chain(going);
        let shares = spans.filter(|&(_, end)| end >= start);
        let shares: Vec<_> = shares.map(|(since, end)| end - since.max(start)).collect();
        Work {
            threads: self.lanes,
            busy_ms: shares.iter().sum::<Duration>().as_secs_f64() * 1_000.0,
            depth: shares.len(),
        }
    }

    /// Lets the threads end, for as long as `wait`. Says how many still run then.
    pub(super) fn stop(mut self, wait: Duration) -> usize {
        self.drop_all();
        self.threads.stop(wait)
    }

    fn blue(&self, uuid: &str) -> String {
        self.means.colours.paint(Style::Blue, last_eight(uuid))
    }
}
