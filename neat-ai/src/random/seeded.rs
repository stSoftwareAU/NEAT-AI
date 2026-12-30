//! Random numbers that are the same each time.
//!
//! These are the numbers that the TypeScript package draws for the same seed.
//! It is xoshiro256** started by SplitMix64, with one difference that has to
//! stay for the choices to stay: [`multiply`] loses a carry.

use super::write_uuid;

#[derive(Debug, Clone)]
pub(crate) struct SeededRandom {
    state: [u64; 4],
}

impl SeededRandom {
    pub(crate) fn new(seed: u32) -> Self {
        let mut at = u64::from(seed);
        let state = std::array::from_fn(|_| {
            at = at.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = at;
            z = multiply(z ^ (z >> 30), 0xBF58_476D_1CE4_E5B9);
            z = multiply(z ^ (z >> 27), 0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        });
        Self { state }
    }

    /// The next number from 0 up to 1.
    pub(crate) fn next(&mut self) -> f64 {
        let [s0, s1, s2, s3] = &mut self.state;
        let answer = multiply(multiply(*s1, 5).rotate_left(7), 9);
        let shifted = *s1 << 17;
        *s2 ^= *s0;
        *s3 ^= *s1;
        *s1 ^= *s2;
        *s0 ^= *s3;
        *s2 ^= shifted;
        *s3 = s3.rotate_left(45);
        (answer >> 11) as f64 / (1_u64 << 53) as f64
    }

    /// The next UUID, of version 4.
    pub(crate) fn uuid(&mut self) -> String {
        let mut bytes = [0; 16];
        for part in bytes.as_chunks_mut::<4>().0 {
            let word = (self.next() * 2.0_f64.powi(32)) as u32;
            *part = word.to_be_bytes();
        }
        write_uuid(bytes, 4)
    }

    /// `count` different numbers below `below`, smallest first.
    pub(crate) fn pick(&mut self, below: usize, count: usize) -> Vec<usize> {
        let mut available: Vec<_> = (0..below).collect();
        let mut picked: Vec<_> = (0..count)
            .map(|_| {
                let at = (self.next() * available.len() as f64) as usize;
                available.swap_remove(at)
            })
            .collect();
        picked.sort_unstable();
        picked
    }
}

/// `a * b`, as it was first written: in parts of 16 bits, where what the second
/// part carries into the upper half is lost.
fn multiply(a: u64, b: u64) -> u64 {
    let part = |number: u64, at: u32| (number >> (16 * at)) & 0xFFFF;
    let [a0, a1, a2, a3] = std::array::from_fn(|at| part(a, at as u32));
    let [b0, b1, b2, b3] = std::array::from_fn(|at| part(b, at as u32));
    let low = a0 * b0;
    let middle = ((low >> 16) + a1 * b0 + a0 * b1) & 0xFFFF_FFFF;
    let top = a3 * b0 + a2 * b1 + a1 * b2 + a0 * b3;
    let high = (middle >> 16) + a2 * b0 + a1 * b1 + a0 * b2 + ((top & 0xFFFF) << 16);
    (high << 32) | ((middle & 0xFFFF) << 16) | (low & 0xFFFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Recorded from the TypeScript that this replaced.
    #[test]
    fn the_numbers_are_those_that_were_always_drawn() {
        let mut random = SeededRandom::new(1731);
        let drawn: Vec<_> = (0..6).map(|_| random.next()).collect();
        assert_eq!(
            drawn,
            [
                0.4136727593570141,
                0.8131002179787034,
                0.04533472191287269,
                0.8306920257014264,
                0.573753003630263,
                0.9359655404694097
            ]
        );
    }

    /// What the TypeScript's `randomUUID` gives after `createSeededRng(1)`, whose
    /// UUIDs come from a stream of their own.
    #[test]
    fn a_uuid_is_the_one_that_the_typescript_draws() {
        let mut random = SeededRandom::new(1 ^ 0x9E37_79B9);
        assert_eq!(random.uuid(), "22cc5f60-d5e8-45ca-b173-1dc5fdab3ecd");
        assert_eq!(random.uuid(), "622654d4-abbc-4072-bcb1-7b7bdaca758d");
    }

    #[test]
    fn a_pick_holds_no_number_twice() {
        let mut random = SeededRandom::new(1731);
        for _ in 0..50 {
            let picked = random.pick(5, 3);
            assert_eq!(picked.len(), 3);
            assert!(picked.windows(2).all(|pair| pair[0] < pair[1]));
            assert!(picked[2] < 5);
        }
    }
}
