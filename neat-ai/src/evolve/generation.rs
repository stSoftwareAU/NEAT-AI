//! From one generation to the next.

use std::fs;
use std::time::{Duration, Instant};

use neat_core::Creature;
use neat_core::compact_simplify::simplify_creature;
use neat_core::creature_validate::ValidateOptions;
use neat_core::mutate::{MutationOperator, MutationOptions};

use super::breed::{Breeder, Brood};
use super::events::{Happening, SpeciesSummary};
use super::lanes::in_lanes;
use super::member::Member;
use super::mutate::{Round, broken};
use super::results::Merged;
use super::score::Scoring;
use super::state::State;
use super::statistics::{Phases, ScorerTotals, Throughput, Work};
use super::stock::Stock;
use super::unique::score_file;
use super::{approach, first_eight, report};
use crate::breeding::Survivors;
use crate::budget::{self, Allowance};
use crate::colour::Style;
use crate::crispr;
use crate::discovery::log::Log;
use crate::discovery::search::duration::short;
use crate::discovery::search::now;
use crate::error::Error;
use crate::identity::neuron_ids;
use crate::js_text::{number, to_fixed};
use crate::mutation::{Id, Mutations, Report};
use crate::random::Numbers;

#[cfg(test)]
mod tests;

/// What came of a generation.
#[derive(Debug)]
pub(super) struct Step {
    /// The fittest creature. It is a copy with a score, which nothing else changes.
    pub(super) fittest: Member,
    /// The mean score of the creatures that were scored.
    pub(super) average: f64,
    pub(super) phases: Phases,
    pub(super) throughput: Throughput,
    pub(super) scorer: ScorerTotals,
    pub(super) operators: Report,
    /// How many steps the episodes had that were played, on average.
    pub(super) episode_steps: f64,
}

/// What a generation is made of, before it is a population.
#[derive(Default)]
struct Parts {
    elitists: Vec<Member>,
    trained: Vec<Member>,
    tuned: Vec<Member>,
    bred: Vec<Member>,
    edited: Vec<Member>,
}

/// Measures the parts of a generation.
struct Watch(Instant);

impl Watch {
    fn start() -> Self {
        Self(Instant::now())
    }

    /// The milliseconds since it was started, or since the last time.
    fn lap(&mut self) -> f64 {
        let ms = milliseconds(self.0.elapsed());
        self.0 = Instant::now();
        ms
    }
}

fn milliseconds(time: Duration) -> f64 {
    time.as_secs_f64() * 1000.0
}

impl State {
    /// Scores the population and makes the next one out of it.
    ///
    /// The answer is `None` once `go_on` answered `false`. The run then keeps the
    /// population that it had, and what became of its trainings is lost.
    pub(super) fn step(&mut self, go_on: &dyn Fn() -> bool) -> Result<Option<Step>, Error> {
        let start = Instant::now();
        self.generation += 1;
        self.warmup.current += 1.0;
        let name = number(self.warmup.current);
        self.lift_lock()?;

        self.here.at("fitness");
        let mut phases = Phases::default();
        let mut watch = Watch::start();
        let Some(scoring) = self.score(go_on)? else {
            self.notes.warn(format!(
                "[Neat] Generation {name} abandoned past the hard deadline while fitness was in \
                 flight — leaving the population untouched (Issue #4052)"
            ));
            return Ok(None);
        };
        phases.fitness_ms = watch.lap();

        self.here.at("sort");
        let mut parts = Parts::default();
        let (average, to_train) = self.rank(&mut parts)?;
        phases.sort_ms = watch.lap();
        self.here.at("write-scores");
        self.write_scores()?;
        phases.write_scores_ms = watch.lap();
        self.here.at("species");
        let mut stock = self.divide()?;
        phases.speciation_ms = watch.lap();
        self.tell_species(&stock);
        if self.notes.verbose() {
            approach::say_what_changed(&mut self.members, &self.notes);
        }

        let (mut fittest, is_new) = self.crown(&parts.elitists[0])?;
        self.schedule(&fittest, is_new, &to_train, &mut parts)?;
        self.edit(&fittest, &mut parts);
        parts.bred.push(self.connect_more(&parts.elitists[0])?);

        watch.lap();
        self.here.at("fine-tune");
        self.heavy.look();
        parts.tuned = self.tune(&mut fittest, &mut stock, go_on)?;
        let tuning_ms = watch.lap();
        if !go_on() {
            self.notes.warn(format!(
                "[Neat] Generation {name} abandoned past the hard deadline during fine-tune — \
                 leaving the committed population untouched (Issue #4231)"
            ));
            return Ok(None);
        }
        if self.is_past_end() {
            self.notes.info(format!(
                "[Neat] fine-tune reached the run's end time; kept {} candidate(s) (Issue #4231)",
                parts.tuned.len()
            ));
        }

        self.here.at("breeding");
        let room = self.room_for_children(&parts);
        let brood = self.breed(&stock, room, go_on)?;
        phases.breeding_ms = watch.lap();
        phases.breeding_worker_ms = phases.breeding_ms;
        self.here.at("result-processing");
        let mut merged = self.heavy.take_settled().merge(&fittest, &self.notes)?;
        parts.trained = std::mem::take(&mut merged.creatures);
        phases.result_processing_ms = watch.lap();

        let made = match brood {
            Some(brood) => self.complete(parts, brood, &mut stock, room, &mut phases, go_on)?,
            None => None,
        };
        let Some((members, breeding)) = made.filter(|_| go_on()) else {
            self.give_up(&name, &merged);
            return Ok(None);
        };
        self.members = members;
        self.say_trained(&merged);

        let survivors: Vec<Id> = self.members.iter().map(Member::id).collect();
        let operators = self.mutator.mutations.finish(&survivors);
        phases.total_ms = milliseconds(start.elapsed());
        let throughput = self.measure(&phases, &scoring, breeding, start);
        self.notes.detail(|| report::timing(&phases, tuning_ms));
        if let Some(line) = report::operators(&operators) {
            self.notes.detail(|| line);
        }
        let scorer = scoring.totals;
        self.notes
            .detail(|| report::throughput(&throughput, &scorer));

        let score = fittest.score();
        self.warmup.mark(fittest.change());
        fittest.keep_score(score);
        self.fittest = Some(fittest.clone());
        Ok(Some(Step {
            fittest,
            average,
            phases,
            throughput,
            scorer,
            operators,
            episode_steps: scoring.episode_steps,
        }))
    }

    /// Lets the structure of the creatures change once the warm-up is over.
    fn lift_lock(&mut self) -> Result<(), Error> {
        if !self.was_locked || self.warmup.is_locked() {
            return Ok(());
        }
        self.was_locked = false;
        self.drop_zero_weights()?;
        self.notes.info(format!(
            "warm-up: structural lock lifted at currentGeneration={} (warmupGenerations={})",
            number(self.warmup.current),
            number(self.warmup.generations),
        ));
        Ok(())
    }

    /// Puts the best creatures first. Gives the mean score, and the creatures to train.
    fn rank(&mut self, parts: &mut Parts) -> Result<(f64, Vec<Member>), Error> {
        let config = &*self.means.config;
        let scores = self.members.iter();
        let scores: Vec<_> = scores
            .map(|member| member.score().unwrap_or(f64::NAN))
            .collect();
        let survivors = Survivors::of(&scores)?;
        let chosen = |places: &[usize]| -> Vec<_> {
            let members = places.iter().map(|&place| &self.members[place]);
            members.cloned().collect()
        };
        let is_first = self.fittest.is_none();
        parts.elitists = chosen(survivors.elitists(config.elitism as usize, is_first));
        let to_train = chosen(survivors.to_train(config.train_per_gen as usize));
        self.members = chosen(survivors.order());
        Ok((survivors.average(), to_train))
    }

    /// Notes the scores for the runs after this one.
    fn write_scores(&self) -> Result<(), Error> {
        let Some(folder) = &self.means.config.experiment_store else {
            return Ok(());
        };
        let write = |member: &Member| {
            let path = score_file(folder.as_ref(), member.uuid());
            let score = member.score().map_or_else(String::new, number);
            let parent = path.parent().map_or(Ok(()), fs::create_dir_all);
            parent
                .and_then(|()| fs::write(&path, score))
                .map_err(|cause| Error::file(&path, "cannot write the score", cause))
        };
        let threads = self.means.config.threads as usize;
        let written = in_lanes(threads, &self.members, &|| true, |member, _| write(member));
        written.into_iter().flatten().collect()
    }

    /// Divides the creatures into species.
    fn divide(&mut self) -> Result<Stock, Error> {
        let mut stock = Stock::default();
        for member in &self.members {
            let score = member.rank();
            if score.is_finite() {
                stock.add(member);
            } else {
                self.notes.warn(format!(
                    "Creature {} has non-finite score ({}), excluding from genus",
                    first_eight(member.uuid()),
                    number(score),
                ));
            }
        }
        if self.members.is_empty() {
            self.notes.warn("All creatures died, using zombies");
        }
        stock.measure()?;
        self.history.follow(&stock.genus);
        Ok(stock)
    }

    fn tell_species(&self, stock: &Stock) {
        let species = stock.genus.species();
        let summary = species.iter().map(|species| SpeciesSummary {
            species_key: species.key.clone(),
            size: species.statistics.size,
            best_raw_fitness: species.statistics.best,
            mean_raw_fitness: species.statistics.mean,
            adjusted_fitness: species.statistics.adjusted,
        });
        let mut summary: Vec<_> = summary.collect();
        summary.sort_by(|a, b| a.species_key.cmp(&b.species_key));
        self.notes.happened(Happening::SpeciesAdjusted {
            species_count: species.len(),
            compatibility_threshold: self.means.config.genetic_compatibility_threshold,
            species_summary: summary,
        });
    }

    /// Gives a copy of the fittest creature so far, and says whether it is another
    /// one than before. A creature that is just as good does not take its place.
    fn crown(&mut self, best: &Member) -> Result<(Member, bool), Error> {
        let score = best.rank();
        let mut champion = best;
        if let Some(previous) = &self.fittest {
            if previous.rank() > score {
                let refused = "Previous fittest has a higher score than fittest";
                return Err(Error::invalid(refused));
            }
            if previous.rank() == score {
                if previous.uuid() != best.uuid() {
                    self.notes.info(format!(
                        "Fittest creature {} has the same score as previous fittest {} reuse \
                         previous fittest.",
                        first_eight(best.uuid()),
                        first_eight(previous.uuid()),
                    ));
                }
                champion = previous;
            }
        }
        self.plateau.record(score);
        let before = self.fittest.as_ref().map(Member::uuid);
        let is_new = before != Some(champion.uuid());
        if before.is_some() {
            let is_tuned = champion.tag("approach") == Some("fine");
            self.tuned.record(is_tuned && is_new);
        }
        let mut fittest = champion.copy();
        fittest.keep_score(Some(score));
        fittest.set_tag("score", &number(score));
        if fittest.tag("error").is_none_or(str::is_empty) {
            return Err(Error::invalid("No error tag found"));
        }
        Ok((fittest, is_new))
    }

    /// Starts what takes longer than a generation.
    fn schedule(
        &mut self,
        fittest: &Member,
        is_new: bool,
        to_train: &[Member],
        parts: &mut Parts,
    ) -> Result<(), Error> {
        let numbers = &self.numbers;
        let seed = || numbers.step_seed();
        let minutes = Allowance::left(now(), self.ends.end);
        let is_spent = matches!(minutes, Allowance::Spent);
        if is_new {
            if let Some(smaller) = simplified(fittest, numbers.next())? {
                parts.elitists.push(smaller);
            }
            if self.warmup.is_locked() {
                self.notes.detail(|| {
                    format!(
                        "Skipping discovery and replay: seed warm-up structural lock active \
                         (generation {}/{})",
                        number(self.warmup.current),
                        number(self.warmup.generations),
                    )
                });
            } else {
                if !is_spent {
                    self.heavy.search(fittest, minutes, seed);
                }
                if self.means.config.discovery_cache_dir.is_some() {
                    self.heavy.replay(fittest, minutes, seed);
                }
            }
        }
        if !is_spent {
            let minutes = minutes.at_most(self.means.config.training_task_timeout_minutes);
            for source in to_train {
                if self.heavy.trainings() < self.means.config.train_per_gen as usize {
                    self.heavy.train(source, minutes, seed);
                }
            }
        }
        Ok(())
    }

    /// Puts pieces of DNA into the fittest creature, one after the other.
    fn edit(&mut self, fittest: &Member, parts: &mut Parts) {
        let most = self.means.config.max_crisprs_per_generation as usize;
        for _ in 0..self.dna.len() {
            if parts.edited.len() >= most {
                break;
            }
            let piece = &self.dna[self.next_dna];
            self.next_dna = (self.next_dna + 1) % self.dna.len();
            let mut new_uuid = Numbers::uuids(self.numbers.step_seed());
            let base = parts.edited.last().unwrap_or(fittest).creature();
            let structure = base.structure();
            let ids: Vec<_> = neuron_ids(structure).skip(structure.input).collect();
            let edited = piece.dna.as_ref().map_err(Clone::clone);
            let edited = edited.and_then(|dna| crispr::apply(base, Some(&ids), dna, &mut new_uuid));
            match edited {
                Ok(edited) => parts
                    .edited
                    .extend(edited.map(|edited| Member::new(edited.creature))),
                Err(refused) => self.notes.warn(format!(
                    "CRISPR '{}' skipped ({}): {}",
                    piece.name, refused.code, refused.message
                )),
            }
        }
    }

    /// A copy of the `best` creature with some more connections.
    fn connect_more(&self, best: &Member) -> Result<Member, Error> {
        let config = &*self.means.config;
        let mut creature = best.creature().clone();
        creature.clear_memetic();
        let plan = (0..config.creative_thinking_connection_count).map(|_| {
            let is_focused = self.numbers.next() < config.focus_rate;
            let focus = if is_focused { &*config.focus_list } else { &[] };
            let focus = focus.iter().map(|&place| place as usize);
            (MutationOperator::AddConnection, focus.collect())
        });
        let plan: Vec<_> = plan.collect();
        let mut options = MutationOptions::default();
        options.structural_weight_scale = 1.0 / creature.structure().synapses.len().max(1) as f64;
        for (operator, focus) in Mutations::planned(&creature, &plan) {
            let focus = (!focus.is_empty()).then_some(&focus[..]);
            let random = &mut || self.numbers.next();
            creature
                .mutate_with(operator, focus, &options, random)
                .map_err(|cause| broken(&cause))?;
        }
        let rules = ValidateOptions {
            forward_only: creature.structure().forward_only,
            ..ValidateOptions::default()
        };
        creature.validate(&rules).map_err(|cause| broken(&cause))?;
        Ok(Member::new(creature))
    }

    /// How many children there is room for. Each result that waits counts as one
    /// creature, and one place stays free.
    fn room_for_children(&self, parts: &Parts) -> usize {
        let settled = self.heavy.settled();
        let taken = [
            parts.elitists.len(),
            parts.edited.len(),
            parts.tuned.len(),
            parts.bred.len(),
            settled.trained.len(),
            settled.found.len(),
            1,
        ];
        let most = self.means.config.population_size as usize;
        most.saturating_sub(taken.into_iter().sum())
    }

    /// Breeds `count` children.
    fn breed(
        &self,
        stock: &Stock,
        count: usize,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<Brood>, Error> {
        let config = &*self.means.config;
        let count = count as u64;
        let mut places = Vec::new();
        if config.fitness_sharing.enabled && count > 0 {
            let least = config.fitness_sharing.min_species_slots;
            let shares = stock.genus.places(count, least).into_iter();
            places = shares
                .map(|(key, places)| (key.to_owned(), places))
                .collect();
            if config.species_stagnation.enabled {
                self.history.share(&mut places, &config.species_stagnation);
            }
        }
        let threads = config.threads as usize;
        Breeder::new(config, &self.numbers, threads, &self.notes)?
            .breed(stock, count, &places, go_on)
    }

    /// Mutates the children, and makes a population of all the parts in which no two
    /// are the same. Gives the time the children took too, and their number.
    fn complete(
        &mut self,
        mut parts: Parts,
        brood: Brood,
        stock: &mut Stock,
        room: usize,
        phases: &mut Phases,
        go_on: &dyn Fn() -> bool,
    ) -> Result<Option<(Vec<Member>, Work)>, Error> {
        let mut watch = Watch::start();
        let threads = self.means.config.threads as usize;
        let children = brood.children.len();
        let breeding = Work {
            threads,
            busy_ms: brood.busy_ms,
            depth: children,
        };
        parts.bred.extend(brood.children);
        self.learn_spreads(stock);
        self.mutator.round = Round {
            rate: self.mutation_rate(),
            growing: self.warmup.is_growing(),
            by_chance: true,
            parents: brood.parents,
        };
        self.here.at("mutation");
        let changed = self.mutator.mutate(&mut parts.bred, &self.notes, go_on)?;
        if changed.is_none() {
            return Ok(None);
        }
        let mut log = Log::default();
        let species = stock.genus.len();
        self.mutator.mutations.cool(species, &mut log);
        self.notes.add(log);
        phases.mutation_ms = watch.lap();

        self.here.at("deduplication");
        let members = self.assemble(parts, children, room);
        let members = self.keep_one_of_each(members, stock, go_on)?;
        phases.deduplication_ms = watch.lap();
        Ok(members.map(|members| (members, breeding)))
    }

    fn learn_spreads(&mut self, stock: &Stock) {
        if self.mutator.mutations.needs_spreads() {
            let members = stock.members().iter();
            let (uuids, scores): (Vec<_>, Vec<_>) = members
                .map(|member| (member.uuid().to_owned(), member.rank()))
                .unzip();
            self.mutator.mutations.spread(&stock.genus, &uuids, &scores);
        }
    }

    /// How likely a creature is to be mutated: more so when the run gets no further.
    fn mutation_rate(&self) -> f64 {
        let usual = self.means.config.mutation_rate;
        let multiplier = self.plateau.multiplier();
        if multiplier <= 1.0 {
            return usual;
        }
        let rate = (usual * multiplier).min(1.0);
        self.notes.detail(|| {
            let [from, to] = [usual, rate].map(|rate| to_fixed(rate * 100.0, 1));
            format!(
                "[Plateau] Stagnation detected - mutation rate increased from {from}% to {to}% \
                 ({} generations on plateau)",
                self.plateau.generations()
            )
        });
        rate
    }

    /// Puts the parts together, with no more creatures than there should be.
    fn assemble(&self, parts: Parts, children: usize, room: usize) -> Vec<Member> {
        let Parts {
            elitists,
            trained,
            tuned,
            bred,
            edited,
        } = parts;
        let most = self.means.config.population_size as usize;
        let all = budget::Generation {
            elitists: elitists.len(),
            trained: trained.len(),
            fine_tuned: tuned.len(),
            bred: bred.len(),
            dna: edited.len(),
        };
        let kept = all.within(most);
        let mut members = Vec::with_capacity(most);
        for (part, count) in [
            (elitists, kept.elitists),
            (trained, kept.trained),
            (tuned, kept.fine_tuned),
            (bred, kept.bred),
            (edited, kept.dna),
        ] {
            members.extend(part.into_iter().take(count));
        }
        let before = all.elitists + all.trained + all.fine_tuned + all.bred + all.dna;
        let dropped = before - members.len();
        if dropped > 0 {
            self.notes.detail(|| {
                format!(
                    "[PopulationBudget] Dropped {dropped} creature(s) to stay within the \
                     effective population size of {most} (elitists={}, trained={}, fineTuned={}, \
                     bred={} (offspring={children} of breedingTarget={room}), dna={})",
                    all.elitists, all.trained, all.fine_tuned, all.bred, all.dna,
                )
            });
        }
        members
    }

    /// Says what is lost with a generation that did not come to its end.
    fn give_up(&self, name: &str, merged: &Merged) {
        let warn = |text: String| self.notes.warn(text);
        warn(format!(
            "[Neat] Generation {name} abandoned past the hard deadline — discarding its \
             uncommitted population changes"
        ));
        let trainings = merged.trainings.iter().map(|(id, _)| ("Training", id));
        let others = [
            ("Discovery", &merged.discoveries),
            ("Replay", &merged.replays),
        ];
        let others = others
            .into_iter()
            .flat_map(|(what, ids)| ids.iter().map(move |id| (what, id)));
        for (what, id) in trainings.chain(others) {
            warn(format!(
                "{what} {id} discarded: generation abandoned past the hard deadline"
            ));
        }
    }

    fn say_trained(&self, merged: &Merged) {
        for (id, ms) in &merged.trainings {
            let id = self.notes.colours().paint(Style::Blue, id);
            let took = if *ms == 0.0 {
                String::new()
            } else {
                format!("after {}", short(*ms))
            };
            self.notes.info(format!("Training {id} completed {took}"));
        }
    }

    fn measure(
        &mut self,
        phases: &Phases,
        scoring: &Scoring,
        breeding: Work,
        start: Instant,
    ) -> Throughput {
        let fast = Work {
            threads: scoring.work.threads,
            busy_ms: scoring.work.busy_ms + breeding.busy_ms,
            depth: scoring.work.depth.max(breeding.depth),
        };
        let heavy = self.heavy.work_since(start);
        let scored = scoring.totals.scored();
        Throughput {
            scorer_ms: scoring.ms,
            ..Throughput::of(phases, fast, heavy, scored)
        }
    }
}

/// A smaller creature that does the same, if there is one. `draw` picks what goes.
fn simplified(source: &Member, draw: f64) -> Result<Option<Member>, Error> {
    let creature = source.creature();
    // A creature that cannot be made smaller stays as it is.
    let Ok(Some(smaller)) = simplify_creature(creature.structure(), draw) else {
        return Ok(None);
    };
    let mut creature: Creature = creature.clone();
    creature.replace_structure(smaller);
    let mut member = Member::new(creature);
    member.clear_memetic();
    member.set_tag("approach", "simplified");
    member.remove_tag("approach-logged");
    Ok(Some(member))
}
