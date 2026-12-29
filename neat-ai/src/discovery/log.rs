//! What discovery has to say, for the caller to write to its own log.

/// How much a [`Line`] matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Detail for whoever is looking into a problem.
    Debug,
    /// What happened, as planned.
    Info,
    /// A proposal that was dropped, or had to be repaired.
    Warn,
    /// Something that should never happen.
    Error,
}

impl Level {
    /// The name of the logger's method for this level.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

/// One line for the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    /// How much it matters.
    pub level: Level,
    /// What it says.
    pub text: String,
}

/// The lines so far, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Log {
    /// What was said.
    pub lines: Vec<Line>,
}

impl Log {
    pub(crate) fn say(&mut self, level: Level, text: impl Into<String>) {
        let text = text.into();
        self.lines.push(Line { level, text });
    }

    pub(crate) fn info(&mut self, text: impl Into<String>) {
        self.say(Level::Info, text);
    }

    pub(crate) fn warn(&mut self, text: impl Into<String>) {
        self.say(Level::Warn, text);
    }
}
