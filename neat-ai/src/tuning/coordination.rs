//! Changing a neuron's bias and the weights into it without one undoing the
//! other.

use super::step::sign;

/// How much is left of a change that works against a larger one.
const HELD_BACK: f64 = 0.2;

/// What a bias or weight is, and what it is to become.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Change {
    pub now: f64,
    pub next: f64,
}

impl Change {
    fn by(&self) -> f64 {
        self.next - self.now
    }

    fn hold_back(&mut self) {
        if self.by() != 0.0 {
            self.next = self.now + self.by() * HELD_BACK;
        }
    }
}

/// Where `bias` and the sum of `weights` are to move in opposite directions, hold
/// back the one that moves less. With the same distance that is the bias.
pub(super) fn coordinate(bias: &mut Change, weights: &mut [Change]) {
    let with_weights = weights.iter().fold(0.0, |sum, weight| sum + weight.by());
    let direction = sign(bias.by());
    if direction == 0.0 || direction != -sign(with_weights) {
        return;
    }
    if bias.by().abs() <= with_weights.abs() {
        bias.hold_back();
    } else {
        weights.iter_mut().for_each(Change::hold_back);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn coordinated(bias: f64, weights: &[f64]) -> (f64, Vec<f64>) {
        let from_0 = |next: f64| Change { now: 0.0, next };
        let mut bias = from_0(bias);
        let mut weights: Vec<_> = weights.iter().copied().map(from_0).collect();
        coordinate(&mut bias, &mut weights);
        (
            bias.next,
            weights.iter().map(|weight| weight.next).collect(),
        )
    }

    #[test]
    fn changes_that_do_not_oppose_each_other_stay() {
        for (bias, weights) in [
            (0.0, vec![1.0, 0.0]),
            (1.0, vec![]),
            (1.0, vec![0.0]),
            (1.0, vec![2.0, -0.5]),
            (1.0, vec![2.0, -2.0]),
            (-1.0, vec![-3.0]),
        ] {
            assert_eq!(coordinated(bias, &weights), (bias, weights));
        }
    }

    #[test]
    fn the_one_that_moves_less_is_held_back() {
        assert_eq!(coordinated(1.0, &[-3.0, 1.0]), (0.2, vec![-3.0, 1.0]));
        assert_eq!(coordinated(-1.0, &[1.0]), (-0.2, vec![1.0]));
        assert_eq!(
            coordinated(5.0, &[-3.0, 0.0, 1.0]),
            (5.0, vec![-3.0 * 0.2, 0.0, 0.2])
        );
    }
}
