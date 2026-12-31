//! Fine-tuning: small changes to the biases and weights of the fittest creature,
//! in the direction that made it better than another one.
//!
//! - [`Tuner`] makes candidates from the fittest and one other creature.
//! - [`Generation`] chooses the other creatures that a whole generation's
//!   candidates come from.
//! - [`Outcomes`] says how many candidates the next generation is worth.

mod coordination;
mod generation;
mod outcomes;
mod pairing;
mod retry;
mod step;
#[cfg(test)]
mod tests;
mod tuner;

pub use generation::{Generation, Member, Partner, Peers, Remembering};
pub use outcomes::{Outcomes, Share};
pub use step::StepSize;
pub use tuner::{Scored, Tuner};
