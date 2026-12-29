//! What a search has to say while it runs.

use std::sync::{Mutex, PoisonError};

use crate::discovery::log::{Level, Log};

/// The lines that nobody has read yet. The search writes them, and another
/// thread may take them at any time.
#[derive(Debug, Default)]
pub(in crate::discovery) struct Journal(Mutex<Log>);

impl Journal {
    /// The lines since the last call, in order.
    pub(super) fn take(&self) -> Log {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }

    pub(in crate::discovery) fn say(&self, level: Level, text: impl Into<String>) {
        let mut log = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        log.say(level, text);
    }
}
