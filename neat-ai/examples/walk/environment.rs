//! A walker on a line that has to come home, against a wind.

use neat_ai::episodes::{Environment, Fault, Step};

/// How near to home is home.
const HOME: f64 = 0.02;

/// A walker on a line. It sees where it is and how the wind blows, and says how hard to
/// push: from -1 to the left to 1 to the right.
#[derive(Debug, Default)]
pub struct Walk {
    position: f64,
    wind: f64,
}

impl Walk {
    fn show(&self, observation: &mut [f32]) {
        observation[0] = self.position as f32;
        observation[1] = (self.wind * 10.0) as f32;
    }
}

impl Environment for Walk {
    fn observation_len(&self) -> usize {
        2
    }

    fn reset(&mut self, seed: u32, observation: &mut [f32]) -> Result<(), Fault> {
        // One half of the seed says where it starts, and the other half how the wind blows.
        let mixed = seed.wrapping_mul(2_654_435_761);
        self.position = f64::from(mixed >> 16) / 32768.0 - 1.0;
        self.wind = (f64::from(mixed & 0xffff) / 65536.0 - 0.5) * 0.1;
        self.show(observation);
        Ok(())
    }

    fn step(&mut self, output: &[f32], observation: &mut [f32]) -> Result<Step, Fault> {
        let push = f64::from(output[0]).clamp(-1.0, 1.0);
        self.position += push * 0.2 + self.wind;
        self.show(observation);
        Ok(Step {
            reward: -self.position.abs(),
            terminated: self.position.abs() < HOME,
        })
    }

    fn max_steps(&self) -> u32 {
        40
    }
}
