//! What follows a search: make its proposals into creatures, score those, keep
//! the ones that beat the creature they came from, and remember what was tried.
//!
//! It goes in two phases. The first tries one change at a time. The second
//! combines the changes that helped.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use neat_core::{Creature, JsonObject, JsonValue};

use super::cache_key::{Candidate, build_cache_key};
use super::candidate_selection::{Proposal, Rules, select};
use super::construction::{Built, Success, Workshop, in_workshop, prune_successes};
use super::log::Level;
use super::scoring::{Evaluate, Score, Scoring};
use super::search::Control;
use super::search::duration::short;
use super::subnetwork_index::{SharedIndex, Wiring};
use super::{failure_cache, success_cache};
use crate::Error;
use crate::js_text::{compact, to_fixed, to_precision};
use crate::random::Numbers;

mod archive;
mod caches;
mod report;
mod wire;

pub use caches::Limits;

/// The name that its log lines start with.
const NAME: &str = "DiscoveryRunner";

/// How many changes from the success cache may help out in the second phase.
const MOST_SUPPLEMENTS: usize = 5;

/// How to go on from what a search found.
#[derive(Debug, Clone)]
pub struct Cycle {
    /// The creature that was searched.
    pub creature: Arc<Creature>,
    /// What the search found: `ID`, and the lists of the answer of the call
    /// `discovery.discover`.
    pub discovery: JsonObject,
    /// How many creatures to score at a time.
    pub threads: usize,
    /// What a neuron or synapse takes off the score.
    pub cost_of_growth: f64,
    /// The fewest changes of each kind to try, if there are that many.
    pub minimums: Minimums,
    /// Where the changes that helped are kept, when anywhere.
    pub success_cache: Option<PathBuf>,
    /// Where the changes that did not help are kept, when anywhere.
    pub failure_cache: Option<PathBuf>,
    /// Whether to try the best of the changes that failed before again when the
    /// search found nothing else.
    pub retry_failures: bool,
    /// How much both caches may hold. Without it nothing is removed.
    pub cache_limits: Option<Limits>,
    /// How many neurons the index may know of. With 0 it stays empty.
    pub index_size: usize,
    /// Which neurons were wired like those that a change helped before.
    pub index: SharedIndex,
    /// Where each cycle files what it scored, in a folder of its own.
    pub archive: PathBuf,
    /// Whether to log how each creature did.
    pub summarise: bool,
    /// Whether that log may have colours.
    pub colours: bool,
    /// Whether to log why each change that did not help was expected to.
    pub trace_failures: bool,
    /// Whether to log what goes to plan.
    pub verbose: bool,
    /// Where the random choices start. With the same seed they are the same.
    pub seed: Option<u32>,
}

/// The fewest changes of each kind to try.
#[derive(Debug, Clone, Copy, Default)]
pub struct Minimums {
    /// Of `add-neurons`.
    pub add_neurons: usize,
    /// Of `add-synapses`.
    pub add_synapses: usize,
    /// Of `change-squash`.
    pub change_squash: usize,
    /// Of the removals, on top of the others.
    pub removals: usize,
}

/// A creature that a cycle made.
#[derive(Debug, Clone)]
pub struct Proposed {
    /// The creature, and how it differs from the one that was searched.
    pub built: Built,
    /// That creature in the export format.
    pub exported: JsonObject,
}

/// How one creature did.
#[derive(Debug, Clone)]
pub struct Evaluated {
    /// The creature. Without one it is the creature that was searched.
    pub proposed: Option<Proposed>,
    /// Its mean error.
    pub error: f64,
    /// Its score.
    pub score: f64,
}

/// What came out of a cycle.
#[derive(Debug, Clone)]
pub struct Outcome {
    /// Every creature that was scored, in the order in which they were made. The
    /// first is the one that was searched.
    pub evaluated: Vec<Evaluated>,
    /// The places in that list of those that beat the first, the best first.
    pub improvements: Vec<usize>,
    /// What to tell about each of them.
    pub summaries: Vec<JsonObject>,
    /// The folder where all of it was filed.
    pub archive: Option<PathBuf>,
    /// How long the scoring took, in milliseconds.
    pub scoring_time: f64,
}

impl Outcome {
    /// What the caller is told, for the discovery run `id`: `original`, the best
    /// `improvement`, the `additionalImprovements`, the `evaluations`, where
    /// they were filed and how long they took.
    pub fn answer(&self, id: &str) -> JsonObject {
        let original = &self.evaluated[0];
        let mut improvements = self.improvements.iter().map(|&at| {
            let improvement = self.evaluated[at].improvement(original.score, id);
            JsonValue::Object(improvement)
        });
        let improvement = improvements.next();
        let others: Vec<_> = improvements.collect();
        let others = Some(others).filter(|others| !others.is_empty());
        let summaries = self.summaries.iter().cloned().map(JsonValue::Object);
        let archive = self.archive.as_ref();
        object([
            (
                "original",
                Some(JsonValue::Object(object([
                    ("error", Some(JsonValue::Number(original.error))),
                    ("score", Some(JsonValue::Number(original.score))),
                ]))),
            ),
            ("reScoringTime", Some(JsonValue::Number(self.scoring_time))),
            ("improvement", improvement),
            ("additionalImprovements", others.map(JsonValue::Array)),
            ("evaluations", Some(JsonValue::Array(summaries.collect()))),
            (
                "candidateArchiveDir",
                archive.map(|folder| string(&folder.to_string_lossy())),
            ),
        ])
    }
}

impl Evaluated {
    fn improvement(&self, original: f64, id: &str) -> JsonObject {
        let proposed = self.proposed.as_ref().expect("the original is no change");
        let change_type = proposed.change_type();
        let what = text(&proposed.built.change, "description");
        let what = what.filter(|what| !what.is_empty()).unwrap_or(change_type);
        let gain = self.score - original;
        let message = format!(
            "{what} for {id}: Score +{} -> {}",
            to_precision(gain, 6),
            to_precision(self.score, 6)
        );
        object([
            ("changeType", Some(string(change_type))),
            ("error", Some(JsonValue::Number(self.error))),
            ("score", Some(JsonValue::Number(self.score))),
            ("scoreDelta", Some(JsonValue::Number(gain))),
            ("message", Some(string(&message))),
            (
                "creature",
                Some(JsonValue::Object(proposed.exported.clone())),
            ),
        ])
    }
}

/// The run of one cycle.
struct Run<'a> {
    cycle: &'a Cycle,
    id: &'a str,
    /// The creature that was searched, in the export format.
    base: JsonObject,
    control: &'a Control,
    evaluator: &'a dyn Evaluate,
    numbers: Numbers,
}

impl Cycle {
    /// Goes through it. `evaluator` says what the error of a creature is.
    ///
    /// `control` has the log, and can stop it. Once it was stopped nothing is
    /// accepted, and nothing goes into the caches.
    ///
    /// # Errors
    /// One creature could not be scored, a cache cannot be read or written, or
    /// it was stopped.
    pub fn run(&self, evaluator: &dyn Evaluate, control: &Control) -> Result<Outcome, Error> {
        let id = text(&self.discovery, "ID");
        Run {
            cycle: self,
            id: id.ok_or_else(|| Error::invalid("the discovery has no 'ID'"))?,
            base: export(&self.creature)?,
            control,
            evaluator,
            numbers: Numbers::new(self.seed),
        }
        .go()
    }
}

impl Run<'_> {
    fn go(&self) -> Result<Outcome, Error> {
        self.log_proposals();
        let from = Instant::now();
        let singles = self.build_singles()?;
        let (singles, skipped) = self.choose(singles, self.cycle.retry_failures)?;
        self.log_skipped(&skipped);
        self.log_time("Candidate synthesis (Phase 1)", from);

        let from = Instant::now();
        let tasks = std::iter::once(None).chain(singles.into_iter().map(Some));
        let mut evaluated = self.evaluate(tasks.collect())?;
        let single_count = evaluated.len() - 1;
        let mut scoring_time = milliseconds(from);
        self.log_time("Phase 1 evaluation (singles)", from);

        let better: Vec<_> = improvements(&evaluated).collect();
        self.detail(format!(
            "[Phase 1] Found {} out of {single_count} evaluated.",
            count(better.len(), "successful single candidate")
        ));
        if better.is_empty() {
            self.detail(
                "[Phase 2] Skipped - need 1+ successful singles for combination (found 0).",
            );
        } else {
            let from = Instant::now();
            let combos = self.combine(&evaluated, &better)?;
            if !combos.is_empty() {
                evaluated.append(&mut self.evaluate(combos.into_iter().map(Some).collect())?);
            }
            scoring_time += milliseconds(from);
            self.log_time("Phase 2 evaluation (combos)", from);
        }
        self.control.go_on()?;

        self.remember(&evaluated)?;
        let mut improvements: Vec<_> = improvements(&evaluated).collect();
        improvements.sort_by(|&a, &b| evaluated[b].score.total_cmp(&evaluated[a].score));
        let (summaries, archive) = self.report(&evaluated);
        self.log_scoring(scoring_time, single_count, evaluated.len());
        Ok(Outcome {
            evaluated,
            improvements,
            summaries,
            archive,
            scoring_time,
        })
    }

    /// Scores `tasks`, where nothing stands for the creature that was searched.
    fn evaluate(&self, tasks: Vec<Option<Proposed>>) -> Result<Vec<Evaluated>, Error> {
        let creatures: Vec<_> = tasks
            .iter()
            .map(|task| match task {
                Some(one) => &one.built.creature,
                None => &*self.cycle.creature,
            })
            .collect();
        let scoring = Scoring {
            name: NAME,
            evaluator: self.evaluator,
            control: self.control,
            threads: self.cycle.threads,
            cost_of_growth: self.cycle.cost_of_growth,
        };
        let scores = scoring.run(&creatures, |at, score| {
            self.log_score(tasks[at].as_ref(), score);
        })?;
        let evaluated = tasks.into_iter().zip(scores);
        Ok(evaluated
            .map(|(proposed, Score { error, score })| Evaluated {
                proposed,
                error,
                score,
            })
            .collect())
    }

    fn log_score(&self, proposed: Option<&Proposed>, Score { error, score }: Score) {
        let kind = match proposed {
            Some(_) => "candidate",
            None => "original",
        };
        let result = object([
            ("kind", Some(string(kind))),
            ("change", proposed.map(|one| string(one.change_type()))),
            ("error", Some(JsonValue::Number(error))),
            ("score", Some(JsonValue::Number(score))),
        ]);
        let result = compact(&JsonValue::Object(result));
        self.detail(format!("Evaluation result {result}"));
    }

    /// Makes a creature of each single change that the search proposed.
    fn build_singles(&self) -> Result<Vec<Proposed>, Error> {
        let removals = match &self.cycle.success_cache {
            Some(cache) => success_cache::successful_removals(cache)?,
            None => Vec::new(),
        };
        let Cycle {
            creature,
            discovery,
            failure_cache,
            ..
        } = self.cycle;
        let built = self.in_workshop(self.id, failure_cache.as_deref(), |shop| {
            shop.build(creature, discovery, &removals, true)
        });
        let singles = proposed(built)?;

        let types: Vec<_> = singles.iter().map(Proposed::change_type).collect();
        let kinds = tally(&types, |kind, count| format!("{kind}: {count}"));
        let kinds = if kinds.is_empty() {
            kinds
        } else {
            format!(" ({kinds})")
        };
        self.say(format!(
            "Built {}{kinds}",
            count(singles.len(), "candidate")
        ));
        let names = if types.is_empty() {
            "none".to_string()
        } else {
            types.join(", ")
        };
        self.detail(format!(
            "[Phase 1] Built {}: {names}.",
            count(singles.len(), "single candidate creature")
        ));
        Ok(singles)
    }

    /// Splits `proposed` into those to score now, in order, and those that there
    /// is no slot for. With `retry_failures` the best of them are tried even when
    /// all failed before. The creature may have changed since then.
    fn choose(
        &self,
        proposed: Vec<Proposed>,
        retry_failures: bool,
    ) -> Result<(Vec<Proposed>, Vec<Proposed>), Error> {
        let Cycle {
            threads,
            minimums,
            success_cache,
            failure_cache,
            ..
        } = self.cycle;
        let failed_before = |one: &Proposed| match failure_cache {
            Some(cache) => failure_cache::is_cached(cache, &one.candidate()),
            None => Ok(false),
        };
        let proposals = proposed.iter().map(|one| {
            Ok(Proposal {
                change: &one.built.change,
                failed_before: failed_before(one)?,
            })
        });
        let proposals = proposals.collect::<Result<Vec<_>, Error>>()?;
        let removals = match success_cache {
            Some(cache) => Some(success_cache::successful_removals(cache)?),
            None => None,
        };
        let removals: Option<HashSet<_>> =
            removals.map(|removals| removals.into_iter().map(|one| one.neuron_uuid).collect());
        let rules = Rules {
            threads: *threads,
            add_neurons: minimums.add_neurons,
            add_synapses: minimums.add_synapses,
            change_squash: minimums.change_squash,
            removals: minimums.removals,
            retry_failures: retry_failures && proposals.iter().all(|one| one.failed_before),
            successful_removals: removals.as_ref(),
        };
        // All of them are drawn, so that what follows does not depend on how many
        // were needed.
        let draws: Vec<_> = proposals.iter().map(|_| self.numbers.next()).collect();
        let mut draws = draws.into_iter();
        let selection = select(&proposals, &rules, &mut || {
            draws.next().expect("one for each proposal is enough")
        })?;
        for line in selection.lines {
            self.say(line);
        }
        let mut proposed: Vec<_> = proposed.into_iter().map(Some).collect();
        let mut take = |places: Vec<usize>| -> Vec<_> {
            places
                .into_iter()
                .filter_map(|at| proposed[at].take())
                .collect()
        };
        Ok((take(selection.selected), take(selection.skipped)))
    }

    /// Combines the changes that helped, at the places `better`. When they are
    /// too few, some that helped before come with them.
    fn combine(&self, evaluated: &[Evaluated], better: &[usize]) -> Result<Vec<Proposed>, Error> {
        let original = evaluated[0].score;
        let better: Vec<_> = better
            .iter()
            .filter_map(|&at| {
                let Evaluated {
                    proposed, score, ..
                } = &evaluated[at];
                Some((proposed.as_ref()?, score - original))
            })
            .collect();
        let successes: Vec<_> = better
            .iter()
            .map(|&(Proposed { built, .. }, score_delta)| Success {
                change: &built.change,
                score_delta,
            })
            .collect();
        let kept = prune_successes(&successes).into_iter();
        let kept: Vec<_> = kept.map(|at| better[at].0).collect();
        let mut parts: Vec<_> = kept.iter().map(|one| one.built.clone()).collect();
        if parts.len() < 2
            && let Some(cache) = &self.cycle.success_cache
        {
            let mut more = self.supplements(cache, &kept)?;
            if !more.is_empty() {
                self.detail(format!(
                    "[Phase 2] Supplemented with {} from success cache.",
                    count(more.len(), "candidate")
                ));
            }
            parts.append(&mut more);
        }
        if parts.len() < 2 {
            return Ok(Vec::new());
        }
        let creature = &self.cycle.creature;
        let combos = self.in_workshop(self.id, None, |shop| {
            shop.combine_successes(creature, &parts)
        });
        if combos.is_empty() {
            return Ok(Vec::new());
        }
        let more = parts.len() - kept.len();
        let more = if more > 0 {
            format!(" + {}", count(more, "cache supplement"))
        } else {
            String::new()
        };
        self.detail(format!(
            "[Phase 2] Built {} from {} ({} Phase 1 success{}{more}).",
            count(combos.len(), "combined candidate"),
            count(parts.len(), "candidate"),
            better.len(),
            if better.len() == 1 { "" } else { "es" },
        ));
        Ok(self.choose(proposed(combos)?, false)?.0)
    }

    /// Changes that helped before, other than `known`. Those for neurons that
    /// were wired as one of this creature's is come first.
    fn supplements(&self, cache: &Path, known: &[&Proposed]) -> Result<Vec<Built>, Error> {
        let entries = success_cache::list(cache)?;
        let known = known.iter().map(|one| build_cache_key(&one.candidate()));
        let known = known.collect::<Result<HashSet<_>, Error>>()?;
        let patterns = Wiring::new(&self.base)?.patterns()?;
        let alike = self.cycle.index.look_up(&patterns).into_iter().collect();
        let creature = &self.cycle.creature;
        Ok(self.in_workshop("supplement", None, |shop| {
            shop.supplement(creature, &entries, &alike, &known, MOST_SUPPLEMENTS)
        }))
    }

    fn in_workshop<T>(
        &self,
        id: &str,
        issues: Option<&Path>,
        make: impl FnOnce(&mut Workshop) -> T,
    ) -> T {
        in_workshop(&self.numbers, self.control, id, issues, make)
    }

    fn say(&self, text: impl AsRef<str>) {
        let text = format!("[{NAME}] {}", text.as_ref());
        self.control.journal.say(Level::Info, text);
    }

    /// Says that something went wrong that the cycle can go on without.
    fn warn(&self, text: impl AsRef<str>) {
        let text = format!("[{NAME}] {}", text.as_ref());
        self.control.journal.say(Level::Warn, text);
    }

    /// Says what only matters to whoever wants to know all.
    fn detail(&self, text: impl AsRef<str>) {
        if self.cycle.verbose {
            self.say(text);
        }
    }

    fn log_time(&self, what: &str, from: Instant) {
        let took = to_fixed(milliseconds(from), 1);
        self.detail(format!("{what} completed in {took} ms."));
    }

    fn log_proposals(&self) {
        let discovery = &self.cycle.discovery;
        let length = |name| {
            let list = discovery.get(name).and_then(JsonValue::as_array);
            list.map_or(0, <[_]>::len)
        };
        let is_there = |name| usize::from(discovery.get(name).is_some_and(JsonValue::is_truthy));
        self.detail(format!(
            "Discovery {} suggested {} add, {} neuron, {} remove, {} squash candidate(s).",
            self.id,
            length("addHelpfulSynapses"),
            length("addHelpfulNeurons"),
            is_there("removeHarmfulSynapse"),
            length("candidateSquashes"),
        ));
    }

    fn log_skipped(&self, skipped: &[Proposed]) {
        if skipped.is_empty() {
            return;
        }
        let types: Vec<_> = skipped.iter().map(Proposed::change_type).collect();
        self.detail(format!(
            "Skipped {} due to slot limits: {}.",
            count(skipped.len(), "candidate"),
            tally(&types, |kind, count| format!("{count} {kind}")),
        ));
    }

    fn log_scoring(&self, time: f64, singles: usize, evaluated: usize) {
        let combos = evaluated - 1 - singles;
        let combos = if combos > 0 {
            format!(" + {combos} combo")
        } else {
            String::new()
        };
        self.detail(format!(
            "Re-scoring complete: {} total ({} evaluated: {singles} single{combos})",
            short(time),
            count(evaluated - 1, "candidate"),
        ));
    }
}

impl Proposed {
    fn change_type(&self) -> &str {
        text(&self.built.change, "type").unwrap_or_default()
    }

    fn candidate(&self) -> Candidate<'_> {
        Candidate {
            change: &self.built.change,
            creature: &self.exported,
        }
    }
}

/// The places of the creatures that beat the first.
fn improvements(evaluated: &[Evaluated]) -> impl Iterator<Item = usize> {
    (1..evaluated.len()).filter(|&at| evaluated[at].score > evaluated[0].score)
}

fn proposed(built: Vec<Built>) -> Result<Vec<Proposed>, Error> {
    let built = built.into_iter().map(|built| {
        let exported = export(&built.creature)?;
        Ok(Proposed { built, exported })
    });
    built.collect()
}

pub(super) fn export(creature: &Creature) -> Result<JsonObject, Error> {
    let refused =
        |cause: String| Error::invalid(format!("the creature cannot be written: {cause}"));
    let text = creature
        .to_json()
        .map_err(|cause| refused(cause.to_string()))?;
    match JsonValue::parse(&text).map_err(|cause| refused(cause.to_string()))? {
        JsonValue::Object(creature) => Ok(creature),
        _ => unreachable!("a creature is an object"),
    }
}

/// An object of the `fields` that are there.
pub(super) fn object<const N: usize>(fields: [(&str, Option<JsonValue>); N]) -> JsonObject {
    let mut object = JsonObject::default();
    for (name, value) in fields {
        if let Some(value) = value {
            object.insert(name, value);
        }
    }
    object
}

pub(super) fn string(text: &str) -> JsonValue {
    JsonValue::String(text.to_string())
}

pub(super) fn text<'a>(object: &'a JsonObject, name: &str) -> Option<&'a str> {
    object.get(name)?.as_str()
}

fn milliseconds(from: Instant) -> f64 {
    from.elapsed().as_secs_f64() * 1000.0
}

/// Such as "1 candidate" or "2 candidates".
fn count(number: usize, what: &str) -> String {
    let s = if number == 1 { "" } else { "s" };
    format!("{number} {what}{s}")
}

/// How often each of `types` is there, by where it first is.
fn tally(types: &[&str], tell: impl Fn(&str, usize) -> String) -> String {
    let mut kinds: Vec<(&str, usize)> = Vec::new();
    for &kind in types {
        match kinds.iter_mut().find(|(known, _)| *known == kind) {
            Some((_, count)) => *count += 1,
            None => kinds.push((kind, 1)),
        }
    }
    let kinds: Vec<_> = kinds
        .into_iter()
        .map(|(kind, count)| tell(kind, count))
        .collect();
    kinds.join(", ")
}
