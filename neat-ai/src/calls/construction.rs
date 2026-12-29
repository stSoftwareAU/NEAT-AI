//! The calls that make discovery's candidates.

use std::collections::HashSet;

use neat_core::{Creature, JsonObject, JsonValue};

use super::{INDEX, Request, object};
use crate::discovery::cache_key::{Candidate, build_cache_key};
use crate::discovery::construction::log::{Line, Log};
use crate::discovery::construction::{
    Built, Success, Workshop, is_already_applied, prune_successes,
};
use crate::discovery::subnetwork_index::Wiring;
use crate::discovery::success_cache;
use crate::{Error, random};

type Answer = Result<Vec<(&'static str, JsonValue)>, Error>;

/// Makes the candidates of a discovery run.
pub(super) fn build_candidates(request: &Request) -> Answer {
    let base = creature(request)?;
    let discovery = request.object("discovery")?;
    let id = Request(discovery).text("ID")?;
    let removals = match request.optional("successCacheDir") {
        Some(_) => success_cache::successful_removals(request.path("successCacheDir")?)?,
        None => Vec::new(),
    };
    let singles_only = request.truthy("singlesOnly");
    in_workshop(request, id, |shop| {
        let built = shop.build(&base, discovery, &removals, singles_only);
        Ok(vec![("candidates", candidates(built)?)])
    })
}

/// Chooses which of the candidates that did better are worth combining.
pub(super) fn prune(request: &Request) -> Answer {
    let successes = objects(request, "successes")?;
    let successes = successes.map(|success| {
        let success = Request(success?);
        Ok(Success {
            change: success.object("change")?,
            score_delta: success.field("scoreDelta", "a number", JsonValue::as_number)?,
        })
    });
    let kept = prune_successes(&successes.collect::<Result<Vec<_>, Error>>()?);
    let kept = kept.into_iter().map(|at| JsonValue::Number(at as f64));
    Ok(vec![("kept", JsonValue::Array(kept.collect()))])
}

/// Adds all the synapses that a discovery run proposed. The answer has no
/// creature when none can be added.
pub(super) fn add_synapses(request: &Request) -> Answer {
    let base = creature(request)?;
    let synapses = objects(request, "synapses")?.collect::<Result<Vec<_>, Error>>()?;
    in_workshop(request, request.text("discoveryID")?, |shop| {
        changed(shop.add_synapses(&base, &synapses))
    })
}

/// Combines the candidates that did better.
pub(super) fn combine(request: &Request) -> Answer {
    let base = creature(request)?;
    let successes = objects(request, "candidates")?.map(|candidate| {
        let candidate = Request(candidate?);
        Ok(Built {
            creature: creature(&candidate)?,
            change: candidate.object("change")?.clone(),
        })
    });
    let successes = successes.collect::<Result<Vec<_>, Error>>()?;
    in_workshop(request, request.text("discoveryID")?, |shop| {
        let built = shop.combine_successes(&base, &successes);
        Ok(vec![("candidates", candidates(built)?)])
    })
}

/// Makes candidates of what helped before. Those whose neurons are wired like
/// one of the creature's come first, going by the index. Without `indexSize`
/// there is none.
pub(super) fn supplement(request: &Request) -> Answer {
    let base = creature(request)?;
    let entries = success_cache::list(request.path("cacheDir")?)?;
    let known = objects(request, "candidates")?.map(|candidate| {
        let candidate = Request(candidate?);
        build_cache_key(&Candidate {
            change: candidate.object("change")?,
            creature: candidate.object("creature")?,
        })
    });
    let known = known.collect::<Result<HashSet<_>, Error>>()?;
    let alike = match request.optional("indexSize") {
        Some(_) => {
            let patterns = Wiring::new(request.object("creature")?)?.patterns()?;
            INDEX.with_borrow_mut(|index| {
                let keys = patterns.iter().flat_map(|pattern| index.look_up(pattern));
                keys.collect()
            })
        }
        None => HashSet::new(),
    };
    let most = request.count("most")?;
    in_workshop(request, "supplement", |shop| {
        let built = shop.supplement(&base, &entries, &alike, &known, most);
        Ok(vec![("candidates", candidates(built)?)])
    })
}

/// Makes a change from the success cache again. The answer has no creature when
/// it cannot be made.
pub(super) fn apply_entry(request: &Request) -> Answer {
    let base = creature(request)?;
    let entry = request.object("entry")?;
    in_workshop(request, "replay", |shop| {
        changed(shop.apply_entry(&base, entry))
    })
}

/// Whether the creature already is as a change from the success cache makes it.
pub(super) fn already_applied(request: &Request) -> Answer {
    let applied = is_already_applied(&creature(request)?, request.object("entry")?);
    Ok(vec![("applied", JsonValue::Bool(applied))])
}

/// Lets `make` work for the run `id`, and adds what it had to say to its answer.
///
/// `uuids` are the UUIDs to use first. After those they follow from `seed`, or
/// come from the operating system when there is none.
fn in_workshop(request: &Request, id: &str, make: impl FnOnce(&mut Workshop) -> Answer) -> Answer {
    let uuids = request.optional("uuids").and_then(JsonValue::as_array);
    let uuids = uuids.unwrap_or_default().iter();
    let mut uuids = uuids.filter_map(JsonValue::as_str).map(str::to_string);
    // Apart from the other numbers, as in the TypeScript.
    let mut seeded = request.seeded(0x9E37_79B9);
    let mut new_uuid = || match &mut seeded {
        Some(random) => random.uuid(),
        None => random::uuid(),
    };
    let issues = match request.optional("failureCacheDir") {
        Some(_) => Some(request.path("failureCacheDir")?),
        None => None,
    };
    let mut shop = Workshop {
        id,
        issues,
        new_uuid: &mut || uuids.next().unwrap_or_else(&mut new_uuid),
        random: &mut request.draws(),
        log: Log::default(),
    };
    let mut answer = make(&mut shop)?;
    let lines = shop.log.lines.into_iter().map(|Line { level, text }| {
        object([
            ("level", JsonValue::String(level.as_str().to_string())),
            ("text", JsonValue::String(text)),
        ])
    });
    answer.push(("lines", JsonValue::Array(lines.collect())));
    Ok(answer)
}

fn objects<'a>(
    request: &Request<'a>,
    name: &str,
) -> Result<impl Iterator<Item = Result<&'a JsonObject, Error>>, Error> {
    let name = name.to_string();
    let list = request.array(&name)?.iter();
    Ok(list.map(move |one| {
        one.as_object().ok_or_else(|| {
            Error::invalid(format!("'{name}' holds something that is not an object"))
        })
    }))
}

fn creature(request: &Request) -> Result<Creature, Error> {
    let file = JsonValue::Object(request.object("creature")?.clone());
    Creature::from_json(&file.to_string())
        .map_err(|cause| Error::invalid(format!("the creature cannot be read: {cause}")))
}

/// The creature as the text of its file, which is what takes a large one across
/// fastest.
fn file(creature: &Creature) -> Result<JsonValue, Error> {
    let text = creature.to_json();
    text.map(JsonValue::String)
        .map_err(|cause| Error::invalid(format!("the creature cannot be written: {cause}")))
}

fn changed(creature: Option<Creature>) -> Answer {
    let creature = creature.map(|creature| file(&creature)).transpose()?;
    Ok(vec![("creature", creature.unwrap_or(JsonValue::Null))])
}

fn candidates(built: Vec<Built>) -> Result<JsonValue, Error> {
    let built = built.into_iter().map(|Built { creature, change }| {
        Ok(object([
            ("creature", file(&creature)?),
            ("change", JsonValue::Object(change)),
        ]))
    });
    Ok(JsonValue::Array(built.collect::<Result<_, Error>>()?))
}
