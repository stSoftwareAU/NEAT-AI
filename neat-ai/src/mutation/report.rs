//! What each operator did in a generation, and what became of the creatures it
//! changed.

use neat_core::depth::LayerBucket;
use neat_core::mutate::MutationOperator;
use serde::{Serialize, Serializer};

use super::acceptance::Decisions;
use super::{Id, name};

/// Generations that a creature waits for a score before it is given up.
const MOST_WAITING: u32 = 2;

/// What to know before comparing the operators.
const NOTE: &str = "An offspring carrying several mutations is attributed to every operator \
    applied, so an operator that only ever appears alongside others cannot be credited with an \
    outcome alone — compare soleAttributed against coAttributed before drawing a conclusion.";

/// Where changes were made.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub struct Places {
    /// At neurons that hear nothing but inputs.
    pub input_adjacent: u32,
    /// Between the other two.
    pub mid: u32,
    /// At outputs, or at neurons as deep as any.
    pub output_adjacent: u32,
    /// At no one neuron that is still there.
    pub unknown: u32,
}

impl Places {
    fn count(&mut self, place: Option<LayerBucket>) {
        let count = match place {
            Some(LayerBucket::InputAdjacent) => &mut self.input_adjacent,
            Some(LayerBucket::Mid) => &mut self.mid,
            Some(LayerBucket::OutputAdjacent) => &mut self.output_adjacent,
            _ => &mut self.unknown,
        };
        *count += 1;
    }
}

/// How much scores moved.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[allow(missing_docs)]
pub struct Moves {
    pub count: usize,
    pub min: f64,
    pub median: f64,
    pub max: f64,
}

impl Moves {
    fn of(moves: &[f64]) -> Option<Self> {
        let mut sorted = moves.to_vec();
        sorted.sort_by(f64::total_cmp);
        let (&min, &max) = (sorted.first()?, sorted.last()?);
        let middle = sorted.len() / 2;
        let median = if sorted.len() % 2 == 1 {
            sorted[middle]
        } else {
            f64::midpoint(sorted[middle - 1], sorted[middle])
        };
        let count = sorted.len();
        Some(Self {
            count,
            min,
            median,
            max,
        })
    }
}

/// What one operator did.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// How often it was tried.
    pub proposed: u32,
    /// How often it found nothing to change.
    pub no_change: u32,
    /// How often it changed a creature.
    pub applied: u32,
    /// How often that was taken back.
    pub reverted: u32,
    /// How often a change with it was put to chance and kept.
    pub mcmc_accepted: u32,
    /// How often it was put to chance and not kept.
    pub mcmc_rejected: u32,
    /// The creatures it changed that were scored.
    pub evaluated: u32,
    /// Those of them that lived on.
    pub accepted: u32,
    /// Those that did not.
    pub rejected: u32,
    /// The time their scores took, in milliseconds.
    pub evaluation_ms: f64,
    /// How much their scores moved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score_delta: Option<Moves>,
    /// Those for which that is not known.
    pub delta_unavailable: u32,
    /// Where it was applied.
    pub depth_buckets: Places,
    /// Where, for the creatures that lived on.
    pub accepted_depth_buckets: Places,
    /// Where, for those that did not.
    pub rejected_depth_buckets: Places,
    /// The creatures that no other operator changed.
    pub sole_attributed: u32,
    /// Those that another one changed too.
    pub co_attributed: u32,
    #[serde(skip)]
    moves: Vec<f64>,
}

/// How many changes were put to chance.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[allow(missing_docs)]
pub struct Chance {
    pub proposed: u32,
    pub accepted: u32,
    pub rejected: u32,
}

/// The creatures behind a [`Report`].
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attribution {
    /// Those that were scored.
    pub resolved_offspring: u32,
    /// Those of them that several operators changed.
    pub multi_operator_offspring: u32,
    /// Those that were given up without a score.
    pub discarded_offspring: u32,
    /// The time that the scores took, in milliseconds.
    pub evaluation_ms: f64,
    /// What to know before comparing the operators.
    pub note: &'static str,
}

/// What the operators did in a generation.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Report {
    /// By operator, in the order they were first used.
    #[serde(serialize_with = "by_name")]
    pub operators: Vec<(MutationOperator, Outcome)>,
    /// How chance decided.
    pub mcmc: Chance,
    /// The creatures behind it.
    pub attribution: Attribution,
}

fn by_name<S: Serializer>(
    operators: &[(MutationOperator, Outcome)],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_map(
        operators
            .iter()
            .map(|(operator, outcome)| (name(*operator), outcome)),
    )
}

/// A creature that was changed and has not lived or died yet.
#[derive(Debug, Clone)]
struct Offspring {
    id: Id,
    /// Each operator once, with the place it was last applied.
    operators: Vec<(MutationOperator, Option<LayerBucket>)>,
    /// The score to compare with.
    before: Option<f64>,
    is_scored: bool,
    score: Option<f64>,
    milliseconds: f64,
    generations: u32,
}

/// The count of a generation under way.
#[derive(Debug, Clone, Default)]
pub(super) struct Tally {
    report: Report,
    decisions: Decisions,
    waiting: Vec<Offspring>,
}

impl Tally {
    fn outcome(&mut self, operator: MutationOperator) -> &mut Outcome {
        let operators = &mut self.report.operators;
        let known = operators.iter().position(|(known, _)| *known == operator);
        let place = known.unwrap_or(operators.len());
        if known.is_none() {
            operators.push((operator, Outcome::default()));
        }
        &mut operators[place].1
    }

    /// The operator was tried and found nothing to change.
    pub(super) fn found_nothing(&mut self, operator: MutationOperator) {
        let outcome = self.outcome(operator);
        outcome.proposed += 1;
        outcome.no_change += 1;
    }

    /// The operator changed the creature `id` at `place`. `before` is the score to
    /// compare with.
    pub(super) fn applied(
        &mut self,
        id: Id,
        operator: MutationOperator,
        place: Option<LayerBucket>,
        before: Option<f64>,
    ) {
        let outcome = self.outcome(operator);
        outcome.proposed += 1;
        outcome.applied += 1;
        outcome.depth_buckets.count(place);

        let known = self.waiting.iter().position(|waiting| waiting.id == id);
        let at = known.unwrap_or(self.waiting.len());
        if known.is_none() {
            self.waiting.push(Offspring {
                id,
                operators: Vec::new(),
                before: None,
                is_scored: false,
                score: None,
                milliseconds: 0.0,
                generations: 0,
            });
        }
        let offspring = &mut self.waiting[at];
        offspring.before = offspring
            .before
            .or(before.filter(|score| score.is_finite()));
        let operators = &mut offspring.operators;
        match operators.iter_mut().find(|(known, _)| *known == operator) {
            Some((_, latest)) => *latest = place,
            None => operators.push((operator, place)),
        }
    }

    /// Chance decided on the changes of the creature `id`. When they are not kept,
    /// they were never made.
    pub(super) fn decided(&mut self, id: Id, is_kept: bool) {
        self.decisions.count(is_kept);
        let Some(at) = self.waiting.iter().position(|waiting| waiting.id == id) else {
            return;
        };
        for (operator, _) in self.waiting[at].operators.clone() {
            let outcome = self.outcome(operator);
            if is_kept {
                outcome.mcmc_accepted += 1;
            } else {
                outcome.mcmc_rejected += 1;
                outcome.reverted += 1;
            }
        }
        if !is_kept {
            self.waiting.remove(at);
        }
    }

    /// The creature `id` got a `score`, which took so many `milliseconds`.
    pub(super) fn scored(&mut self, id: Id, score: f64, milliseconds: f64) {
        let Some(offspring) = self.waiting.iter_mut().find(|waiting| waiting.id == id) else {
            return;
        };
        offspring.is_scored = true;
        if milliseconds.is_finite() {
            offspring.milliseconds += milliseconds.max(0.0);
        }
        offspring.score = Some(score)
            .filter(|score| score.is_finite())
            .or(offspring.score);
    }

    /// Ends the generation, of which only `survivors` live on.
    pub(super) fn finish(&mut self, survivors: &[Id]) -> Report {
        for mut offspring in std::mem::take(&mut self.waiting) {
            if offspring.is_scored {
                self.resolve(&offspring, survivors.contains(&offspring.id));
                continue;
            }
            offspring.generations += 1;
            if offspring.generations >= MOST_WAITING {
                self.report.attribution.discarded_offspring += 1;
            } else {
                self.waiting.push(offspring);
            }
        }
        let mut report = std::mem::take(&mut self.report);
        for (_, outcome) in &mut report.operators {
            outcome.score_delta = Moves::of(&std::mem::take(&mut outcome.moves));
        }
        report.attribution.note = NOTE;
        let decisions = std::mem::take(&mut self.decisions);
        report.mcmc = Chance {
            proposed: decisions.proposed(),
            accepted: decisions.accepted,
            rejected: decisions.rejected,
        };
        report
    }

    fn resolve(&mut self, offspring: &Offspring, lives_on: bool) {
        let is_shared = offspring.operators.len() > 1;
        let attribution = &mut self.report.attribution;
        attribution.resolved_offspring += 1;
        attribution.multi_operator_offspring += u32::from(is_shared);
        attribution.evaluation_ms += offspring.milliseconds;
        let moved = offspring.score.zip(offspring.before);

        for &(operator, place) in &offspring.operators {
            let outcome = self.outcome(operator);
            outcome.evaluated += 1;
            outcome.evaluation_ms += offspring.milliseconds;
            if lives_on {
                outcome.accepted += 1;
                outcome.accepted_depth_buckets.count(place);
            } else {
                outcome.rejected += 1;
                outcome.rejected_depth_buckets.count(place);
            }
            match moved {
                Some((after, before)) => outcome.moves.push(after - before),
                None => outcome.delta_unavailable += 1,
            }
            if is_shared {
                outcome.co_attributed += 1;
            } else {
                outcome.sole_attributed += 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use neat_core::mutate::MutationOperator::{AddNeuron, ModifyWeight, SwapNeurons};

    const MID: Option<LayerBucket> = Some(LayerBucket::Mid);

    fn outcome(report: &Report, operator: MutationOperator) -> &Outcome {
        let mut operators = report.operators.iter();
        let found = operators.find(|(known, _)| *known == operator);
        &found.expect("the operator was used").1
    }

    #[test]
    fn a_creature_that_lives_on_counts_for_its_operator() {
        let mut tally = Tally::default();
        tally.applied(1, AddNeuron, MID, Some(-0.5));
        tally.applied(2, AddNeuron, Some(LayerBucket::InputAdjacent), Some(-0.5));
        tally.scored(1, -0.25, 10.0);
        tally.scored(2, -0.75, 20.0);
        let report = tally.finish(&[1, 7]);
        let added = outcome(&report, AddNeuron);
        assert_eq!((added.evaluated, added.accepted, added.rejected), (2, 1, 1));
        assert_eq!((added.sole_attributed, added.co_attributed), (2, 0));
        assert_eq!(added.evaluation_ms, 30.0);
        let mid = Places {
            mid: 1,
            ..Places::default()
        };
        let input = Places {
            input_adjacent: 1,
            ..Places::default()
        };
        let both = Places {
            mid: 1,
            input_adjacent: 1,
            ..Places::default()
        };
        assert_eq!(added.depth_buckets, both);
        assert_eq!(
            (added.accepted_depth_buckets, added.rejected_depth_buckets),
            (mid, input)
        );
        let moves = Moves {
            count: 2,
            min: -0.25,
            median: 0.0,
            max: 0.25,
        };
        assert_eq!(added.score_delta, Some(moves));
        // The next generation starts from nothing.
        let next = tally.finish(&[1]);
        assert_eq!(
            (next.operators.len(), next.attribution.resolved_offspring),
            (0, 0)
        );
    }

    #[test]
    fn a_creature_counts_for_every_operator_that_changed_it() {
        let mut tally = Tally::default();
        tally.applied(1, AddNeuron, MID, Some(0.0));
        tally.applied(1, ModifyWeight, None, Some(9.0));
        tally.applied(1, AddNeuron, None, None);
        tally.scored(1, 1.0, 5.0);
        let report = tally.finish(&[]);
        for operator in [AddNeuron, ModifyWeight] {
            let outcome = outcome(&report, operator);
            assert_eq!((outcome.evaluated, outcome.co_attributed), (1, 1));
            // Compared with the score before the first of them.
            assert_eq!(outcome.score_delta.map(|moves| moves.median), Some(1.0));
            assert_eq!(outcome.rejected_depth_buckets.unknown, 1);
        }
        assert_eq!(outcome(&report, AddNeuron).applied, 2);
        let attribution = &report.attribution;
        assert_eq!(attribution.multi_operator_offspring, 1);
        assert_eq!(attribution.evaluation_ms, 5.0);
    }

    #[test]
    fn a_creature_with_nothing_to_compare_with_has_no_move() {
        let mut tally = Tally::default();
        tally.applied(1, AddNeuron, MID, None);
        tally.applied(2, AddNeuron, MID, Some(1.0));
        tally.scored(1, 1.0, f64::NAN);
        tally.scored(2, f64::NAN, -3.0);
        let report = tally.finish(&[]);
        let added = outcome(&report, AddNeuron);
        assert_eq!((added.evaluated, added.delta_unavailable), (2, 2));
        assert_eq!((added.score_delta, added.evaluation_ms), (None, 0.0));
    }

    #[test]
    fn a_creature_waits_two_generations_for_a_score() {
        let mut tally = Tally::default();
        tally.applied(1, AddNeuron, MID, None);
        tally.applied(2, AddNeuron, MID, None);
        let first = tally.finish(&[]);
        assert_eq!(first.attribution.discarded_offspring, 0);
        assert_eq!(outcome(&first, AddNeuron).applied, 2);
        tally.scored(1, 1.0, 1.0);
        let second = tally.finish(&[1]);
        assert_eq!(second.attribution.discarded_offspring, 1);
        assert_eq!(outcome(&second, AddNeuron).accepted, 1);
        assert_eq!(tally.finish(&[]).attribution.discarded_offspring, 0);
    }

    #[test]
    fn what_chance_refused_was_never_made() {
        let mut tally = Tally::default();
        tally.applied(1, ModifyWeight, None, None);
        tally.decided(1, false);
        tally.applied(2, ModifyWeight, None, None);
        tally.decided(2, true);
        tally.scored(1, 1.0, 1.0);
        let report = tally.finish(&[1]);
        let tuned = outcome(&report, ModifyWeight);
        assert_eq!((tuned.applied, tuned.reverted, tuned.evaluated), (2, 1, 0));
        assert_eq!((tuned.mcmc_accepted, tuned.mcmc_rejected), (1, 1));
        let chance = Chance {
            proposed: 2,
            accepted: 1,
            rejected: 1,
        };
        assert_eq!(report.mcmc, chance);
    }

    #[test]
    fn a_report_reads_as_the_typescript_package_expects() {
        let mut tally = Tally::default();
        tally.found_nothing(SwapNeurons);
        tally.applied(1, AddNeuron, Some(LayerBucket::OutputAdjacent), Some(0.0));
        tally.scored(1, 0.5, 2.0);
        let written = serde_json::to_string(&tally.finish(&[1])).unwrap();
        let start = concat!(
            r#"{"operators":{"SWAP_NODES":{"proposed":1,"noChange":1,"applied":0,"reverted":0,"#,
            r#""mcmcAccepted":0,"mcmcRejected":0,"evaluated":0,"accepted":0,"rejected":0,"#,
            r#""evaluationMs":0.0,"deltaUnavailable":0,"#,
            r#""depthBuckets":{"input-adjacent":0,"mid":0,"output-adjacent":0,"unknown":0},"#,
        );
        assert!(written.starts_with(start), "{written}");
        let moves = r#""scoreDelta":{"count":1,"min":0.5,"median":0.5,"max":0.5},"#;
        assert!(written.contains(moves), "{written}");
        let end = concat!(
            r#""mcmc":{"proposed":0,"accepted":0,"rejected":0},"attribution":{"#,
            r#""resolvedOffspring":1,"multiOperatorOffspring":0,"discardedOffspring":0,"#,
            r#""evaluationMs":2.0,"note":"An offspring carrying several mutations is "#,
        );
        assert!(written.contains(end), "{written}");
    }
}
