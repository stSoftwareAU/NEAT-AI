//! What can go wrong, in the terms a caller has to act on.

use std::fmt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};

use crate::ffi::panic_message;

/// What is wrong with an option.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// NEAT-AI no longer has it.
    Removed,
    /// It is not a number, or not a finite one.
    NotFinite,
    /// It is of the wrong kind, such as a list where a number belongs.
    InvalidType,
    /// It has to be a whole number.
    NotInteger,
    /// It is too large, too small or not one of the choices.
    OutOfRange,
    /// It does not go with another option.
    CrossField,
    /// Anything else.
    Other,
}

impl Refusal {
    /// The reason as the TypeScript package gives it to its callers.
    pub const fn code(self) -> &'static str {
        match self {
            Self::Removed => "REMOVED_OPTION",
            Self::NotFinite => "NOT_FINITE",
            Self::InvalidType => "INVALID_TYPE",
            Self::NotInteger => "NOT_INTEGER",
            Self::OutOfRange => "OUT_OF_RANGE",
            Self::CrossField => "CROSS_FIELD_VALIDATION",
            Self::Other => "OTHER",
        }
    }
}

/// What is wrong with the training data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataFault {
    /// The folder is not there.
    NoFolder,
    /// The folder holds no training data.
    NoFiles,
    /// A file in the folder went away.
    FileGone,
    /// A file is not what it should be.
    Damaged,
}

impl DataFault {
    /// The fault as the TypeScript package gives it to its callers.
    pub const fn code(self) -> &'static str {
        match self {
            Self::NoFolder => "DIRECTORY_MISSING",
            Self::NoFiles => "NO_DATA_FILES",
            Self::FileGone => "FILE_MISSING",
            Self::Damaged => "CORRUPT_DATA",
        }
    }
}

/// What went wrong with the scorer that is a program of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScorerFault {
    /// It did not start, did not end in time or ended with a failure.
    Failed,
    /// Its answer cannot be used.
    Answer,
}

impl ScorerFault {
    /// The fault as the TypeScript package gives it to its callers.
    pub const fn code(self) -> &'static str {
        match self {
            Self::Failed => "EXEC_FAILURE",
            Self::Answer => "INVALID_OUTPUT",
        }
    }
}

/// Why a call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The caller asked for something that makes no sense, such as a candidate
    /// that lacks the detail its change type needs.
    Invalid(String),
    /// An option of an evolution run cannot be used.
    Option {
        /// What is wrong with it.
        why: Refusal,
        /// The same for a person to read, with the option's name and value.
        message: String,
    },
    /// A file or folder on disk could not be used. A cache file that is simply
    /// not there is never this: that is a miss.
    File {
        /// The file or folder.
        path: PathBuf,
        /// What was being done to it, and what stopped it.
        cause: String,
    },
    /// NEAT-AI-Discovery could not carry out an analysis, and says why.
    Analysis(String),
    /// NEAT-AI-Backpropagation could not train a creature, and says why.
    Training(String),
    /// The operating system gave no thread to work on.
    Threads(String),
    /// The training data cannot be used.
    Data {
        /// What is wrong with it.
        why: DataFault,
        /// The file or folder with the data.
        path: PathBuf,
        /// The same as `why` for a person to read.
        message: String,
    },
    /// The scorer that is a program of its own could not score the creatures.
    Scorer {
        /// What went wrong.
        why: ScorerFault,
        /// The same for a person to read.
        message: String,
        /// The code that the program ended with, if it did.
        exit_code: Option<i32>,
        /// What the program had to say about it.
        complaint: String,
    },
}

impl Error {
    /// An [`Error::Invalid`] that says `reason`.
    pub fn invalid(reason: impl Into<String>) -> Self {
        Self::Invalid(reason.into())
    }

    /// An [`Error::Option`] that says `message`.
    pub fn option(why: Refusal, message: impl Into<String>) -> Self {
        Self::Option {
            why,
            message: message.into(),
        }
    }

    /// What `work` answers. A panic in it becomes an [`Error::Analysis`], for
    /// work whose failure must not take down what goes on around it.
    pub(crate) fn instead_of_panic<T>(work: impl FnOnce() -> Result<T, Self>) -> Result<T, Self> {
        // `work` is spent, so nobody sees what a panic left half done in it.
        catch_unwind(AssertUnwindSafe(work))
            .unwrap_or_else(|panic| Err(Self::Analysis(panic_message(panic.as_ref()).to_string())))
    }

    /// An [`Error::File`] about `path`, stopped by `cause` while `doing`.
    pub fn file(path: &Path, doing: &str, cause: impl fmt::Display) -> Self {
        Self::File {
            path: path.to_path_buf(),
            cause: format!("{doing}: {cause}"),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(reason)
            | Self::Analysis(reason)
            | Self::Training(reason)
            | Self::Threads(reason) => f.write_str(reason),
            Self::Option { message, .. }
            | Self::Data { message, .. }
            | Self::Scorer { message, .. } => f.write_str(message),
            Self::File { path, cause } => write!(f, "'{}': {cause}", path.display()),
        }
    }
}

impl std::error::Error for Error {}
