//! Making the candidates of a discovery: creatures with one change, or several
//! changes together, that are then tried on the data.
//!
//! A neuron is always named by its UUID. A proposal that a creature cannot take
//! is left out, with a line in the log, and never stops the others.

mod behaviour_guard;
mod candidates;
mod combined;
mod coordinated;
mod describe;
mod fields;
mod growth;
mod issues;
mod limits;
mod removal;
mod replay;
mod successes;
mod transplant;
mod workshop;

pub use describe::short_id;
pub use limits::LIMIT;
pub use removal::Reason;
pub use replay::is_already_applied;
pub use successes::{Success, prune_successes};
pub(crate) use workshop::in_workshop;
pub use workshop::{Built, Workshop};
