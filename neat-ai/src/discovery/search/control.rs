//! What the outside may see of a search, and do to it, while it runs.

use std::sync::{Mutex, OnceLock, PoisonError};
use std::thread::JoinHandle;

use super::journal::Journal;
use super::memory::{self, Limits, Usage};
use crate::Error;
use crate::discovery::log::{Level, Log};

/// The line to a search that runs on another thread.
#[derive(Debug, Default)]
pub struct Control {
    pub(crate) journal: Journal,
    usage: Mutex<Usage>,
    stopped: OnceLock<String>,
    progress: Mutex<Option<(usize, usize)>>,
    remains: Mutex<Option<Remains>>,
}

/// What still runs after the search has answered.
#[derive(Debug)]
struct Remains {
    /// Ends when nothing is left.
    end: JoinHandle<()>,
    limits: Limits,
    /// Whether it was told to stop, because memory is short.
    cancelled: bool,
}

impl Control {
    /// What the search said since the last call.
    pub fn take_log(&self) -> Log {
        self.journal.take()
    }

    /// How much is done and how much there is to do, when that changed since the
    /// last call.
    pub fn take_progress(&self) -> Option<(usize, usize)> {
        let mut progress = self.progress.lock().unwrap_or_else(PoisonError::into_inner);
        progress.take()
    }

    pub(crate) fn report_progress(&self, progress: (usize, usize)) {
        *self.progress.lock().unwrap_or_else(PoisonError::into_inner) = Some(progress);
    }

    /// Tells the search what the process holds now. It goes by the last it was
    /// told, and stops when that is too much. Until it is told, memory is no
    /// reason to stop.
    pub fn report(&self, usage: Usage) {
        *self.usage.lock().unwrap_or_else(PoisonError::into_inner) = usage;
    }

    /// Ends the search with an error that gives this `reason`. What is running
    /// now still runs to its end, but nothing else starts.
    pub fn stop(&self, reason: impl Into<String>) {
        // The first reason stands.
        let _ = self.stopped.set(reason.into());
    }

    /// Adds a line to the log.
    pub(crate) fn say(&self, text: impl Into<String>) {
        self.journal.say(Level::Info, text);
    }

    /// Whether a step still runs that the search has given up. It is told to
    /// stop when the process holds more than it may, as it was before.
    pub fn is_still_running(&self) -> bool {
        let mut remains = self.remains.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(left) = remains.as_mut().filter(|left| !left.end.is_finished()) else {
            return false;
        };
        left.cancelled =
            left.cancelled || memory::relieve(&left.limits, self.usage(), &self.journal);
        true
    }

    /// Looks after what still runs until `end` does.
    pub(crate) fn look_after(&self, end: JoinHandle<()>, limits: Limits) {
        *self.remains.lock().unwrap_or_else(PoisonError::into_inner) = Some(Remains {
            end,
            limits,
            cancelled: false,
        });
    }

    pub(super) fn usage(&self) -> Usage {
        *self.usage.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.stopped.get().is_some()
    }

    /// Fails once the search was told to stop.
    pub(crate) fn go_on(&self) -> Result<(), Error> {
        match self.stopped.get() {
            Some(reason) => Err(Error::Analysis(reason.clone())),
            None => Ok(()),
        }
    }
}
