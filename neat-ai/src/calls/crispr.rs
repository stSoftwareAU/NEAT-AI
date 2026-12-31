//! The calls that put designed changes into a creature.

use neat_core::{JsonObject, JsonValue};

use super::{Answer, Request, object};
use crate::Error;
use crate::crispr::{self, Dna, Refused};
use crate::options::Value;
use crate::random::Numbers;

/// Puts `dna` into `creature`. The answer has no `creature` when it is in there
/// already, and says why the DNA was `skipped` when it cannot be used.
///
/// `ids` are the numbers that the caller has for the neurons of the creature that are
/// no inputs, in order. The answer has those that the DNA gives to new ones, by UUID.
pub(super) fn apply(request: &Request) -> Answer {
    let creature = request.creature()?;
    let ids = request.optional("ids").map(|_| request.array("ids"));
    let ids = ids.transpose()?.map(|ids| {
        let ids = ids.iter().map(|id| id.as_number().unwrap_or(f64::NAN));
        ids.collect::<Vec<_>>()
    });
    let mut uuids = Numbers::uuids(request.seed());
    let edited = Dna::read(&value(request, "dna"))
        .and_then(|dna| crispr::apply(&creature, ids.as_deref(), &dna, &mut uuids));
    let edited = match edited {
        Ok(None) => return Ok(Vec::new()),
        Ok(Some(edited)) => edited,
        Err(why) => return Ok(vec![("skipped", refused(&why))]),
    };
    let creature = edited.creature.to_json();
    let creature = creature.map_err(|cause| Error::invalid(cause.message))?;
    let ids = edited.ids.into_iter();
    let ids = ids.map(|(uuid, id)| (uuid, JsonValue::Number(id)));
    Ok(vec![
        ("ids", JsonValue::Object(JsonObject::from_pairs(ids))),
        ("creature", JsonValue::String(creature)),
    ])
}

/// Says why `dna` is `refused`, if it is.
pub(super) fn check(request: &Request) -> Answer {
    let why = Dna::read(&value(request, "dna")).err();
    let why = why.map(|why| ("refused", refused(&why)));
    Ok(why.into_iter().collect())
}

/// Brings old `dna` up to date.
pub(super) fn upgrade(request: &Request) -> Answer {
    let dna = crispr::upgrade(&value(request, "dna"));
    Ok(vec![("dna", dna.to_json())])
}

/// Changes the names of neurons in `dna` that are among the `aliases`.
pub(super) fn rename(request: &Request) -> Answer {
    let dna = crispr::rename(&value(request, "dna"), &value(request, "aliases"));
    Ok(vec![("dna", dna.to_json())])
}

fn value(request: &Request, name: &str) -> Value {
    request
        .0
        .get(name)
        .map_or(Value::Undefined, Value::from_json)
}

fn refused(why: &Refused) -> JsonValue {
    object(vec![
        ("code", JsonValue::String(why.code.to_string())),
        ("message", JsonValue::String(why.message.clone())),
    ])
}

#[cfg(test)]
mod tests;
