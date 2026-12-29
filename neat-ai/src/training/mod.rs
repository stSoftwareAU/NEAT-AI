//! The decisions around one training run. The trainer itself is
//! NEAT-AI-Backpropagation, which the caller loads and runs.
//!
//! Nothing here reads the time: each step that needs it is given `now`, in
//! milliseconds since the Unix epoch.

pub mod dataset;
pub mod finalisation;
pub mod outcome;
pub mod refusal;
pub mod request;
pub mod settings;
pub mod trace;
