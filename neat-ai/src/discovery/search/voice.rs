//! How a search words what it writes to the log.

use std::fmt::Display;

use super::journal::Journal;
use crate::discovery::log::{Level, Log};

/// Writes to the log for the search called `id`.
#[derive(Debug, Clone, Copy)]
pub(super) struct Voice<'a> {
    pub(super) journal: &'a Journal,
    pub(super) id: &'a str,
    /// Whether to log what goes to plan.
    pub(super) verbose: bool,
}

impl Voice<'_> {
    /// Says how the search as a whole goes.
    pub(super) fn progress(&self, text: impl Display) {
        if self.verbose {
            let text = format!("Discovery {} {text}", self.id);
            self.journal.say(Level::Info, text);
        }
    }

    /// Says something about one step.
    pub(super) fn step(&self, level: Level, text: impl Display) {
        self.journal
            .say(level, format!("[Discovery {}] {text}", self.id));
    }

    /// Says something about one step to whoever wants to know everything.
    pub(super) fn detail(&self, level: Level, text: impl Display) {
        if self.verbose {
            self.step(level, text);
        }
    }

    /// Passes on what a step had to say. Errors always count.
    pub(super) fn relay(&self, log: Log) {
        for line in log.lines {
            if self.verbose || line.level == Level::Error {
                self.step(line.level, line.text);
            }
        }
    }
}
