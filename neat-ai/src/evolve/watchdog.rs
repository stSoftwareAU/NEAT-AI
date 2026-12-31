//! The last resort against a run that never ends.
//!
//! A run looks at the clock between the things that it does. One that is stuck in a
//! call it cannot get out of, to a graphics driver for example, never does. The process
//! ends then: what the run saved is safe, and whoever started it can start it again.

use std::io::Write;
use std::sync::mpsc::channel;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{Builder, JoinHandle};
use std::time::{Duration, Instant};

use crate::budget::Deadlines;
use crate::discovery::search::now;
use crate::error::Error;

/// How long a run may take to end once its time is up.
pub(super) const MARGIN: Duration = Duration::from_mins(5);

/// What a run is doing, for whoever looks at it from another thread.
#[derive(Debug)]
pub(super) struct Whereabouts {
    here: Mutex<Here>,
    changed: Condvar,
}

#[derive(Debug)]
struct Here {
    phase: &'static str,
    since: Instant,
    /// How many generations are complete, and when the first one was.
    completed: u32,
    first_completed: f64,
    is_over: bool,
}

impl Default for Whereabouts {
    fn default() -> Self {
        Self {
            here: Mutex::new(Here {
                phase: "start",
                since: Instant::now(),
                completed: 0,
                first_completed: 0.0,
                is_over: false,
            }),
            changed: Condvar::new(),
        }
    }
}

impl Whereabouts {
    fn here(&self) -> MutexGuard<'_, Here> {
        self.here.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The run now does something else.
    pub(super) fn at(&self, phase: &'static str) {
        let mut here = self.here();
        here.phase = phase;
        here.since = Instant::now();
    }

    /// What the run is doing.
    pub(super) fn phase(&self) -> &'static str {
        self.here().phase
    }

    /// So many generations are complete.
    pub(super) fn completed(&self, generations: u32) {
        let mut here = self.here();
        if here.completed == 0 {
            here.first_completed = now();
        }
        here.completed = generations;
        self.changed.notify_all();
    }

    fn over(&self) {
        self.here().is_over = true;
        self.changed.notify_all();
    }
}

/// Watches a run until it is dropped.
#[derive(Debug)]
pub(super) struct Watchdog {
    run: Arc<Whereabouts>,
    thread: Option<JoinHandle<()>>,
}

impl Watchdog {
    /// Watches a `run` that began at `start`. It calls `end`, with what to say, when the
    /// run still goes on so long after its last deadline as `margin` says.
    pub(super) fn start(
        run: &Arc<Whereabouts>,
        start: f64,
        deadlines: Deadlines,
        margin: Duration,
        end: impl FnOnce(&str) + Send + 'static,
    ) -> Result<Self, Error> {
        let watched = Arc::clone(run);
        let thread = Builder::new()
            .name("neat-watchdog".to_owned())
            .spawn(move || {
                if let Some(line) = watch(&watched, start, deadlines, margin) {
                    end(&line);
                }
            })
            .map_err(|cause| Error::Threads(format!("cannot watch the run: {cause}")))?;
        Ok(Self {
            run: Arc::clone(run),
            thread: Some(thread),
        })
    }
}

impl Drop for Watchdog {
    fn drop(&mut self) {
        self.run.over();
        if let Some(thread) = self.thread.take() {
            // It can only have panicked while it ended the process.
            let _ = thread.join();
        }
    }
}

/// Waits until the run is over, or has to be ended. Says why it has to be.
fn watch(run: &Whereabouts, start: f64, ends: Deadlines, margin: Duration) -> Option<String> {
    let mut here = run.here();
    loop {
        if here.is_over {
            return None;
        }
        // A first generation may take longer than the whole run was to take.
        let bound = if here.completed == 0 {
            ends.first_generation
        } else {
            ends.hard.max(here.first_completed)
        };
        let bound = bound + margin.as_secs_f64() * 1000.0;
        let left = bound - now();
        if left <= 0.0 {
            return Some(last_words(&here, ((bound - start) / 1000.0).round()));
        }
        // The clock may be set to another time while it waits.
        let wait = Duration::from_secs_f64((left / 1000.0).min(60.0));
        let waited = run.changed.wait_timeout(here, wait);
        (here, _) = waited.unwrap_or_else(PoisonError::into_inner);
    }
}

fn last_words(here: &Here, seconds: f64) -> String {
    let phase = format!(
        "phase={} for {}s",
        here.phase,
        here.since.elapsed().as_secs()
    );
    if here.completed == 0 {
        format!(
            "[Neat] First generation wedged after {seconds}s (the run did not end at the \
             first-generation bound; watchdog killing the process) — first-generation-wedged; \
             {phase}"
        )
    } else {
        format!(
            "[Neat] Run wedged after {seconds}s at generation {} (the run did not end at the hard \
             cap; watchdog killing the process); {phase}",
            here.completed
        )
    }
}

/// Writes `line` to the standard error and ends this process at once.
///
/// It ends as from `SIGKILL`, so with the code 137 in a shell. Nothing that a stuck
/// thread holds can get in the way of that.
pub(super) fn end_process(line: &str) {
    let line = line.to_owned();
    let (tell, told) = channel();
    let write = move || {
        let mut out = std::io::stderr().lock();
        let _ = writeln!(out, "{line}").and_then(|()| out.flush());
        let _ = tell.send(());
    };
    if Builder::new().spawn(write).is_ok() {
        let _ = told.recv_timeout(Duration::from_secs(1));
    }
    #[cfg(unix)]
    {
        unsafe extern "C" {
            fn kill(process: i32, signal: i32) -> i32;
        }
        const SIGKILL: i32 = 9;
        // SAFETY: `kill` takes two numbers and touches no memory of this process.
        unsafe { kill(std::process::id().cast_signed(), SIGKILL) };
    }
    std::process::abort();
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::Receiver;

    use super::*;

    const MOMENT: Duration = Duration::from_millis(50);
    const LONG: Duration = Duration::from_secs(30);

    fn watched(first: f64, hard: f64) -> (Arc<Whereabouts>, Watchdog, Receiver<String>) {
        let run = Arc::new(Whereabouts::default());
        let start = now() - 90_000.0;
        let deadlines = Deadlines {
            end: start,
            overrun: start,
            hard: now() + hard,
            first_generation: now() + first,
        };
        let (tell, told) = channel();
        let end = move |line: &str| tell.send(line.to_owned()).unwrap();
        let watchdog = Watchdog::start(&run, start, deadlines, MOMENT, end).unwrap();
        (run, watchdog, told)
    }

    #[test]
    fn a_first_generation_that_never_ends_is_ended() {
        let (run, _watchdog, told) = watched(10.0, 60_000.0);
        run.at("fitness");
        assert_eq!(
            told.recv_timeout(LONG).unwrap(),
            "[Neat] First generation wedged after 90s (the run did not end at the \
             first-generation bound; watchdog killing the process) — first-generation-wedged; \
             phase=fitness for 0s"
        );
    }

    #[test]
    fn a_later_generation_has_the_deadline_of_the_run() {
        let (run, _watchdog, told) = watched(60_000.0, 10.0);
        run.at("breeding");
        run.completed(1);
        run.completed(2);
        let line = told.recv_timeout(LONG).unwrap();
        assert!(
            line.starts_with("[Neat] Run wedged after 90s at generation 2 "),
            "{line}"
        );
        assert!(line.ends_with("; phase=breeding for 0s"), "{line}");
    }

    #[test]
    fn a_long_first_generation_leaves_time_to_end() {
        let (run, watchdog, told) = watched(60_000.0, -80_000.0);
        run.completed(1);
        assert!(told.recv_timeout(MOMENT / 5).is_err());
        drop(watchdog);
        assert!(told.recv().is_err(), "nothing was said");
    }

    #[test]
    fn a_run_that_ends_is_left_alone() {
        let (_, watchdog, told) = watched(60_000.0, 60_000.0);
        drop(watchdog);
        assert!(told.recv().is_err());
    }
}
