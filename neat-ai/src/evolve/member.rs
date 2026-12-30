//! The creatures of a run.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};

use neat_core::Creature;

use crate::identity::identity;
use crate::js_text::{number, parse_float};
use crate::mutation::Id;

static LAST: AtomicU64 = AtomicU64::new(0);

/// A creature of a run, with what the run knows about it.
///
/// A clone is the same creature. [`Self::copy`] is another one that starts out the
/// same.
#[derive(Debug, Clone)]
pub struct Member {
    id: Id,
    creature: Arc<Creature>,
    uuid: OnceLock<Arc<str>>,
    score: Option<f64>,
}

impl Member {
    /// A creature that is new to the run.
    pub fn new(creature: Creature) -> Self {
        Self {
            id: LAST.fetch_add(1, Ordering::Relaxed) + 1,
            creature: Arc::new(creature),
            uuid: OnceLock::new(),
            score: None,
        }
    }

    /// Another creature with the same content, without a score.
    pub fn copy(&self) -> Self {
        Self {
            uuid: self.uuid.clone(),
            ..Self::new((*self.creature).clone())
        }
    }

    /// What the run calls it.
    pub const fn id(&self) -> Id {
        self.id
    }

    /// The creature.
    pub fn creature(&self) -> &Creature {
        &self.creature
    }

    /// The creature, for a thread that may outlive this.
    pub fn shared(&self) -> Arc<Creature> {
        Arc::clone(&self.creature)
    }

    /// The UUID of its content.
    pub fn uuid(&self) -> &str {
        self.uuid.get_or_init(|| identity(&self.creature).into())
    }

    /// That UUID, for a thread that may outlive this.
    pub(super) fn name(&self) -> Arc<str> {
        self.uuid();
        Arc::clone(self.uuid.get().expect("it was asked for"))
    }

    /// Its score, once it has one.
    pub const fn score(&self) -> Option<f64> {
        self.score
    }

    /// Its score, or the worst there is.
    pub fn rank(&self) -> f64 {
        self.score.unwrap_or(f64::NEG_INFINITY)
    }

    /// Changes what the creature is, so that it no longer has a score or the UUID
    /// it had.
    pub fn change(&mut self) -> &mut Creature {
        self.uuid = OnceLock::new();
        self.score = None;
        Arc::make_mut(&mut self.creature)
    }

    /// Changes what the creature is, but for its score.
    pub(super) fn replace(&mut self, creature: Creature) {
        let score = self.score;
        *self.change() = creature;
        self.score = score;
    }

    /// The tag of this name.
    pub fn tag(&self, name: &str) -> Option<&str> {
        self.creature.tags().get(name)
    }

    /// The number that the tag of this name starts with.
    pub fn tagged_number(&self, name: &str) -> Option<f64> {
        parse_float(self.tag(name)?)
    }

    /// Tags do not change what a creature is.
    pub fn set_tag(&mut self, name: &str, value: &str) {
        Arc::make_mut(&mut self.creature)
            .tags_mut()
            .set(name, value);
    }

    /// Takes the tag of this name away.
    pub fn remove_tag(&mut self, name: &str) {
        if self.tag(name).is_some() {
            Arc::make_mut(&mut self.creature).tags_mut().remove(name);
        }
    }

    /// Forgets how its ancestors did.
    pub fn clear_memetic(&mut self) {
        if self.creature.memetic().is_some() {
            Arc::make_mut(&mut self.creature).clear_memetic();
        }
    }

    /// Gives the creature its score, in its tags as well.
    pub fn set_score(&mut self, error: f64, score: f64) {
        self.score = Some(score);
        self.set_tag("error", &number(error));
        self.set_tag("score", &number(score));
    }

    /// Takes over a score that it has got before.
    pub(super) fn keep_score(&mut self, score: Option<f64>) {
        self.score = score;
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// A creature with one input and one output, joined by this `weight`.
    pub(in crate::evolve) fn small(weight: f64) -> Creature {
        Creature::from_json(&format!(
            r#"{{"input":1,"output":1,"forwardOnly":true,
            "neurons":[{{"type":"output","uuid":"output-0","bias":0,"squash":"IDENTITY"}}],
            "synapses":[{{"fromUUID":"input-0","toUUID":"output-0","weight":{weight}}}]}}"#
        ))
        .unwrap()
    }

    #[test]
    fn a_changed_creature_is_another_one_to_score() {
        let mut member = Member::new(small(1.0));
        member.set_score(0.5, -0.5);
        let (id, uuid) = (member.id(), member.uuid().to_owned());
        assert_eq!(
            (member.tag("error"), member.tag("score")),
            (Some("0.5"), Some("-0.5"))
        );

        let same = member.clone();
        member.set_tag("approach", "fine");
        assert_eq!((member.uuid(), member.score()), (&uuid[..], Some(-0.5)));
        assert_eq!(same.tag("approach"), None);

        member.change().set_bias("output-0", 1.0).unwrap();
        assert_ne!(member.uuid(), uuid);
        assert_eq!((member.id(), member.score()), (id, None));
        assert_eq!((same.id(), same.uuid()), (id, &uuid[..]));
    }

    #[test]
    fn a_copy_is_another_creature() {
        let mut member = Member::new(small(1.0));
        member.set_score(0.0, 1.0);
        let copy = member.copy();
        assert_ne!(copy.id(), member.id());
        assert_eq!((copy.uuid(), copy.score()), (member.uuid(), None));
    }
}
