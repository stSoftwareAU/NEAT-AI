//! Waiting for a step, and what becomes of one that does not end in time.

use std::panic::resume_unwind;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread::{self, JoinHandle, sleep};
use std::time::{Duration, Instant};

/// How long to wait before another look at what goes on meanwhile.
const LOOK: Duration = Duration::from_secs(1);

/// The longest that anybody waits for a step, in milliseconds.
const DAY: f64 = 86_400_000.0;

/// A step that may have been left behind.
#[derive(Debug, PartialEq)]
pub(super) enum Timed<T> {
    /// It ended in time, with this.
    Done(T),
    /// It is still running, and nobody waits for it any more.
    LeftBehind,
}

/// The steps that nobody waits for any more. They may still use the folder of
/// the search.
#[derive(Debug, Default)]
pub(super) struct LeftBehind(Vec<JoinHandle<()>>);

impl LeftBehind {
    /// Runs `step` on a thread of its own, and waits `patience` milliseconds for
    /// it. Calls `meanwhile` every now and then.
    pub(super) fn wait_for<T: Send + 'static>(
        &mut self,
        patience: f64,
        step: impl FnOnce() -> T + Send + 'static,
        mut meanwhile: impl FnMut(),
    ) -> Timed<T> {
        let patience = Duration::from_secs_f64(patience.clamp(0.0, DAY) / 1000.0);
        let until = Instant::now() + patience;
        let (done, result) = channel();
        let thread = thread::spawn(move || {
            // Nobody listens any more when the step was left behind.
            let _ = done.send(step());
        });
        loop {
            let left = until.saturating_duration_since(Instant::now());
            match result.recv_timeout(left.min(LOOK)) {
                Ok(result) => return Timed::Done(result),
                Err(RecvTimeoutError::Timeout) if left <= LOOK => {
                    self.0.push(thread);
                    return Timed::LeftBehind;
                }
                Err(RecvTimeoutError::Timeout) => meanwhile(),
                Err(RecvTimeoutError::Disconnected) => match thread.join() {
                    Err(panic) => resume_unwind(panic),
                    Ok(()) => unreachable!("a step that ends in peace sends its result"),
                },
            }
        }
    }

    /// Whether all of them end within `grace`.
    pub(super) fn end_within(&self, grace: Duration) -> bool {
        let until = Instant::now() + grace;
        while self.0.iter().any(|step| !step.is_finished()) {
            if Instant::now() >= until {
                return false;
            }
            sleep(Duration::from_millis(10));
        }
        true
    }

    /// Does `rest` once all of them have ended, without holding anybody up.
    pub(super) fn afterwards(self, rest: impl FnOnce() + Send + 'static) -> JoinHandle<()> {
        thread::spawn(move || {
            for step in self.0 {
                // How it ended is of no use to anyone now.
                let _ = step.join();
            }
            rest();
        })
    }
}

#[cfg(test)]
mod tests {
    use std::panic::{AssertUnwindSafe, catch_unwind};
    use std::sync::mpsc::channel;
    use std::time::Duration;

    use super::{LeftBehind, Timed};

    #[test]
    fn a_step_that_ends_in_time_gives_its_result() {
        let mut steps = LeftBehind::default();
        assert_eq!(steps.wait_for(60_000.0, || 3, || {}), Timed::Done(3));
        assert!(steps.end_within(Duration::ZERO));
    }

    #[test]
    fn the_rest_waits_for_a_step_that_was_left_behind() {
        let (end, ends) = channel::<()>();
        let (say, said) = channel();
        let mut steps = LeftBehind::default();
        let step = {
            let say = say.clone();
            move || {
                ends.recv().unwrap();
                say.send("step").unwrap();
            }
        };
        assert_eq!(steps.wait_for(20.0, step, || {}), Timed::LeftBehind);
        assert!(!steps.end_within(Duration::from_millis(20)));

        let rest = steps.afterwards(move || say.send("rest").unwrap());
        assert!(
            said.try_recv().is_err(),
            "nothing may happen before the end"
        );
        end.send(()).unwrap();
        rest.join().unwrap();
        assert_eq!(said.iter().collect::<Vec<_>>(), ["step", "rest"]);
    }

    #[test]
    fn a_long_step_is_looked_after_meanwhile() {
        let mut steps = LeftBehind::default();
        let mut looks = 0;
        let endless = || {
            loop {
                std::thread::park();
            }
        };
        let went: Timed<()> = steps.wait_for(1500.0, endless, || looks += 1);
        assert_eq!((went, looks), (Timed::LeftBehind, 1));
    }

    #[test]
    fn a_step_that_panics_is_not_taken_for_a_slow_one() {
        let mut steps = LeftBehind::default();
        let step = || -> u8 { panic!("broken") };
        let went = catch_unwind(AssertUnwindSafe(|| steps.wait_for(60_000.0, step, || {})));
        assert_eq!(went.unwrap_err().downcast_ref(), Some(&"broken"));
    }
}
