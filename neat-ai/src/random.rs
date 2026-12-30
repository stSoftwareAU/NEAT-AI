//! Random numbers from the operating system, and those that follow from a seed.

mod seeded;

use std::sync::{Arc, Mutex, PoisonError};

pub(crate) use seeded::SeededRandom;

/// One row of random numbers for all the parts of one job, on any thread.
#[derive(Debug, Clone)]
pub(crate) struct Numbers {
    seeded: Option<Arc<Mutex<SeededRandom>>>,
}

impl Numbers {
    /// The numbers that follow from `seed`, or new ones each time without one.
    pub(crate) fn new(seed: Option<u32>) -> Self {
        let seeded = seed.map(|seed| Arc::new(Mutex::new(SeededRandom::new(seed))));
        Self { seeded }
    }

    /// The next number from 0 up to 1.
    pub(crate) fn next(&self) -> f64 {
        match &self.seeded {
            Some(random) => random.lock().unwrap_or_else(PoisonError::into_inner).next(),
            None => number(),
        }
    }

    /// What names the parts that a job adds. Its UUIDs are a row of their own, so that
    /// a job draws the same numbers whether it needs any or not.
    pub(crate) fn uuids(seed: Option<u32>) -> impl FnMut() -> String {
        let mut seeded = seed.map(|seed| SeededRandom::new(seed ^ 0x9E37_79B9));
        move || seeded.as_mut().map_or_else(uuid, SeededRandom::uuid)
    }

    /// A seed for one step of the job, from 1 to the highest there is. Without a
    /// seed for the job there is none for a step.
    pub(crate) fn step_seed(&self) -> Option<u32> {
        let seeded = self.seeded.is_some();
        seeded.then(|| (self.next() * f64::from(u32::MAX)) as u32 + 1)
    }
}

fn bytes<const COUNT: usize>() -> [u8; COUNT] {
    let mut bytes = [0; COUNT];
    getrandom::fill(&mut bytes).expect("the operating system has random numbers");
    bytes
}

/// A number from 0 up to 1, as finely spread as `Math.random()`.
pub fn number() -> f64 {
    (u64::from_ne_bytes(bytes()) >> 11) as f64 / (1_u64 << 53) as f64
}

/// A new UUID, of version 4.
pub fn uuid() -> String {
    write_uuid(bytes(), 4)
}

/// The UUID of `version` that holds `bytes`, but for the parts that say so.
pub(crate) fn write_uuid(mut bytes: [u8; 16], version: u8) -> String {
    bytes[6] = bytes[6] & 0x0F | version << 4;
    bytes[8] = bytes[8] & 0x3F | 0x80;
    let digits = format!("{:032x}", u128::from_be_bytes(bytes));
    let [a, b, c, d, e] = [0..8, 8..12, 12..16, 16..20, 20..32].map(|part| &digits[part]);
    format!("{a}-{b}-{c}-{d}-{e}")
}

/// Puts `places` in a random order. `random` gives numbers from 0 up to 1.
pub(crate) fn shuffle(places: &mut [usize], random: &mut dyn FnMut() -> f64) {
    for last in (1..places.len()).rev() {
        places.swap(last, below(last + 1, random));
    }
}

/// Draws a whole number below `end`. `random` gives numbers from 0 up to 1.
pub(crate) fn below(end: usize, random: &mut dyn FnMut() -> f64) -> usize {
    ((random() * end as f64) as usize).min(end - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_from_0_up_to_1_and_differ() {
        let drawn: Vec<_> = (0..100).map(|_| number()).collect();
        assert!(drawn.iter().all(|drawn| (0.0..1.0).contains(drawn)));
        assert!(drawn.iter().any(|&drawn| drawn < 0.5) && drawn.iter().any(|&drawn| drawn >= 0.5));
    }

    #[test]
    fn a_uuid_is_of_version_4() {
        let uuid = uuid();
        let parts: Vec<_> = uuid.split('-').collect();
        let lengths: Vec<_> = parts.iter().map(|part| part.len()).collect();
        assert_eq!(lengths, [8, 4, 4, 4, 12]);
        assert!(
            uuid.bytes()
                .all(|digit| b"0123456789abcdef-".contains(&digit))
        );
        assert!(
            parts[2].starts_with('4') && parts[3].starts_with(['8', '9', 'a', 'b']),
            "{uuid}"
        );
        assert_ne!(uuid, super::uuid());
    }
}
