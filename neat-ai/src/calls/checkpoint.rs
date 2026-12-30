//! The calls that save the population of a run.
//!
//! The caller gives each save a name as `save`, and ends it by that name whatever
//! happened.

use neat_core::{Creature, JsonValue, LoadOptions};

use super::kept::Kept;
use super::{Answer, Request, lines};
use crate::Error;
use crate::checkpoint::{Save, Warmup, side_by_side};
use crate::discovery::log::Log;

static SAVES: Kept<Option<Save>> = Kept::new();

/// Starts the `save` of a population to `folder`. The `currentGeneration` counts in a
/// warm-up of so many `warmupGenerations`.
pub(super) fn begin(request: &Request) -> Answer {
    let number = |name| request.optional(name).and_then(JsonValue::as_number);
    let warmup = Warmup {
        generations: number("warmupGenerations").unwrap_or_default(),
        current: number("currentGeneration").unwrap_or_default(),
    };
    let save = Save::begin(request.path("folder")?, warmup)?;
    SAVES.with(request, "save", |kept| {
        *kept = Some(save);
        Ok(vec![])
    })
}

/// Writes the creatures of `candidates`, each at its `place` in the population.
/// Answers with the `lines` for the log.
pub(super) fn add(request: &Request) -> Answer {
    let candidates = request.list("candidates", |candidate| {
        let place = candidate.count("place")?;
        let name = candidate.optional("name").and_then(JsonValue::as_str);
        Ok((place, name.map(str::to_string), candidate.savable()?))
    })?;
    let read = side_by_side(candidates, |(place, name, text)| {
        let (creature, report) =
            Creature::load(&text, &LoadOptions::default()).map_err(|cause| {
                Error::invalid(format!("creature {place} cannot be saved: {cause}"))
            })?;
        Ok(((place, creature), (name, report.pruned_memetic)))
    })?;
    let (creatures, reports): (Vec<_>, Vec<_>) = read.into_iter().unzip();
    SAVES.with(request, "save", |save| begun(save)?.add(creatures))?;

    let mut log = Log::default();
    for (name, pruned) in reports {
        if pruned > 0 {
            let name = name.as_deref().unwrap_or("<unidentified>");
            log.warn(format!(
                "[CheckpointWriter] Pruned {pruned} dangling memetic reference(s) from creature \
                 {name} before writing — the live creature's memetic no longer matched its \
                 synapses (likely a still-running abandoned generation) — Issue #4062"
            ));
        }
    }
    Ok(vec![("lines", lines(log))])
}

/// Puts what the `save` wrote in the place of the last population. `leftOut` creatures
/// of the population could not be saved.
pub(super) fn commit(request: &Request) -> Answer {
    let left_out = request.count("leftOut")?;
    let save = SAVES.with(request, "save", |save| {
        begun(save)?;
        Ok(save.take().expect("it has begun"))
    })?;
    save.commit(left_out)?;
    Ok(vec![])
}

/// Ends the `save`. What it wrote goes, unless it was committed.
pub(super) fn end(request: &Request) -> Answer {
    SAVES.end(request, "save")?;
    Ok(vec![])
}

fn begun(save: &mut Option<Save>) -> Result<&mut Save, Error> {
    save.as_mut()
        .ok_or_else(|| Error::invalid("the save has not begun, or is over"))
}

impl Request<'_> {
    /// The text of the creature, with a semantic version that may be saved. Core gives
    /// the current one to a creature that has none.
    fn savable(&self) -> Result<String, Error> {
        let mut creature = self.object("creature")?.clone();
        let version = creature.get("semanticVersion").and_then(JsonValue::as_str);
        if !version.is_some_and(is_savable) {
            creature.remove("semanticVersion");
        }
        Ok(JsonValue::Object(creature).to_string())
    }
}

/// Whether `version` is three whole numbers of which the first is 2 or more. Lower ones
/// mean that the creature was never upgraded.
fn is_savable(version: &str) -> bool {
    let parts: Vec<_> = version.split('.').collect();
    let whole = |part: &&str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    parts.len() == 3 && parts.iter().all(whole) && !parts[0].starts_with('0') && parts[0] != "1"
}

#[cfg(test)]
mod tests;
