//! Waiting for a step, and what becomes of one that does not end in time.

use std::sync::mpsc::{RecvTimeoutError, channel};
use std::thread::{self, JoinHandle, sleep};
use std::time::{Duration, Instant};

use crate::Error;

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
    /// it. Calls `meanwhile` every now and then. A step that panics has failed.
    pub(super) fn wait_for<T: Send + 'static>(
        &mut self,
        patience: f64,
        step: impl FnOnce() -> Result<T, Error> + Send + 'static,
        mut meanwhile: impl FnMut(),
    ) -> Timed<Result<T, Error>> {
        let patience = Duration::from_secs_f64(patience.clamp(0.0, DAY) / 1000.0);
        let until = Instant::now() + patience;
        let (done, result) = channel();
        let thread = thread::spawn(move || {
            // Nobody listens any more when the step was left behind.
            let _ = done.send(Error::instead_of_panic(step));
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
                Err(RecvTimeoutError::Disconnected) => {
                    unreachable!("a step sends its result, whatever becomes of it")
                }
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
    use std::sync::mpsc::channel;
    use std::time::Duration;

    use super::{LeftBehind, Timed};
    use crate::Error;

    #[test]
    fn a_step_that_ends_in_time_gives_its_result() {
        let mut steps = LeftBehind::default();
        assert_eq!(
            steps.wait_for(60_000.0, || Ok(3), || {}),
            Timed::Done(Ok(3))
        );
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
                Ok(())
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
        let went: Timed<Result<(), _>> = steps.wait_for(1500.0, endless, || looks += 1);
        assert_eq!((went, looks), (Timed::LeftBehind, 1));
    }

    #[test]
    fn a_step_that_panics_has_failed_at_once() {
        let mut steps = LeftBehind::default();
        let step = || -> Result<u8, Error> { panic!("broken") };
        let went = steps.wait_for(60_000.0, step, || {});
        assert_eq!(
            went,
            Timed::Done(Err(Error::Analysis("broken".to_string())))
        );
        assert!(
            steps.end_within(Duration::ZERO),
            "nobody has to wait for it"
        );
    }
}
