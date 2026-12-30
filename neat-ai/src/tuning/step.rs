//! How far a bias or weight moves.

use neat_core::Momentum;

/// How far apart the values are that tuning tries.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StepSize {
    /// The step when the two scores are nearly the same.
    pub min: f64,
    /// The largest step there is.
    pub max: f64,
    /// How much the step grows with the difference between the scores.
    pub error_scale: f64,
}

impl Default for StepSize {
    fn default() -> Self {
        Self {
            min: 1e-7,
            max: 1e-3,
            error_scale: 10.0,
        }
    }
}

impl StepSize {
    /// The smallest step, whatever the scores.
    pub const FIXED: Self = Self {
        min: 1e-7,
        max: 1e-3,
        error_scale: 0.0,
    };

    /// The step between creatures whose scores differ by `error`.
    pub fn at(&self, error: f64) -> f64 {
        let error = error.abs();
        let step = self.min * (1.0 + self.error_scale * (error / (1.0 + error)));
        step.min(self.max)
    }
}

/// How the values of one pair of creatures are moved.
#[derive(Debug, Clone, Copy)]
pub(super) struct Way {
    pub forward_only: bool,
    pub backtrack: bool,
    pub step: f64,
}

impl Way {
    /// A new value for one that is `now` and was `before` in the other creature.
    /// It stays what it is when the two are closer than a step.
    ///
    /// The value is a whole number of steps, and never the one it was.
    pub(super) fn next(
        &self,
        now: f64,
        before: f64,
        momentum: Option<Momentum>,
        random: &mut dyn FnMut() -> f64,
    ) -> f64 {
        let moved = now - before;
        let within_reach = moved.abs() >= self.step - self.step / 10.0;
        if !within_reach {
            return now;
        }
        let scale = if self.backtrack { 1.0 } else { 2.0 };
        let mut delta = if self.forward_only {
            moved * random() * scale
        } else {
            moved * random() * (scale + 1.0) - moved
        };
        if let Some(Momentum {
            factor,
            suggested_direction: direction,
        }) = momentum
        {
            if factor > 1.0 && direction != 0.0 {
                if sign(delta) == direction {
                    delta *= factor;
                } else if random() < 0.5 {
                    delta = delta.abs() * direction + (factor - 1.0) * moved.abs() * direction;
                }
            } else if factor < 1.0 {
                delta *= factor;
            }
        }
        let mut steps = round((now + delta) / self.step);
        if steps == round(now / self.step) {
            steps += sign(delta);
        }
        steps * self.step
    }
}

/// `Math.sign(value)`.
pub(super) fn sign(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value.signum() }
}

/// `Math.round(value)`: a half goes up, also below zero.
fn round(value: f64) -> f64 {
    let below = value.floor();
    if value - below >= 0.5 {
        below + 1.0
    } else {
        below
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_and_signs_are_javascripts() {
        let rounded = [0.5, -0.5, -1.5, 2.4, 0.499_999_999_999_999_94].map(round);
        assert_eq!(rounded, [1.0, 0.0, -1.0, 2.0, 0.0]);
        assert_eq!([0.0, -0.0, 3.0, -0.1].map(sign), [0.0, 0.0, 1.0, -1.0]);
    }

    #[test]
    fn the_step_grows_with_the_error_up_to_the_largest() {
        let size = StepSize::default();
        assert_eq!(size.at(0.0), 1e-7);
        assert_eq!(size.at(1.0), size.at(-1.0));
        assert!((size.at(1.0) - 6e-7).abs() < 1e-20);
        let coarse = StepSize {
            error_scale: 1e6,
            ..size
        };
        assert_eq!(coarse.at(1.0), 1e-3);
        assert_eq!(StepSize::FIXED.at(1.0), 1e-7);
    }

    #[test]
    fn values_closer_than_a_step_stay_and_draw_nothing() {
        let way = Way {
            forward_only: true,
            backtrack: false,
            step: 0.1,
        };
        let mut none = || panic!("nothing to draw for");
        assert_eq!(way.next(1.0, 0.95, None, &mut none), 1.0);
    }

    #[test]
    fn momentum_carries_a_value_on_or_turns_it() {
        let way = Way {
            forward_only: true,
            backtrack: true,
            step: 0.125,
        };
        let next = |factor, direction, draws: &[f64]| {
            let mut draws = draws.iter();
            let momentum = Momentum {
                factor,
                suggested_direction: direction,
            };
            let next = way.next(2.0, 1.0, Some(momentum), &mut || *draws.next().unwrap());
            assert_eq!(draws.len(), 0, "all drawn");
            next
        };
        assert_eq!(next(1.0, 1.0, &[0.5]), 2.5);
        assert_eq!(next(2.0, 1.0, &[0.5]), 3.0);
        assert_eq!(next(2.0, -1.0, &[0.5, 0.4]), 0.5);
        assert_eq!(next(2.0, -1.0, &[0.5, 0.6]), 2.5);
        assert_eq!(next(0.5, -1.0, &[0.5]), 2.25);
        // Too little to reach the next step, so it takes that step all the same.
        assert_eq!(next(1.0, 1.0, &[0.01]), 2.125);
    }
}
