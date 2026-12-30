//! The call that measures one creature on the training data.

use super::cycle::scorer;
use super::design::score;
use super::{Answer, Request};
use crate::Error;
use crate::discovery::scoring::Evaluate;

/// The mean `error` of the creature over the records in the folder `data`, with the
/// cost function `costName`. It is text, for JSON has no word for one that is not
/// finite.
pub(super) fn error(request: &Request, go_on: &dyn Fn() -> bool) -> Answer {
    let creature = request.creature()?;
    let scorer = scorer(request.text("costName")?, request.path("data")?, request)?;
    let error = scorer.error(&creature, &mut || go_on())?;
    let error = error.ok_or_else(|| Error::Analysis("the scoring was stopped".to_string()))?;
    Ok(vec![("error", score(error))])
}

#[cfg(test)]
mod tests;
