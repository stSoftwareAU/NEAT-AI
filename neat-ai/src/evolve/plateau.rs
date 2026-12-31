//! Tells when the best score of a run has stopped rising.

use crate::options::PlateauDetection;

/// A score this close to 0 has no share of it to rise by.
const NOTHING: f64 = 1e-10;

/// How the best score of a run has moved lately.
#[derive(Debug, Clone, PartialEq)]
pub struct Plateau {
    options: PlateauDetection,
    /// The best scores of the last generations, the newest last.
    scores: Vec<f64>,
    generations: u32,
}

impl Plateau {
    /// Nothing is known yet.
    pub const fn new(options: PlateauDetection) -> Self {
        Self {
            options,
            scores: Vec::new(),
            generations: 0,
        }
    }

    /// Hears the best `score` of a generation.
    pub fn record(&mut self, score: f64) {
        self.scores.push(score);
        if self.scores.len() > self.window() {
            self.scores.remove(0);
        }
        let is_flat = self
            .rate()
            .is_some_and(|rate| rate < self.options.min_improvement_rate);
        self.generations = if is_flat { self.generations + 1 } else { 0 };
    }

    /// How much the score rose over the window, as a share of what it was. `None`
    /// until there have been that many generations.
    pub fn rate(&self) -> Option<f64> {
        if self.scores.len() < self.window() {
            return None;
        }
        let (first, last) = (self.scores.first()?, self.scores.last()?);
        let rise = last - first;
        let base = first.abs();
        Some(if base < NOTHING { rise } else { rise / base })
    }

    /// For how many generations now the score has been flat. This counts whether or
    /// not the options ask for anything to be done about it.
    pub const fn generations(&self) -> u32 {
        self.generations
    }

    /// Whether the score is flat, and the options ask to do something about it.
    pub const fn is_flat(&self) -> bool {
        self.options.enabled && self.generations > 0
    }

    /// What to multiply the rate of mutation by.
    pub fn multiplier(&self) -> f64 {
        let is_rapid = || {
            self.rate()
                .is_some_and(|rate| rate >= self.options.rapid_improvement_rate)
        };
        if self.is_flat() {
            self.options.response_mutation_multiplier
        } else if self.options.enabled && is_rapid() {
            self.options.response_improvement_multiplier
        } else {
            1.0
        }
    }

    const fn window(&self) -> usize {
        self.options.window_size as usize
    }
}

#[cfg(test)]
mod tests;
