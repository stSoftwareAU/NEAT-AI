//! What each caller tried so far.
//!
//! Every JavaScript thread has an index of its own. A call may run on any
//! thread of the library, so the caller says whose index it means.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, PoisonError};
use std::thread;

use super::Request;
use crate::Error;
use crate::discovery::subnetwork_index::SharedIndex;

static INDEXES: LazyLock<Mutex<HashMap<String, SharedIndex>>> = LazyLock::new(Mutex::default);

fn indexes<T>(look: impl FnOnce(&mut HashMap<String, SharedIndex>) -> T) -> T {
    look(&mut INDEXES.lock().unwrap_or_else(PoisonError::into_inner))
}

/// Whose index it is: the name that the caller gave it under `index`. Packages
/// before Issue #4472 give none. All their calls ran on the thread they came from.
fn owner(request: &Request) -> Result<String, Error> {
    match request.optional("index") {
        Some(_) => request.text("index").map(str::to_string),
        None => Ok(format!("{:?}", thread::current().id())),
    }
}

/// The index of whoever makes `request`. It starts empty.
pub(super) fn of(request: &Request) -> Result<SharedIndex, Error> {
    let owner = owner(request)?;
    Ok(indexes(|indexes| indexes.entry(owner).or_default().clone()))
}

/// Drops the index of whoever makes `request`.
pub(super) fn forget(request: &Request) -> Result<(), Error> {
    let owner = owner(request)?;
    indexes(|indexes| indexes.remove(&owner));
    Ok(())
}

#[cfg(test)]
mod tests {
    use neat_core::{JsonObject, JsonValue};

    use super::*;

    fn request(text: &str) -> JsonObject {
        let request = JsonValue::parse(text).expect("a request");
        request.as_object().expect("an object").clone()
    }

    /// Files one success under the index that `whose` names.
    fn file(whose: &str) {
        let base = request(
            r#"{
                "neurons": [{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0}],
                "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 1}]
            }"#,
        );
        let change =
            request(r#"{"type": "change-squash", "squashCandidate": {"neuronUuid": "output-0"}}"#);
        let index = of(&Request(&request(whose))).expect("an index");
        let filed = index.file(10, &base, &change, &request(r#"{"key": "tried"}"#));
        filed.expect("a pattern");
    }

    fn count(whose: &str) -> usize {
        of(&Request(&request(whose))).expect("an index").count()
    }

    #[test]
    fn each_caller_has_an_index_of_its_own() {
        file(r#"{"index": "one"}"#);
        assert_eq!(count(r#"{"index": "one"}"#), 1);
        assert_eq!(count(r#"{"index": "two"}"#), 0);
        // Another thread of the library finds the same one.
        let there = thread::spawn(|| count(r#"{"index": "one"}"#));
        assert_eq!(there.join().expect("a count"), 1);
        forget(&Request(&request(r#"{"index": "one"}"#))).expect("it goes");
        assert_eq!(count(r#"{"index": "one"}"#), 0);
    }

    #[test]
    fn a_caller_without_a_name_has_the_index_of_its_thread() {
        file("{}");
        assert_eq!(count("{}"), 1);
        let there = thread::spawn(|| count("{}"));
        assert_eq!(there.join().expect("a count"), 0);
    }
}
