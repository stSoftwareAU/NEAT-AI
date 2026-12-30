//! Which creature to tune once more in the direction it came from.

/// Scores no further apart than this are the same.
const SAME: f64 = 1e-12;

/// The score of a creature, and the one it had before the changes it remembers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Past {
    pub score: f64,
    pub before: f64,
}

impl Past {
    /// The score, plus what may be won by going on, or by going back when the
    /// changes made it worse.
    fn promise(&self) -> f64 {
        let won = self.score - self.before;
        self.score + if won > 0.0 { won } else { won.abs() * 0.5 }
    }
}

/// Choose one of `creatures`, most often one that promises much. Those that the
/// changes made no difference to are left out, and so are those with a score that
/// is not finite.
pub(super) fn choose(creatures: &[Past], random: &mut dyn FnMut() -> f64) -> Option<usize> {
    let mut promising: Vec<(usize, f64)> = creatures
        .iter()
        .enumerate()
        .filter(|(_, past)| {
            let won = past.score - past.before;
            won.is_finite() && won.abs() > SAME
        })
        .map(|(place, past)| (place, past.promise()))
        .collect();
    promising.sort_by(|(_, a), (_, b)| b.total_cmp(a));
    front(promising.len(), random).map(|at| promising[at].0)
}

/// Choose one of `count` places, most often one near the front.
pub(super) fn front(count: usize, random: &mut dyn FnMut() -> f64) -> Option<usize> {
    let last = count.checked_sub(1)?;
    Some(((count as f64 * random() * random()) as usize).min(last))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn past((score, before): (f64, f64)) -> Past {
        Past { score, before }
    }

    #[test]
    fn the_most_promising_comes_first() {
        let creatures = [(1.0, 0.9), (0.0, 4.0), (1.0, 0.0), (1.5, 1.5)].map(past);
        let chosen = |draw: f64| choose(&creatures, &mut || draw);
        // Promises 1.1, 2 and 2: the same promise keeps the order they came in.
        assert_eq!(chosen(0.0), Some(1));
        assert_eq!(chosen(0.6), Some(2));
        assert_eq!(chosen(0.99), Some(0));
    }

    #[test]
    fn a_score_of_0_counts_and_one_that_is_not_finite_does_not() {
        let choose = |pasts: &[(f64, f64)]| {
            let pasts: Vec<_> = pasts.iter().copied().map(past).collect();
            choose(&pasts, &mut || 0.0)
        };
        assert_eq!(choose(&[(0.0, -1.0)]), Some(0));
        let not_finite = [
            (f64::NEG_INFINITY, 1.0),
            (1.0, f64::NAN),
            (1.0, 1.0 + 1e-13),
        ];
        assert_eq!(choose(&not_finite), None);
        assert_eq!(choose(&[]), None);
    }
}
