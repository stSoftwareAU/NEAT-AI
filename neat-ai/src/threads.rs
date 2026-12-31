//! Threads that work side by side for an evolution, and nothing about the work.
//!
//! [`Threads`] runs jobs on a fixed number of threads. Everything about it has a
//! limit: how many threads there are, how many of them long jobs may hold, and
//! how many jobs it takes in. [`Threads::submit`] refuses the job past the last,
//! so a caller that is faster than its threads finds out instead of filling the
//! memory.
//!
//! A job owns all it reads, and only its result leaves it, through
//! [`Threads::next`]. So nobody has to stop a job to be safe from it. Rust can't
//! stop a thread that is in the middle of a call into a driver or an engine, and
//! this doesn't claim to. It asks ([`Stop::asked`]), and it forgets: once a job
//! is cancelled or over its time, nothing that it still does reaches the caller.
//! Its thread takes no other job until it comes back, for until then it uses a
//! core of the machine. [`Refused::Stuck`] says when no thread is left.
//!
//! An evolution that ends saves its champion before it waits for anything:
//! [`Threads::close`] returns at once, and [`Threads::stop`] waits no longer than
//! it is told to.

use std::collections::{BTreeMap, VecDeque};
use std::io;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::Error;
use crate::ffi::panic_message;

#[cfg(test)]
mod tests;

/// How much [`Threads`] does at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// How many threads there are.
    pub threads: usize,
    /// How many of them [`Length::Long`] jobs may hold at the same time.
    pub long: usize,
    /// How many jobs may wait, for a thread or for the caller to take their
    /// result.
    pub waiting: usize,
}

/// Whether a job may hold its thread for a while.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Length {
    /// Such as scoring one creature. Any thread takes it.
    Short,
    /// Such as a discovery. Only so many run at once ([`Limits::long`]), so that
    /// threads are left for the short ones.
    Long,
}

/// The number of a job, which no other job of the same [`Threads`] has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Ticket(pub u64);

/// Why [`Threads::submit`] took no job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// As many jobs wait as may. Take a result first.
    Full,
    /// Every thread that may take it is held by a job that was cancelled or is
    /// over its time and has not come back.
    Stuck,
    /// [`Threads::close`] was called.
    Closed,
}

/// Why a job has no result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// It failed, and says why.
    Error(Error),
    /// It panicked with this message. Its thread goes on to the next job.
    Panic(String),
    /// Its time was up, whether it had started or not.
    Overdue,
}

/// A job that has ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Done<T> {
    /// The job.
    pub ticket: Ticket,
    /// What came of it.
    pub result: Result<T, Failure>,
}

/// Where a job is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// It hasn't started.
    Waiting,
    /// It holds a thread. A job that was given up does so until it comes back.
    Running,
    /// It has ended, and nobody took its result.
    Done,
    /// There is no such job, or its result was already taken.
    Unknown,
}

/// Tells a job whether to stop.
#[derive(Debug, Clone)]
pub struct Stop {
    asked: Arc<AtomicBool>,
    deadline: Option<Instant>,
}

impl Stop {
    /// Whether nobody waits for the job's result any more. A job that asks this
    /// between its steps gives its thread back early.
    pub fn asked(&self) -> bool {
        self.asked.load(Ordering::Relaxed)
            || self
                .deadline
                .is_some_and(|deadline| Instant::now() >= deadline)
    }
}

/// How many threads [`Threads::start`] got.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    /// How many run.
    pub threads: usize,
    /// Why each of the others doesn't.
    pub refused: Vec<String>,
}

type Work<T> = Box<dyn FnOnce(&Stop) -> Result<T, Error> + Send>;

struct Job<T> {
    ticket: Ticket,
    stop: Stop,
    work: Work<T>,
}

struct Running {
    length: Length,
    stop: Stop,
    /// Nobody waits for the result any more.
    forgotten: bool,
}

struct State<T> {
    limits: Limits,
    /// How many threads run.
    threads: usize,
    last: u64,
    short: VecDeque<Job<T>>,
    long: VecDeque<Job<T>>,
    running: BTreeMap<Ticket, Running>,
    done: VecDeque<Done<T>>,
    closed: bool,
}

struct Shared<T> {
    state: Mutex<State<T>>,
    /// Something changed for a thread that waits for a job.
    job: Condvar,
    /// Something changed for a caller that waits for a result or for the end.
    end: Condvar,
}

/// Threads that run jobs which come to a `T`. See the [module](self).
pub struct Threads<T> {
    shared: Arc<Shared<T>>,
}

impl<T: Send + 'static> Threads<T> {
    /// Starts the threads. When the operating system refuses some, the rest do
    /// the work, and [`Started`] says so.
    ///
    /// # Errors
    ///
    /// When it refuses all of them, or a limit is zero.
    pub fn start(name: &str, limits: Limits) -> Result<(Self, Started), Error> {
        Self::start_by(limits, |number, run| {
            thread::Builder::new()
                .name(format!("{name}-{number}"))
                .spawn(run)
                .map(drop)
        })
    }

    /// [`Self::start`], with `spawn` to start each thread.
    fn start_by(
        limits: Limits,
        mut spawn: impl FnMut(usize, Box<dyn FnOnce() + Send>) -> io::Result<()>,
    ) -> Result<(Self, Started), Error> {
        if limits.threads == 0 || limits.long == 0 || limits.waiting == 0 {
            return Err(Error::invalid(format!(
                "threads need limits of 1 or more, not {limits:?}"
            )));
        }
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                limits,
                threads: 0,
                last: 0,
                short: VecDeque::new(),
                long: VecDeque::new(),
                running: BTreeMap::new(),
                done: VecDeque::new(),
                closed: false,
            }),
            job: Condvar::new(),
            end: Condvar::new(),
        });
        let mut refused = Vec::new();
        for number in 1..=limits.threads {
            let mine = Arc::clone(&shared);
            if let Err(cause) = spawn(number, Box::new(move || mine.run())) {
                refused.push(cause.to_string());
            }
        }
        let started = Started {
            threads: limits.threads - refused.len(),
            refused,
        };
        if started.threads == 0 {
            return Err(Error::Threads(format!(
                "none of {} threads could be started: {}",
                limits.threads,
                started.refused.join("; ")
            )));
        }
        shared.state().threads = started.threads;
        // A thread that looked for a job before knew of no threads.
        shared.job.notify_all();
        Ok((Self { shared }, started))
    }

    /// Takes in a job. From its `deadline` on, its result is
    /// [`Failure::Overdue`].
    ///
    /// # Errors
    ///
    /// When it can't be taken in now. The job is dropped.
    pub fn submit(
        &self,
        length: Length,
        deadline: Option<Instant>,
        work: impl FnOnce(&Stop) -> Result<T, Error> + Send + 'static,
    ) -> Result<Ticket, Refused> {
        let mut state = self.shared.state();
        if state.closed {
            return Err(Refused::Closed);
        }
        if state.may_run(length) == 0 {
            return Err(Refused::Stuck);
        }
        if state.short.len() + state.long.len() + state.done.len() >= state.limits.waiting {
            return Err(Refused::Full);
        }
        state.last += 1;
        let ticket = Ticket(state.last);
        let job = Job {
            ticket,
            stop: Stop {
                asked: Arc::default(),
                deadline,
            },
            work: Box::new(work),
        };
        match length {
            Length::Short => state.short.push_back(job),
            Length::Long => state.long.push_back(job),
        }
        drop(state);
        self.shared.job.notify_one();
        Ok(ticket)
    }

    /// The next job to end, in the order in which they do. Waits up to `wait` for
    /// one, and is `None` when none ends by then or there are none.
    pub fn next(&self, wait: Duration) -> Option<Done<T>> {
        let until = Instant::now().checked_add(wait);
        let mut state = self.shared.state();
        loop {
            let now = Instant::now();
            self.shared.forget_overdue(&mut state, now);
            if let Some(done) = state.done.pop_front() {
                return Some(done);
            }
            if state.is_idle() || until.is_some_and(|until| now >= until) {
                return None;
            }
            // The first of the end of the wait and the next deadline.
            let wake = until.into_iter().chain(state.deadlines()).min();
            state = self.shared.wait_for_end(state, wake);
        }
    }

    /// Where a job is now.
    pub fn place(&self, ticket: Ticket) -> Place {
        self.shared.state().place(ticket)
    }

    /// Gives a job up, and says where it was. One that waits never starts. One that
    /// runs is asked to stop, and its result will be dropped.
    pub fn cancel(&self, ticket: Ticket) -> Place {
        let mut state = self.shared.state();
        // What it owns can take a while to free, so that is done without the lock.
        if let Some(job) = state.remove_waiting(ticket) {
            drop(state);
            drop(job);
            return Place::Waiting;
        }
        if let Some(at) = state.done.iter().position(|done| done.ticket == ticket) {
            let done = state.done.remove(at);
            drop(state);
            drop(done);
            return Place::Done;
        }
        match state.running.get_mut(&ticket) {
            Some(running) => {
                running.forget();
                self.shared.job.notify_all();
                Place::Running
            }
            None => Place::Unknown,
        }
    }

    /// Takes in no more jobs, drops those that wait and asks those that run to
    /// stop. It returns at once, so the caller can save its work before it waits
    /// for anything. What ended before stays to be taken with [`Self::next`].
    pub fn close(&self) {
        self.shared.close();
    }

    /// Closes, and waits up to `budget` for the jobs that run. Answers with how
    /// many still do. Those can change nothing here any more. Their threads end
    /// when they come back, or with the process.
    pub fn stop(&self, budget: Duration) -> usize {
        self.shared.close();
        let until = Instant::now().checked_add(budget);
        let mut state = self.shared.state();
        while !state.running.is_empty() && until.is_none_or(|until| Instant::now() < until) {
            state = self.shared.wait_for_end(state, until);
        }
        state.running.len()
    }
}

impl<T> Drop for Threads<T> {
    fn drop(&mut self) {
        self.shared.close();
    }
}

impl<T> Shared<T> {
    /// A panic can't leave the state half changed: the work of a job, which is all
    /// that can, runs without the lock.
    fn state(&self) -> MutexGuard<'_, State<T>> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wait_for_end<'a>(
        &self,
        state: MutexGuard<'a, State<T>>,
        until: Option<Instant>,
    ) -> MutexGuard<'a, State<T>> {
        match until {
            Some(until) => {
                let wait = until.saturating_duration_since(Instant::now());
                let waited = self.end.wait_timeout(state, wait);
                waited.unwrap_or_else(PoisonError::into_inner).0
            }
            None => self.end.wait(state).unwrap_or_else(PoisonError::into_inner),
        }
    }

    fn close(&self) {
        let mut state = self.state();
        state.closed = true;
        let dropped = (
            std::mem::take(&mut state.short),
            std::mem::take(&mut state.long),
        );
        state.running.values_mut().for_each(Running::forget);
        drop(state);
        self.job.notify_all();
        self.end.notify_all();
        drop(dropped);
    }

    /// What each thread does until the end.
    fn run(&self) {
        let mut state = self.state();
        loop {
            self.forget_overdue(&mut state, Instant::now());
            let Some((job, length)) = state.take_job() else {
                if state.closed {
                    return;
                }
                state = self.job.wait(state).unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            let Job { ticket, stop, work } = job;
            state.running.insert(
                ticket,
                Running {
                    length,
                    stop: stop.clone(),
                    forgotten: false,
                },
            );
            drop(state);

            // The work is spent, so nobody sees what a panic left half done in it.
            let result = catch_unwind(AssertUnwindSafe(|| work(&stop)))
                .map_err(|panic| Failure::Panic(panic_message(panic.as_ref()).to_string()))
                .and_then(|result| result.map_err(Failure::Error));

            state = self.state();
            // A job that is over its time but not forgotten yet is so now.
            self.forget_overdue(&mut state, Instant::now());
            let wanted = state
                .running
                .remove(&ticket)
                .is_some_and(|running| !running.forgotten);
            if wanted {
                state.done.push_back(Done { ticket, result });
            }
            self.end.notify_all();
        }
    }

    /// Gives up on the jobs whose time is up at `now`. That can make room for a long
    /// job that waits.
    fn forget_overdue(&self, state: &mut State<T>, now: Instant) {
        if state.forget_overdue(now) {
            self.job.notify_all();
        }
    }
}

impl<T> State<T> {
    /// How many jobs of this length may run at once. A thread that is held by a
    /// forgotten job doesn't count. One is kept from the long jobs, if there ever
    /// was one for the short ones alone.
    fn may_run(&self, length: Length) -> usize {
        let held = self.running.values().filter(|job| job.forgotten).count();
        let free = self.threads - held;
        match length {
            Length::Short => free,
            Length::Long => {
                let kept = usize::from(self.threads > self.limits.long);
                self.limits.long.min(free.saturating_sub(kept))
            }
        }
    }

    /// The next job for a thread. A long one goes first, for the limit on those
    /// leaves the other threads to the short ones.
    fn take_job(&mut self) -> Option<(Job<T>, Length)> {
        let running = self.running.values().filter(|job| !job.forgotten);
        let long = running.filter(|job| job.length == Length::Long).count();
        if long < self.may_run(Length::Long)
            && let Some(job) = self.long.pop_front()
        {
            return Some((job, Length::Long));
        }
        self.short.pop_front().map(|job| (job, Length::Short))
    }

    fn place(&self, ticket: Ticket) -> Place {
        if self.running.contains_key(&ticket) {
            Place::Running
        } else if self.done.iter().any(|done| done.ticket == ticket) {
            Place::Done
        } else if self.waiting().any(|job| job.ticket == ticket) {
            Place::Waiting
        } else {
            Place::Unknown
        }
    }

    fn remove_waiting(&mut self, ticket: Ticket) -> Option<Job<T>> {
        [&mut self.short, &mut self.long]
            .into_iter()
            .find_map(|jobs| {
                let at = jobs.iter().position(|job| job.ticket == ticket)?;
                jobs.remove(at)
            })
    }

    fn waiting(&self) -> impl Iterator<Item = &Job<T>> {
        self.short.iter().chain(&self.long)
    }

    fn is_idle(&self) -> bool {
        self.short.is_empty()
            && self.long.is_empty()
            && self.running.values().all(|job| job.forgotten)
    }

    /// The deadlines of the jobs that somebody waits for.
    fn deadlines(&self) -> impl Iterator<Item = Instant> {
        let waiting = self.waiting().map(|job| &job.stop);
        let running = self.running.values().filter(|job| !job.forgotten);
        waiting
            .chain(running.map(|job| &job.stop))
            .filter_map(|stop| stop.deadline)
    }

    /// Gives up on the jobs whose time is up at `now`. Answers whether there were any.
    fn forget_overdue(&mut self, now: Instant) -> bool {
        let is_over = |stop: &Stop| stop.deadline.is_some_and(|deadline| now >= deadline);
        let mut over = Vec::new();
        for waiting in [&mut self.short, &mut self.long] {
            waiting.retain(|job| {
                let late = is_over(&job.stop);
                if late {
                    over.push(job.ticket);
                }
                !late
            });
        }
        for (ticket, job) in &mut self.running {
            if !job.forgotten && is_over(&job.stop) {
                job.forget();
                over.push(*ticket);
            }
        }
        let is_any = !over.is_empty();
        over.sort_unstable();
        self.done.extend(over.into_iter().map(|ticket| Done {
            ticket,
            result: Err(Failure::Overdue),
        }));
        is_any
    }
}

impl Running {
    fn forget(&mut self) {
        self.forgotten = true;
        self.stop.asked.store(true, Ordering::Relaxed);
    }
}
