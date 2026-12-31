//! The generations of an evolution run.

mod approach;
mod breed;
pub mod corpus;
pub mod events;
mod evolution;
pub mod fitness;
mod generation;
mod heavy;
pub mod judge;
mod lanes;
pub mod member;
mod mutate;
pub mod plateau;
mod play;
pub mod program;
pub mod racing;
#[cfg(test)]
pub(crate) mod recorded;
pub mod regressions;
mod report;
mod results;
mod run;
mod score;
pub mod scorer_program;
mod state;
pub mod statistics;
mod stock;
mod tune;
mod unique;
mod watchdog;

pub use crate::colour::Colours;
pub(crate) use evolution::cost;
pub use evolution::{Ended, Evolution, Failure, Setup, evolve, training_refusal};
pub use judge::{Ask, Judge, Verdict};
pub use mutate::Operators;
pub use run::{Cut, Outcome};

/// Enough of an `id` to tell it from others: its last eight characters.
fn last_eight(id: &str) -> &str {
    id.get(id.len().saturating_sub(8)..).unwrap_or(id)
}

/// Enough of a `uuid` to tell it from others: its first eight characters.
fn first_eight(uuid: &str) -> &str {
    uuid.get(..8).unwrap_or(uuid)
}
