//! One training run, and the decisions around it. The trainer itself is
//! NEAT-AI-Backpropagation.
//!
//! Nothing here reads the time: each step that needs it is given `now`, in
//! milliseconds since the Unix epoch.

pub mod dataset;
pub mod finalisation;
pub mod finish;
pub mod library;
pub mod outcome;
pub mod refusal;
pub mod request;
pub mod run;
pub mod settings;
pub mod smaller;
pub mod trace;

// Core owns the shared tag arithmetic; native callers and the FFI use it alike.
pub use neat_core::{NewbornGraceAgeing, age_newborn_grace, newborn_grace_remaining};
