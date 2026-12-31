//! What a generation and a run took, and what they came to.

use serde::Serialize;

/// Shares of all the improvement of a run, to say how soon it was there.
const FRACTIONS: [f64; 4] = [0.25, 0.5, 0.75, 0.9];

const MS_PER_HOUR: f64 = 3_600_000.0;

/// How long the parts of a generation took, in milliseconds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Phases {
    /// Scoring.
    pub fitness_ms: f64,
    /// Breeding, the choice of parents included.
    pub breeding_ms: f64,
    /// Breeding, without what was done beside it.
    pub breeding_worker_ms: f64,
    /// What was done beside breeding.
    pub main_thread_overlap_ms: f64,
    /// Taking up what training and discovery found.
    pub result_processing_ms: f64,
    /// All of it.
    pub total_ms: f64,
    /// Saving the population, when it is saved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint_write_ms: Option<f64>,
    /// Noting the scores on disk.
    pub write_scores_ms: f64,
    /// Changing creatures at random.
    pub mutation_ms: f64,
    /// Replacing creatures that there are two of.
    pub deduplication_ms: f64,
    /// Sorting the creatures into species.
    pub speciation_ms: f64,
    /// Ranking them.
    pub sort_ms: f64,
}

/// How long the parts of all generations took, in milliseconds.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(missing_docs)]
pub struct PhaseTotals {
    pub generations: u32,
    pub total_ms: f64,
    pub fitness_ms: f64,
    pub breeding_ms: f64,
    pub mutation_ms: f64,
    pub deduplication_ms: f64,
    pub speciation_ms: f64,
    pub sort_ms: f64,
    pub write_scores_ms: f64,
    pub checkpoint_write_ms: f64,
    /// What is in none of the others.
    pub other_ms: f64,
}

impl PhaseTotals {
    /// Adds a generation.
    pub fn add(&mut self, phases: &Phases) {
        self.generations += 1;
        self.fitness_ms += phases.fitness_ms;
        self.breeding_ms += phases.breeding_ms;
        self.mutation_ms += phases.mutation_ms;
        self.deduplication_ms += phases.deduplication_ms;
        self.speciation_ms += phases.speciation_ms;
        self.sort_ms += phases.sort_ms;
        self.write_scores_ms += phases.write_scores_ms;
        self.checkpoint_write_ms += phases.checkpoint_write_ms.unwrap_or_default();
    }

    /// The totals of a run that took `total_ms`.
    #[must_use]
    pub fn of_run(mut self, total_ms: f64) -> Self {
        let parts = [
            self.fitness_ms,
            self.breeding_ms,
            self.mutation_ms,
            self.deduplication_ms,
            self.speciation_ms,
            self.sort_ms,
            self.write_scores_ms,
            self.checkpoint_write_ms,
        ];
        self.total_ms = total_ms;
        self.other_ms = (total_ms - parts.iter().sum::<f64>()).max(0.0);
        self
    }
}

/// Which scorer the creatures got their scores from.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScorerTotals {
    /// How many generations there were.
    pub generations: u32,
    /// How often the scorer that is a program of its own was called.
    pub batch_scorer_invocations: usize,
    /// How many creatures it scored.
    pub creatures_batch_scored: usize,
    /// How many the library scored.
    pub creatures_per_creature_scored: usize,
}

impl ScorerTotals {
    /// How many creatures were scored.
    pub const fn scored(&self) -> usize {
        self.creatures_batch_scored + self.creatures_per_creature_scored
    }

    /// Adds those of more generations.
    pub const fn add(&mut self, more: &Self) {
        self.generations += more.generations;
        self.batch_scorer_invocations += more.batch_scorer_invocations;
        self.creatures_batch_scored += more.creatures_batch_scored;
        self.creatures_per_creature_scored += more.creatures_per_creature_scored;
    }
}

/// How busy one kind of thread was in a generation.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Work {
    /// How many threads there are for it.
    pub threads: usize,
    /// How long they worked together, in milliseconds.
    pub busy_ms: f64,
    /// The most tasks that there were at a time.
    pub depth: usize,
}

impl Work {
    fn idle_ms(&self, total_ms: f64) -> f64 {
        (self.threads as f64 * total_ms - self.busy_ms).max(0.0)
    }

    /// About how long the tasks waited for a thread.
    fn wait_ms(&self) -> f64 {
        if self.threads == 0 || self.depth <= self.threads {
            return 0.0;
        }
        let waiting = (self.depth - self.threads) as f64;
        (self.busy_ms * waiting / (2.0 * self.depth as f64)).round()
    }
}

/// How much was done in a generation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(missing_docs)]
pub struct Throughput {
    pub wall_clock_ms: f64,
    pub non_fitness_ms: f64,
    pub generations_per_hour: f64,
    /// The threads that score and breed.
    pub fast_busy_ms: f64,
    pub fast_idle_ms: f64,
    pub fast_queue_max_depth: usize,
    pub fast_wait_ms: f64,
    /// The threads that train and discover.
    pub heavy_busy_ms: f64,
    pub heavy_idle_ms: f64,
    pub heavy_queue_max_depth: usize,
    pub heavy_wait_ms: f64,
    pub scored_creature_count: usize,
    pub scorer_ms: f64,
    pub creatures_per_sec: f64,
    /// Parents that could not be used.
    pub corrupt_parent_skips: usize,
}

impl Throughput {
    /// Measures a generation that took what `phases` says, in which `scored`
    /// creatures got a score.
    pub fn of(phases: &Phases, fast: Work, heavy: Work, scored: usize) -> Self {
        let (total, fitness) = (phases.total_ms, phases.fitness_ms);
        let rate = |count: f64, ms: f64| if ms > 0.0 { count / ms } else { 0.0 };
        Self {
            wall_clock_ms: total,
            non_fitness_ms: (total - fitness).max(0.0),
            generations_per_hour: rate(MS_PER_HOUR, total),
            fast_busy_ms: fast.busy_ms,
            fast_idle_ms: fast.idle_ms(total),
            fast_queue_max_depth: fast.depth,
            fast_wait_ms: fast.wait_ms(),
            heavy_busy_ms: heavy.busy_ms,
            heavy_idle_ms: heavy.idle_ms(total),
            heavy_queue_max_depth: heavy.depth,
            heavy_wait_ms: heavy.wait_ms(),
            scored_creature_count: scored,
            creatures_per_sec: rate(scored as f64 * 1000.0, fitness),
            ..Self::default()
        }
    }
}

/// A better score than any before it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    /// The generation it was found in.
    pub generation: u32,
    /// How long after the start of the run, in milliseconds.
    pub time_ms: f64,
    /// How many creatures had been scored by then.
    pub scored_count: usize,
    /// The score.
    pub score: f64,
}

/// When a run had made so much of its improvement.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Milestone {
    /// How much of it.
    pub fraction: f64,
    /// The first score that is as good.
    #[serde(flatten)]
    pub point: Point,
}

/// How the best score of a run rose.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(missing_docs)]
pub struct Improvement {
    pub initial_score: f64,
    pub final_score: f64,
    pub total_improvement: f64,
    pub milestones: Vec<Milestone>,
}

impl Improvement {
    /// Reads it from every better score of a run, in order.
    pub fn of(points: &[Point]) -> Self {
        let (Some(first), Some(last)) = (points.first(), points.last()) else {
            return Self::default();
        };
        let rise = last.score - first.score;
        let reached = |fraction: f64| {
            let target = first.score + fraction * rise;
            points
                .iter()
                .find(|point| rise > 0.0 && point.score >= target)
                .map(|&point| Milestone { fraction, point })
        };
        Self {
            initial_score: first.score,
            final_score: last.score,
            total_improvement: rise,
            milestones: FRACTIONS.into_iter().filter_map(reached).collect(),
        }
    }
}

#[cfg(test)]
mod tests;
