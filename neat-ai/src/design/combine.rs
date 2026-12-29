//! One creature with all that a scan found.

use std::fs;

use neat_core::Creature;

use super::{Design, Improvement, TAG};
use crate::Error;

impl Design<'_> {
    /// Puts all `improvements` into `creature`, when that does better than the best
    /// of them alone. Answers with the better of the two and a message, or with no
    /// creature when there is nothing to improve.
    pub fn combine(
        &self,
        creature: &Creature,
        improvements: &[Improvement],
    ) -> Result<(Option<Creature>, String), Error> {
        let mut improvements = improvements.iter();
        let Some(mut best) = improvements.next() else {
            return Ok((None, "No improvements found.".to_string()));
        };
        let others = improvements.as_slice();
        if others.is_empty() {
            return Ok((Some(read(best)?), best.message.clone()));
        }
        let all = [std::slice::from_ref(best), others].concat();
        // The first of equals.
        for other in others {
            if other.score > best.score {
                best = other;
            }
        }
        let changes = all.iter().map(|one| (&*one.uuid, &*one.squash));
        let (mut chosen, found) = self.change(creature, changes)?;
        let message = if found.score > best.score {
            let improved = self.improved(found.score);
            format!("Combined {} neurons, {improved}", all.len())
        } else {
            chosen = read(best)?;
            format!("Marriage failed, using best individual: {}", best.message)
        };
        chosen.tags_mut().set(TAG, &message);
        Ok((Some(chosen), message))
    }
}

fn read(improvement: &Improvement) -> Result<Creature, Error> {
    let path = &improvement.path;
    let doing = "read an improved creature";
    let text = fs::read_to_string(path).map_err(|cause| Error::file(path, doing, cause))?;
    Creature::from_json(&text).map_err(|cause| Error::file(path, doing, cause))
}
