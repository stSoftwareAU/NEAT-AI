//! The generations of an evolution run.

mod approach;
pub mod corpus;
pub mod events;
pub mod fitness;
pub mod member;
mod mutate;
pub mod plateau;
pub mod racing;
pub mod regressions;
pub mod scorer_program;
pub mod statistics;

pub use mutate::Operators;

/// Enough of an `id` to tell it from others: its last eight characters.
fn last_eight(id: &str) -> &str {
    id.get(id.len().saturating_sub(8)..).unwrap_or(id)
}

/// Enough of a `uuid` to tell it from others: its first eight characters.
fn first_eight(uuid: &str) -> &str {
    uuid.get(..8).unwrap_or(uuid)
}
