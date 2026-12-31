//! How many candidates a generation is worth.

use std::collections::VecDeque;

/// How much of the population tuning may fill.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Share {
    /// The share when tuning never helped lately.
    pub min: f64,
    /// The share when it helped every time.
    pub max: f64,
    /// The share while nothing is known yet.
    pub base: f64,
}

impl Default for Share {
    fn default() -> Self {
        Self {
            min: 0.1,
            max: 0.4,
            base: 0.2,
        }
    }
}

/// In which of the last generations tuning made the fittest creature.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcomes {
    window: usize,
    improved: VecDeque<bool>,
}

impl Outcomes {
    /// Knows nothing yet, and will keep the last `window` generations.
    pub fn new(window: usize) -> Self {
        Self {
            window,
            improved: VecDeque::new(),
        }
    }

    /// Add whether tuning improved a generation.
    pub fn record(&mut self, improved: bool) {
        self.improved.push_back(improved);
        if self.improved.len() > self.window {
            self.improved.pop_front();
        }
    }

    /// How often tuning helped, from 0 to 1. `None` while nothing is known.
    pub fn success_rate(&self) -> Option<f64> {
        let known = self.improved.len();
        let improved = self.improved.iter().filter(|improved| **improved).count();
        (known > 0).then_some(improved as f64 / known as f64)
    }

    /// How many candidates to make for a population that is to have `population`
    /// creatures and has `filled` by other means: the share that tuning has earned,
    /// or all that is left when that is more.
    pub fn size(&self, share: &Share, population: usize, filled: usize) -> usize {
        let share = self.success_rate().map_or(share.base, |rate| {
            share.min + rate * (share.max - share.min)
        });
        let earned = (population as f64 * share).ceil() as usize;
        earned.max(population.saturating_sub(filled))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(window: usize, improved: &[bool]) -> Outcomes {
        let mut outcomes = Outcomes::new(window);
        improved
            .iter()
            .for_each(|improved| outcomes.record(*improved));
        outcomes
    }

    #[test]
    fn only_the_last_generations_count() {
        assert_eq!(after(3, &[]).success_rate(), None);
        assert_eq!(after(3, &[true, false]).success_rate(), Some(0.5));
        let rate = after(3, &[false, true, true, true]).success_rate();
        assert_eq!(rate, Some(1.0));
        assert_eq!(after(0, &[true]).success_rate(), None);
    }

    #[test]
    fn success_earns_a_larger_share() {
        let size = |improved: &[bool]| after(10, improved).size(&Share::default(), 50, 50);
        assert_eq!(size(&[]), 10);
        assert_eq!(size(&[false, false]), 5);
        assert_eq!(size(&[true, true]), 20);
        assert_eq!(size(&[true, false]), 13);
    }

    #[test]
    fn what_nothing_else_fills_is_for_tuning() {
        let none = after(10, &[]);
        assert_eq!(none.size(&Share::default(), 50, 10), 40);
        assert_eq!(none.size(&Share::default(), 50, 90), 10);
        assert_eq!(none.size(&Share::default(), 1, 1), 1);
    }
}
