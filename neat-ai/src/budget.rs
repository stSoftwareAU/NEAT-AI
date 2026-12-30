//! What an evolution run may spend: until when it goes on, how long one of its
//! training tasks may take, and how many creatures a generation holds.
//!
//! Points in time are in milliseconds since 1970. The caller says what time it is.

const MINUTE: f64 = 60_000.0;

/// The shortest time that is worth training in.
const LEAST_TRAINING: f64 = 1_000.0;

/// When a run of evolution has to stop.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Deadlines {
    /// The run has had its time.
    pub end: f64,
    /// No other generation starts.
    pub overrun: f64,
    /// The work under way is given up.
    pub hard: f64,
    /// The first generation is given up. It may go on past `hard`, for without it
    /// the run has nothing to show.
    pub first_generation: f64,
}

impl Deadlines {
    /// Those of a run that began at `start` and has so many `minutes`. It has none
    /// when `minutes` is not more than 0. No generation starts once the run has taken
    /// its time so many times over as `factor` says, which is 1 unless it is more
    /// than 0.
    pub fn of(start: f64, minutes: f64, factor: f64) -> Option<Self> {
        let given = |number: f64| number.is_finite() && number > 0.0;
        if !given(minutes) {
            return None;
        }
        let time = minutes.max(1.0) * MINUTE;
        let hard = start + (minutes + minutes.clamp(1.0, 15.0)) * MINUTE;
        Some(Self {
            end: start + time,
            overrun: start + time * if given(factor) { factor } else { 1.0 },
            hard,
            first_generation: hard + (4.0 * minutes).min(60.0) * MINUTE,
        })
    }
}

/// How long a training task may take.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Allowance {
    /// As long as it needs.
    Unlimited,
    /// So many minutes.
    Minutes(f64),
    /// The run has less than a minute left, so there is nothing to give.
    Spent,
}

impl Allowance {
    /// What is left at `now` of a run that ends at `end`, if it does, in whole minutes.
    pub fn left(now: f64, end: Option<f64>) -> Self {
        let Some(end) = end else {
            return Self::Unlimited;
        };
        match ((end - now) / MINUTE + 0.5).floor() {
            minutes if minutes >= 1.0 => Self::Minutes(minutes),
            _ => Self::Spent,
        }
    }

    /// The same, but no more than `cap` minutes, which count as whole ones. A cap of 0
    /// is none.
    pub fn at_most(self, cap: f64) -> Self {
        if cap.is_nan() || cap <= 0.0 {
            return self;
        }
        match self {
            Self::Unlimited => Self::Minutes(cap.ceil()),
            Self::Minutes(minutes) => Self::Minutes(minutes.min(cap.ceil())),
            Self::Spent => self,
        }
    }

    /// When a task that starts at `now` has to stop: once this has gone by, or at the
    /// first of the `limits`.
    pub fn deadline(self, now: f64, limits: impl IntoIterator<Item = f64>) -> Option<f64> {
        let own = match self {
            Self::Minutes(minutes) => Some(now + minutes * MINUTE),
            _ => None,
        };
        limits.into_iter().chain(own).reduce(f64::min)
    }
}

/// Whether there is time to train in, from `now` until the `deadline`.
pub fn is_worth_training(now: f64, deadline: Option<f64>) -> bool {
    deadline.is_none_or(|deadline| deadline - now >= LEAST_TRAINING)
}

/// Whether a task has gone on past its `deadline` for longer than the `grace`.
pub fn is_overdue(now: f64, deadline: Option<f64>, grace: f64) -> bool {
    deadline.is_some_and(|deadline| now > deadline + grace)
}

/// How many creatures of each kind go into a generation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Generation {
    /// The best of the last one, as they are.
    pub elitists: usize,
    /// Those that training, discovery and replay gave.
    pub trained: usize,
    /// Variants of the fittest.
    pub fine_tuned: usize,
    /// Children.
    pub bred: usize,
    /// Those with a CRISPR change.
    pub dna: usize,
}

impl Generation {
    /// The same, with no more creatures than `most`. Children go first, for they cost
    /// the least to make. The elitists all stay, even when they are more than `most`.
    pub fn within(mut self, most: usize) -> Self {
        let all = self.elitists + self.trained + self.fine_tuned + self.bred + self.dna;
        let mut excess = all.saturating_sub(most);
        for kind in [
            &mut self.bred,
            &mut self.trained,
            &mut self.fine_tuned,
            &mut self.dna,
        ] {
            let out = excess.min(*kind);
            *kind -= out;
            excess -= out;
        }
        self
    }
}

#[cfg(test)]
mod tests;
