//! What waits here between the calls of one caller.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use super::Request;
use crate::Error;

/// Things that a caller has yet to end, by the names that it gave them.
pub(super) struct Kept<T>(LazyLock<Mutex<HashMap<String, Arc<Mutex<T>>>>>);

impl<T: Default> Kept<T> {
    pub(super) const fn new() -> Self {
        Self(LazyLock::new(Mutex::default))
    }

    fn all<A>(&self, look: impl FnOnce(&mut HashMap<String, Arc<Mutex<T>>>) -> A) -> A {
        look(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// Works with the one that `request` names under `field`. It starts empty.
    pub(super) fn with<A>(
        &self,
        request: &Request,
        field: &str,
        work: impl FnOnce(&mut T) -> Result<A, Error>,
    ) -> Result<A, Error> {
        let name = request.text(field)?.to_string();
        let one = self.all(|all| Arc::clone(all.entry(name).or_default()));
        work(&mut one.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// Drops the one that `request` names under `field`.
    pub(super) fn end(&self, request: &Request, field: &str) -> Result<(), Error> {
        let name = request.text(field)?;
        self.all(|all| all.remove(name));
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn has(&self, name: &str) -> bool {
        self.all(|all| all.contains_key(name))
    }
}
