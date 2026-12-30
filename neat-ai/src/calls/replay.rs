//! The call that tries again what helped before.

use std::sync::Arc;

use neat_core::JsonValue;

use super::cycle::scorer;
use super::search::control;
use super::{Answer, Request};
use crate::discovery::replay::Replay;

/// Makes the changes in the success cache again, on one creature, and scores
/// what comes out. Those that no longer help leave the cache.
///
/// `run` is the caller's name for it, and `discovery.look` has what it logs. A
/// `stop` there ends it early, which is no error: the answer has `timedOut`, as
/// after the `deadline`. That is a time in milliseconds since 1970.
pub(super) fn replay(request: &Request) -> Answer {
    let control = control(request.text("run")?);
    let deadline = match request.optional("deadline") {
        Some(_) => Some(request.number("deadline")?),
        None => None,
    };
    let replay = Replay {
        creature: Arc::new(request.creature()?),
        id: request.text("id")?.to_string(),
        cache: request.path("successCache")?.to_path_buf(),
        threads: request.count("threads")?,
        cost_of_growth: request.number("costOfGrowth")?,
        most: request.count("most")?,
        verify: request.truthy("verify"),
        rescore: request.truthy("rescore"),
        deadline,
        seed: request.seed(),
    };
    let scorer = scorer(request.text("costName")?, request.path("data")?, request)?;
    let outcome = replay.run(&scorer, &control)?;
    Ok(vec![(
        "outcome",
        JsonValue::Object(outcome.answer(&replay)?),
    )])
}
