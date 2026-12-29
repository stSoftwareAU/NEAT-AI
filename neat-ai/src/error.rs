//! What can go wrong, in the terms a caller has to act on.

use std::fmt;
use std::path::{Path, PathBuf};

/// Why a call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The caller asked for something that makes no sense, such as a candidate
    /// that lacks the detail its change type needs.
    Invalid(String),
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
}

impl Error {
    /// An [`Error::Invalid`] that says `reason`.
    pub fn invalid(reason: impl Into<String>) -> Self {
        Self::Invalid(reason.into())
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
            Self::Invalid(reason) | Self::Analysis(reason) => f.write_str(reason),
            Self::File { path, cause } => write!(f, "'{}': {cause}", path.display()),
        }
    }
}

impl std::error::Error for Error {}
