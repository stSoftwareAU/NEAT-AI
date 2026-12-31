//! The scores of a population.

use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

use super::corpus::Corpus;
use super::fitness::{Entrant, Fitness, Scored, Scores};
use super::judge::{self, Ask};
use super::member::Member;
use super::play;
use super::state::State;
use super::statistics::{ScorerTotals, Work};
use crate::discovery::log::Log;
use crate::error::Error;
use crate::js_text::number;
use crate::mutation::Id;

/// What part of the data a score stands for. A score for all of it has none, or 1.
const FIDELITY: &str = "scoreFidelity";
const LEAST_FIDELITY: f64 = 1e-6;
const MOST_FIDELITY: f64 = 1.0 - 1e-9;

/// The fewest creatures that are scored on all of the data.
const FEWEST: u64 = 2;

/// What scoring a population took.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(super) struct Scoring {
    pub(super) work: Work,
    /// How long it took, in milliseconds.
    pub(super) ms: f64,
    pub(super) totals: ScorerTotals,
    /// How many steps the episodes had that were played, on average.
    pub(super) episode_steps: f64,
}

impl State {
    /// Scores the creatures that have no score, and tells the mutations how all of them
    /// do. Two creatures that are the same are scored once. The answer is `None` once
    /// `go_on` answered `false`, and then no creature has a new score.
    pub(super) fn score(&mut self, go_on: &dyn Fn() -> bool) -> Result<Option<Scoring>, Error> {
        let threads = self.means.config.threads as usize;
        let same = without_score(&self.members);
        let name = |places: &Vec<usize>| &self.members[places[0]];
        let entrants: Vec<_> = same.iter().map(name).collect();
        let mut log = Log::default();
        let scores = match &self.means.corpus {
            Some(corpus) => {
                let scores = self.score_on(corpus, &entrants, &mut log, go_on);
                scores.map(|scores| Some((scores?, 0.0)))
            }
            None => self.hear(&entrants, &mut log, go_on),
        };
        self.notes.add(log);
        let Some((scores, episode_steps)) = scores? else {
            return Ok(None);
        };

        let mut times: HashMap<Id, f64> = HashMap::new();
        for (places, scored) in same.iter().zip(&scores.creatures) {
            for &place in places {
                let member = &mut self.members[place];
                member.set_score(scored.error, scored.score);
                for (name, value) in &scored.tags {
                    member.set_tag(name, value);
                }
            }
            let first = &mut self.members[places[0]];
            if tag_fidelity(first, scored, scores.records) {
                times.insert(first.id(), scored.ms);
            }
        }
        for member in &self.members {
            let id = member.id();
            let mutations = &mut self.mutator.mutations;
            mutations.scored(id, member.rank(), times.get(&id).copied());
        }
        Ok(Some(Scoring {
            work: Work {
                threads,
                busy_ms: scores.library_ms,
                depth: same.len(),
            },
            ms: scores.scoring_ms,
            totals: ScorerTotals {
                generations: 1,
                batch_scorer_invocations: scores.calls,
                creatures_batch_scored: scores.by_program,
                creatures_per_creature_scored: scores.by_library,
            },
            episode_steps,
        }))
    }

    /// Scores the `entrants` on the data in `corpus`.
    fn score_on(
        &self,
        corpus: &Corpus,
        entrants: &[&Member],
        log: &mut Log,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Scores>, Error> {
        let config = &*self.means.config;
        let others = self.members.iter();
        let others = others.filter_map(|member| Some((member.uuid(), member.score()?)));
        let weights = config.output_weights.as_ref();
        let weights: Option<Vec<_>> =
            weights.map(|all| all.iter().map(|&weight| weight as f32).collect());
        let folder = self.means.environment.text("NEAT_AI_RUST_SCORER_TMP_DIR");
        let fitness = Fitness {
            data: &corpus.folder,
            cost: self.means.cost,
            output_weights: weights.as_deref(),
            feedback_loop: config.feedback_loop,
            cost_of_growth: config.cost_of_growth,
            program: &config.rust_scorer,
            temporary: folder.map_or(&corpus.folder, Path::new),
            racing: &config.racing,
            fewest: config.elitism.max(FEWEST) as usize,
            threads: config.threads as usize,
        };
        fitness.score(&named(entrants), &others.collect::<Vec<_>>(), log, go_on)
    }

    /// Scores the `entrants` as the caller says, or by the episodes that they play. Says
    /// how many steps those had, on average.
    fn hear(
        &self,
        entrants: &[&Member],
        log: &mut Log,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<(Scores, f64)>, Error> {
        let start = Instant::now();
        let creatures = entrants
            .iter()
            .map(|member| (member.name(), member.shared()));
        let ask = Ask {
            generation: self.generation,
            creatures: creatures.collect(),
            seeds: self
                .episodes
                .as_ref()
                .map_or_else(Vec::new, |episodes| episodes.seeds.of(self.generation)),
        };
        let threads = self.means.config.threads as usize;
        let played = self
            .episodes
            .as_ref()
            .and_then(|episodes| episodes.play(threads, &ask, log, go_on));
        let mut busy_ms = 0.0;
        let verdicts = match played {
            Some(played) => played?.map(|(verdicts, ms)| {
                busy_ms = ms;
                verdicts
            }),
            None => self.hearing.ask(ask, &self.notes, go_on)?,
        };
        let Some(verdicts) = verdicts else {
            return Ok(None);
        };
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        let mut steps = 0.0;
        if self.episodes.is_some() {
            let names = entrants.iter().map(|member| member.uuid());
            steps = play::tell(self.generation, names, &verdicts, &self.notes);
        }
        let growth = self.means.config.cost_of_growth;
        let mut scores = judge::scores(&named(entrants), verdicts, ms, growth, log);
        scores.library_ms = busy_ms;
        Ok(Some((scores, steps)))
    }
}

fn named<'a>(members: &[&'a Member]) -> Vec<Entrant<'a>> {
    let named = members.iter().map(|member| Entrant {
        name: member.uuid(),
        creature: member.creature(),
    });
    named.collect()
}

/// The places of the creatures without a score. Those that are the same are together.
fn without_score(members: &[Member]) -> Vec<Vec<usize>> {
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut known = HashMap::new();
    let unscored = members.iter().enumerate();
    for (place, member) in unscored.filter(|(_, member)| member.score().is_none()) {
        let group = *known.entry(member.uuid()).or_insert(groups.len());
        if group == groups.len() {
            groups.push(Vec::new());
        }
        groups[group].push(place);
    }
    groups
}

/// Says in its tags what part of the data the score of a creature is for, and answers
/// whether that is all of it.
fn tag_fidelity(member: &mut Member, scored: &Scored, records: u64) -> bool {
    let Some(after) = scored.given_up_after else {
        if member.tag(FIDELITY).is_some() {
            member.set_tag(FIDELITY, "1");
        }
        return true;
    };
    let part = after as f64 / records as f64;
    member.set_tag("racing", &format!("abandoned {after}/{records}"));
    member.set_tag(FIDELITY, &number(part.clamp(LEAST_FIDELITY, MOST_FIDELITY)));
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::evolve::member::tests::small;

    #[test]
    fn creatures_that_are_the_same_are_scored_once() {
        let mut members: Vec<_> = [1.0, 2.0, 1.0, 3.0, 2.0]
            .map(|weight| Member::new(small(weight)))
            .into();
        assert_eq!(without_score(&members), [vec![0, 2], vec![1, 4], vec![3]]);
        members[0].set_score(0.5, 0.5);
        members[1].set_score(f64::INFINITY, f64::NEG_INFINITY);
        assert_eq!(without_score(&members), [vec![2], vec![3], vec![4]]);
    }

    #[test]
    fn a_score_says_what_part_of_the_data_it_is_for() {
        let scored = |given_up_after| Scored {
            error: 0.5,
            score: 0.5,
            ms: 1.0,
            given_up_after,
            tags: Vec::new(),
        };
        let mut member = Member::new(small(1.0));
        assert!(tag_fidelity(&mut member, &scored(None), 200));
        assert_eq!(member.tag(FIDELITY), None);

        for (after, part) in [(50, "0.25"), (0, "0.000001"), (200, "0.999999999")] {
            assert!(!tag_fidelity(&mut member, &scored(Some(after)), 200));
            let race = format!("abandoned {after}/200");
            assert_eq!(member.tag("racing"), Some(&race[..]));
            assert_eq!(member.tag(FIDELITY), Some(part));
        }
        assert!(tag_fidelity(&mut member, &scored(None), 200));
        assert_eq!(member.tag(FIDELITY), Some("1"));
    }
}
