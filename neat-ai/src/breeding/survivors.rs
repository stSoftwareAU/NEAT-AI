use neat_core::parent_choice::FitnessRanking;

use super::refused;
use crate::Error;

/// So many of the first generation live on, unless more are asked for.
const FIRST_ELITISTS: usize = 2;

/// A generation by score, to say who of it lives on.
#[derive(Debug, Clone, PartialEq)]
pub struct Survivors {
    order: Vec<usize>,
    scored: usize,
    average: f64,
}

impl Survivors {
    /// Ranks the creatures with these `scores`. One that is not finite is the lowest.
    pub fn of(scores: &[f64]) -> Result<Self, Error> {
        let ranking = FitnessRanking::new(scores).map_err(refused)?;
        Ok(Self {
            order: ranking.order().to_vec(),
            scored: scores.iter().filter(|score| score.is_finite()).count(),
            average: ranking.total() / scores.len() as f64,
        })
    }

    /// The places of the creatures, best first. Those with equal scores stay as they
    /// were.
    pub fn order(&self) -> &[usize] {
        &self.order
    }

    /// The average of the scores: `-∞` when a creature has none.
    pub fn average(&self) -> f64 {
        self.average
    }

    /// The best, who go into the next generation as they are: `most`, or two of the
    /// `first` generation when that is more.
    pub fn elitists(&self, most: usize, first: bool) -> &[usize] {
        let most = if first {
            most.max(FIRST_ELITISTS)
        } else {
            most
        };
        &self.order[..most.min(self.order.len())]
    }

    /// The best `most` to train. One without a score is not worth it.
    pub fn to_train(&self, most: usize) -> &[usize] {
        &self.order[..most.min(self.scored)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn survivors(scores: &[f64]) -> Survivors {
        Survivors::of(scores).expect("a generation")
    }

    #[test]
    fn the_best_come_first_and_equals_stay_as_they_were() {
        let survivors = survivors(&[1.0, 3.0, f64::NAN, 2.0, 3.0]);
        assert_eq!(survivors.order(), [1, 4, 3, 0, 2]);
        assert_eq!(survivors.average(), f64::NEG_INFINITY);
    }

    #[test]
    fn the_average_is_of_every_score() {
        assert_eq!(survivors(&[1.0, -4.0, 6.0]).average(), 1.0);
    }

    #[test]
    fn a_first_generation_keeps_at_least_two() {
        let survivors = survivors(&[1.0, 2.0, 3.0]);
        assert_eq!(survivors.elitists(1, false), [2]);
        assert_eq!(survivors.elitists(1, true), [2, 1]);
        assert_eq!(survivors.elitists(3, true), [2, 1, 0]);
    }

    #[test]
    fn no_more_live_on_than_there_are() {
        let survivors = survivors(&[1.0]);
        assert_eq!(survivors.elitists(5, false), [0]);
        assert_eq!(survivors.elitists(1, true), [0]);
    }

    #[test]
    fn those_without_a_score_are_not_trained() {
        let survivors = survivors(&[f64::NEG_INFINITY, 1.0, f64::NAN, 2.0]);
        assert_eq!(survivors.to_train(1), [3]);
        assert_eq!(survivors.to_train(4), [3, 1]);
        assert!(survivors.to_train(0).is_empty());
    }

    #[test]
    fn a_generation_has_someone() {
        assert!(Survivors::of(&[]).is_err());
    }
}
