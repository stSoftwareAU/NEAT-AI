//! The calls about what an evolution run may spend.
//!
//! The caller writes 0 for a point in time that is not set, and gets 0 for one.

use neat_core::JsonValue;

use super::{Answer, Request};
use crate::Error;
use crate::budget::{Allowance, Deadlines, Generation, is_overdue, is_worth_training};

/// When a run that began at `start` has to stop, if it has `minutes`: its `end`, the
/// `overrun` after which no generation starts, the `hard` deadline and that of the
/// `firstGeneration`.
pub(super) fn deadlines(request: &Request) -> Answer {
    let start = request.number("start")?;
    let [minutes, factor] = ["minutes", "factor"].map(|name| number(request, name));
    let deadlines = Deadlines::of(start, minutes, factor);
    let point = |read: fn(Deadlines) -> f64| JsonValue::Number(deadlines.map_or(0.0, read));
    Ok(vec![
        ("end", point(|deadlines| deadlines.end)),
        ("overrun", point(|deadlines| deadlines.overrun)),
        ("hard", point(|deadlines| deadlines.hard)),
        (
            "firstGeneration",
            point(|deadlines| deadlines.first_generation),
        ),
    ])
}

/// The `minutes` that the run has left at `now` when it ends at `end`: 0 when it has no
/// end, and -1 when nothing is left.
pub(super) fn left(request: &Request) -> Answer {
    let left = Allowance::left(request.number("now")?, point(request, "end"));
    Ok(minutes(left))
}

/// The `minutes` for one training task, of those that the run has left and a `cap`.
pub(super) fn cap(request: &Request) -> Answer {
    Ok(minutes(allowance(request).at_most(number(request, "cap"))))
}

/// When a training task that starts at `now` and may take `minutes` has to stop, at
/// `end` or `hard` at the latest. Answers with the `deadline`, and whether the time
/// until then is `enough`.
pub(super) fn train(request: &Request) -> Answer {
    let now = request.number("now")?;
    let limits = ["end", "hard"].map(|name| point(request, name));
    let allowance = allowance(request);
    let deadline = allowance.deadline(now, limits.into_iter().flatten());
    let enough = allowance != Allowance::Spent && is_worth_training(now, deadline);
    Ok(vec![
        ("deadline", JsonValue::Number(deadline.unwrap_or(0.0))),
        ("enough", JsonValue::Bool(enough)),
    ])
}

/// Answers for each of the `deadlines` whether its task is `overdue`, which is past it
/// by more than the `grace`. A deadline that is null never comes.
pub(super) fn overdue(request: &Request) -> Answer {
    let (now, grace) = (request.number("now")?, request.number("grace")?);
    let overdue = request.array("deadlines")?.iter().map(|deadline| {
        let deadline = deadline.as_number().filter(|&deadline| deadline > 0.0);
        JsonValue::Bool(is_overdue(now, deadline, grace))
    });
    Ok(vec![("overdue", JsonValue::Array(overdue.collect()))])
}

/// Answers with how many creatures of each kind stay in a generation of at most
/// `most`.
pub(super) fn generation(request: &Request) -> Answer {
    let most = request.optional("most").and_then(JsonValue::as_number);
    let most = most.ok_or_else(|| Error::invalid("the budget of a generation must be finite"))?;
    let kept = Generation {
        elitists: request.count("elitists")?,
        trained: request.count("trained")?,
        fine_tuned: request.count("fineTuned")?,
        bred: request.count("bred")?,
        dna: request.count("dna")?,
    }
    .within(most as usize);
    let kept = [
        ("elitists", kept.elitists),
        ("trained", kept.trained),
        ("fineTuned", kept.fine_tuned),
        ("bred", kept.bred),
        ("dna", kept.dna),
    ];
    let kept = kept.map(|(kind, count)| (kind, JsonValue::Number(count as f64)));
    Ok(kept.into())
}

/// The number `name`, or 0 when there is none.
fn number(request: &Request, name: &str) -> f64 {
    let number = request.optional(name).and_then(JsonValue::as_number);
    number.unwrap_or(0.0)
}

fn point(request: &Request, name: &str) -> Option<f64> {
    Some(number(request, name)).filter(|&point| point > 0.0)
}

fn allowance(request: &Request) -> Allowance {
    match number(request, "minutes") {
        minutes if minutes > 0.0 => Allowance::Minutes(minutes),
        minutes if minutes < 0.0 => Allowance::Spent,
        _ => Allowance::Unlimited,
    }
}

fn minutes(allowance: Allowance) -> Vec<(&'static str, JsonValue)> {
    let minutes = match allowance {
        Allowance::Unlimited => 0.0,
        Allowance::Minutes(minutes) => minutes,
        Allowance::Spent => -1.0,
    };
    vec![("minutes", JsonValue::Number(minutes))]
}

#[cfg(test)]
mod tests;
