//! Trying again what helped before.
//!
//! The success cache has changes that made some creature better. Each is made
//! again on the creature of the day, one at a time, and those that still help
//! are then made together. Those that no longer help leave the cache.

use std::path::PathBuf;
use std::sync::Arc;

use neat_core::{Creature, JsonObject, JsonValue};

use super::construction::{in_workshop, is_already_applied};
use super::cycle::{export, object, string, text};
use super::scoring::{Evaluate, Score, Scoring};
use super::search::{Control, now};
use super::success_cache;
use crate::Error;
use crate::js_text::{number, parse_float, to_precision};
use crate::random::Numbers;

/// The kinds of change that take something out.
const REMOVALS: [&str; 3] = ["remove-low-impact", "remove-neuron", "remove-synapse"];

/// What to try again, and on which creature.
#[derive(Debug, Clone)]
pub struct Replay {
    /// The creature to improve.
    pub creature: Arc<Creature>,
    /// Its name in the messages, of which they have the last eight characters.
    pub id: String,
    /// The success cache.
    pub cache: PathBuf,
    /// How many creatures to score at a time.
    pub threads: usize,
    /// What a neuron or synapse takes off the score.
    pub cost_of_growth: f64,
    /// The most changes to try. Those that helped the most before come first.
    pub most: usize,
    /// Whether the caller wants the improvement confirmed in so many words.
    pub verify: bool,
    /// Whether to compare the creature's score with the one in its tags.
    pub rescore: bool,
    /// When to start nothing new, in milliseconds since 1970.
    pub deadline: Option<f64>,
    /// Where the random choices start. With the same seed they are the same.
    pub seed: Option<u32>,
}

/// One change that was tried, or several together.
#[derive(Debug, Clone)]
pub struct Tried {
    /// The entries of the cache that were made again.
    pub entries: Vec<JsonObject>,
    /// The creature that came out.
    pub creature: Creature,
    /// How well that does.
    pub score: Score,
}

/// What came out of a replay.
#[derive(Debug, Clone, Default)]
pub struct Outcome {
    /// How well the creature itself does. Nothing when time ran out before it
    /// was known, and then nothing was tried.
    pub original: Option<Score>,
    /// What was tried: each change alone, and then the combinations.
    pub tried: Vec<Tried>,
    /// How many changes were passed over because the creature has them.
    pub already_applied: usize,
    /// How many could not be made on this creature.
    pub not_applicable: usize,
    /// How many left the cache because they no longer help.
    pub archived: usize,
    /// Whether it ended early.
    pub timed_out: bool,
}

impl Replay {
    /// Goes through it. `evaluator` says what the error of a creature is.
    ///
    /// `control` has the log, and can stop it. That is no error. What was not
    /// scored by then stays in the cache.
    ///
    /// # Errors
    /// One creature could not be scored, or the cache cannot be read or written.
    pub fn run(&self, evaluator: &dyn Evaluate, control: &Control) -> Result<Outcome, Error> {
        let numbers = Numbers::new(self.seed);
        let apply = |base: &Creature, entry: &JsonObject| {
            in_workshop(&numbers, control, "replay", None, |shop| {
                shop.apply_entry(base, entry)
            })
        };
        let is_over = || control.is_stopped() || self.deadline.is_some_and(|end| now() >= end);
        let score = |creatures: &[&Creature]| {
            let scoring = Scoring {
                name: "DiscoveryReplayRunner",
                evaluator,
                control,
                threads: self.threads,
                cost_of_growth: self.cost_of_growth,
            };
            match scoring.run(creatures, |_, _| {}) {
                Err(_) if control.is_stopped() => Ok(None),
                scores => scores.map(Some),
            }
        };

        let mut outcome = Outcome::default();
        let mut singles = Vec::new();
        for entry in self.entries()? {
            if is_already_applied(&self.creature, &entry) {
                outcome.already_applied += 1;
            } else if let Some(creature) = apply(&self.creature, &entry) {
                singles.push((vec![entry], creature));
            } else {
                outcome.not_applicable += 1;
            }
        }
        let creatures = singles.iter().map(|(_, creature)| creature);
        let creatures: Vec<_> = std::iter::once(&*self.creature).chain(creatures).collect();
        let scores = if is_over() { None } else { score(&creatures)? };
        let Some(scores) = scores else {
            outcome.timed_out = true;
            return Ok(outcome);
        };
        let original = scores[0];
        outcome.original = Some(original);
        outcome.add(singles, &scores[1..]);

        let (better, worse): (Vec<_>, Vec<_>) = outcome
            .tried
            .iter()
            .map(|tried| (&tried.entries[0], tried.score))
            .partition(|(_, score)| score.score > original.score);
        for (entry, _) in &worse {
            success_cache::archive(
                &self.cache,
                text_of(entry, "changeType"),
                text_of(entry, "key"),
            )?;
        }
        let archived = worse.len();
        let better: Vec<_> = better.into_iter().map(|(entry, _)| entry).collect();

        // A combination of which one part cannot be made is none.
        let combine = |entries: Vec<&JsonObject>| {
            let mut creature = Creature::clone(&self.creature);
            for entry in &entries {
                creature = apply(&creature, entry)?;
            }
            Some((entries.into_iter().cloned().collect(), creature))
        };
        let combos: Vec<_> = combinations(&better)
            .into_iter()
            .filter_map(combine)
            .collect();
        outcome.archived = archived;
        let creatures: Vec<_> = combos.iter().map(|(_, creature)| creature).collect();
        let scores = match is_over() {
            true => None,
            false if creatures.is_empty() => Some(Vec::new()),
            false => score(&creatures)?,
        };
        match scores {
            Some(scores) => outcome.add(combos, &scores),
            None => outcome.timed_out = true,
        }
        Ok(outcome)
    }

    /// The single changes in the cache, those that helped the most first.
    fn entries(&self) -> Result<Vec<JsonObject>, Error> {
        let mut entries = success_cache::list(&self.cache)?;
        entries.retain(|entry| {
            let is_single = |kind: &str| !kind.starts_with("combo-");
            text(entry, "key").is_some() && text(entry, "changeType").is_some_and(is_single)
        });
        let gain = |entry: &JsonObject| {
            let gain = entry.get("scoreDelta").and_then(JsonValue::as_number);
            gain.filter(|gain| gain.is_finite()).unwrap_or(0.0)
        };
        entries.sort_by(|a, b| gain(b).total_cmp(&gain(a)));
        entries.truncate(self.most);
        Ok(entries)
    }

    /// Compares the score that the creature was tagged with to the `actual` one.
    fn drift(&self, actual: Score) -> JsonObject {
        let short_id = self.short_id();
        let claimed_score = self.claimed("score");
        let claimed_error = self.claimed("error");
        let score = number(actual.score);
        let error = number(actual.error);
        let reason = match claimed_score {
            Some(claimed) => format!(
                "🦘 Score drift check: claimed score {} (error {}) vs actual score {score} \
                 (error {error}) for {short_id}.",
                number(claimed),
                claimed_error.map_or_else(|| "?".to_string(), number),
            ),
            None => format!(
                "🦘 Baseline rescore: no claimed score tag found, so I rescored for {short_id} \
                 (score={score}, error={error})."
            ),
        };
        let changed = claimed_score.is_some_and(|claimed| differs(claimed, actual.score));
        object([
            ("claimedScore", claimed_score.map(JsonValue::Number)),
            ("actualScore", Some(JsonValue::Number(actual.score))),
            ("actualError", Some(JsonValue::Number(actual.error))),
            ("changed", Some(JsonValue::Bool(changed))),
            ("reason", Some(string(&reason))),
        ])
    }

    /// The number in the creature's tag called `name`, in any case.
    fn claimed(&self, name: &str) -> Option<f64> {
        let mut tags = self.creature.tags().as_slice().iter();
        tags.find_map(|tag| {
            let tag = tag.as_object()?;
            let is_it = text(tag, "name")?.to_lowercase() == name;
            is_it.then(|| parse_float(text(tag, "value")?)).flatten()
        })
    }

    fn short_id(&self) -> &str {
        let from = self.id.char_indices().rev().nth(7);
        &self.id[from.map_or(0, |(at, _)| at)..]
    }
}

impl Outcome {
    fn add(&mut self, made: Vec<(Vec<JsonObject>, Creature)>, scores: &[Score]) {
        let made = made.into_iter().zip(scores);
        self.tried
            .extend(made.map(|((entries, creature), &score)| Tried {
                entries,
                creature,
                score,
            }));
    }

    /// The best of what beats the creature, if anything does.
    pub fn best(&self) -> Option<&Tried> {
        let original = self.original?.score;
        let better = self.tried.iter().filter(|one| one.score.score > original);
        better.min_by(|a, b| {
            let gain = |one: &Tried| one.score.score - original;
            gain(b)
                .total_cmp(&gain(a))
                .then(b.score.score.total_cmp(&a.score.score))
                .then(a.score.error.total_cmp(&b.score.error))
                .then_with(|| a.name().cmp(&b.name()))
        })
    }

    /// What the caller is told about `replay`.
    ///
    /// # Errors
    /// The improvement cannot be written.
    pub fn answer(&self, replay: &Replay) -> Result<JsonObject, Error> {
        let count = |number: usize| Some(JsonValue::Number(number as f64));
        let original = self.original.unwrap_or(Score {
            error: 0.0,
            score: 0.0,
        });
        let combos = self.tried.iter().filter(|one| one.is_combination()).count();
        let mut answer = object([
            (
                "original",
                Some(JsonValue::Object(object([
                    ("error", Some(JsonValue::Number(original.error))),
                    ("score", Some(JsonValue::Number(original.score))),
                ]))),
            ),
            ("evaluatedSingles", count(self.tried.len() - combos)),
            ("evaluatedCombos", count(combos)),
            ("pruned", count(self.archived)),
            ("skippedAlreadyApplied", count(self.already_applied)),
            ("skippedNotApplicable", count(self.not_applicable)),
            ("timedOut", self.timed_out.then_some(JsonValue::Bool(true))),
        ]);
        if self.original.is_none() {
            return Ok(answer);
        }

        let first = object([
            ("kind", Some(string("original"))),
            ("score", Some(JsonValue::Number(original.score))),
            ("error", Some(JsonValue::Number(original.error))),
            ("improved", Some(JsonValue::Bool(false))),
        ]);
        let summaries = self.tried.iter().map(|one| one.summary(original.score));
        let summaries = std::iter::once(first).chain(summaries);
        let summaries = summaries.map(JsonValue::Object).collect();
        answer.insert("evaluations", JsonValue::Array(summaries));
        if replay.verify && replay.rescore {
            answer.insert("baselineRescore", JsonValue::Object(replay.drift(original)));
        }
        if let Some(best) = self.best() {
            let gain = best.score.score - original.score;
            let what = best.description();
            let message = format!(
                "{}: Score +{} -> {}",
                what.as_deref().unwrap_or(best.change_type()),
                to_precision(gain, 6),
                to_precision(best.score.score, 6),
            );
            let creature = JsonValue::Object(export(&best.creature)?);
            let improvement = object([
                ("key", best.key().map(string)),
                ("changeType", Some(string(best.change_type()))),
                ("error", Some(JsonValue::Number(best.score.error))),
                ("score", Some(JsonValue::Number(best.score.score))),
                ("scoreDelta", Some(JsonValue::Number(gain))),
                ("message", Some(string(&message))),
                ("creature", Some(creature.clone())),
            ]);
            answer.insert("improvement", JsonValue::Object(improvement));
            if replay.verify {
                let id = replay.short_id();
                let message = format!("🦘 Verified improvement for {id}: {message}");
                let verified = object([
                    ("score", Some(JsonValue::Number(best.score.score))),
                    ("error", Some(JsonValue::Number(best.score.error))),
                    ("scoreDelta", Some(JsonValue::Number(gain))),
                    ("improved", Some(JsonValue::Bool(true))),
                    ("message", Some(string(&message))),
                    ("creature", Some(creature)),
                ]);
                answer.insert("verifiedImprovement", JsonValue::Object(verified));
            }
        }
        Ok(answer)
    }
}

impl Tried {
    pub(crate) fn is_combination(&self) -> bool {
        self.entries.len() > 1
    }

    pub(crate) fn change_type(&self) -> &str {
        match self.is_combination() {
            true => "combo-successful",
            false => text_of(&self.entries[0], "changeType"),
        }
    }

    /// The name in the cache, which a combination has not.
    pub(crate) fn key(&self) -> Option<&str> {
        (!self.is_combination()).then(|| text_of(&self.entries[0], "key"))
    }

    pub(crate) fn description(&self) -> Option<String> {
        if !self.is_combination() {
            return text(&self.entries[0], "description").map(str::to_string);
        }
        let count = self.entries.len();
        let mut types: Vec<&str> = Vec::new();
        for entry in &self.entries {
            let change_type = text_of(entry, "changeType");
            if !types.contains(&change_type) {
                types.push(change_type);
            }
        }
        Some(if types.iter().all(|kind| REMOVALS.contains(kind)) {
            format!("✂️ Replayed {count} cached pruning changes")
        } else {
            format!("🏆 Replayed {count} cached changes ({})", types.join(", "))
        })
    }

    /// What decides between two that are otherwise as good as each other.
    fn name(&self) -> [String; 3] {
        let description = self.description().unwrap_or_default();
        let key = self.key().unwrap_or_default().to_string();
        // Combinations come first.
        let change_type = match self.is_combination() {
            true => String::new(),
            false => self.change_type().to_string(),
        };
        [change_type, key, description]
    }

    fn summary(&self, original: f64) -> JsonObject {
        let kind = match self.is_combination() {
            true => "combo",
            false => "single",
        };
        let Score { error, score } = self.score;
        object([
            ("kind", Some(string(kind))),
            ("key", self.key().map(string)),
            ("changeType", Some(string(self.change_type()))),
            ("description", self.description().as_deref().map(string)),
            ("score", Some(JsonValue::Number(score))),
            ("error", Some(JsonValue::Number(error))),
            ("scoreDelta", Some(JsonValue::Number(score - original))),
            ("improved", Some(JsonValue::Bool(score > original))),
        ])
    }
}

/// Which of the changes `better` to make together: all of them, and all that
/// take something out.
fn combinations<'a>(better: &[&'a JsonObject]) -> Vec<Vec<&'a JsonObject>> {
    let is_removal = |entry: &&&JsonObject| REMOVALS.contains(&text_of(entry, "changeType"));
    let removals: Vec<_> = better.iter().filter(is_removal).copied().collect();
    let mut combinations = vec![better.to_vec()];
    if removals.len() < better.len() {
        combinations.push(removals);
    }
    combinations.retain(|entries| entries.len() > 1);
    combinations
}

/// Whether the two scores differ by more than rounding would explain.
fn differs(claimed: f64, actual: f64) -> bool {
    let difference = (claimed - actual).abs();
    let size = claimed.abs().max(actual.abs()).max(1.0);
    difference / size > 1e-6
}

fn text_of<'a>(entry: &'a JsonObject, name: &str) -> &'a str {
    text(entry, name).unwrap_or_default()
}
