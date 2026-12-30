//! How long the parts of a search may take.

/// How many chunks a pass gets to warm up. The first are often the slowest,
/// because the GPU driver has yet to compile its programs.
pub(super) const WARM_UP: usize = 2;

/// How many times its budget a chunk may take while warming up.
pub(super) const WARM_UP_FACTOR: f64 = 5.0;

/// How long to wait for a step, from `now`, before it is left behind: until
/// `grace` after the `deadline`, or after `most` if that is sooner.
pub(super) fn patience(now: f64, deadline: f64, grace: f64, most: Option<f64>) -> f64 {
    let left = (deadline - now).max(0.0);
    (left.min(most.unwrap_or(f64::INFINITY)) + grace).max(1.0)
}

/// What to do after a chunk that took more than its budget while warming up.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct WarmUp {
    /// The most that it might have taken.
    pub(super) allowance: f64,
    /// What the chunks still to come need.
    pub(super) for_the_rest: f64,
    /// Why to stop, if it is time to.
    pub(super) stop: Option<&'static str>,
}

impl WarmUp {
    /// `took` is how long the chunk ran, `budget` how long it had, `chunks` how
    /// many are still to come, and `left` the time there is for them.
    pub(super) fn new(took: f64, budget: f64, chunks: usize, left: f64) -> Self {
        let allowance = budget * WARM_UP_FACTOR;
        let for_the_rest = budget * chunks as f64;
        let stop = if took > allowance {
            Some("over_allowance")
        } else if chunks > 0 && left < for_the_rest {
            Some("insufficient_remaining")
        } else {
            None
        };
        Self {
            allowance,
            for_the_rest,
            stop,
        }
    }
}

/// How many neurons a search may look at, in all and at a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Footprint {
    /// How many neurons to choose for a pass.
    pub(super) neurons: usize,
    /// How many of them to analyse at a time. 0 is all of them.
    pub(super) chunk: usize,
}

/// How many neurons to analyse at a time when memory is short.
const SMALL_CHUNK: usize = 4;

impl Footprint {
    /// The smallest that is still worth running.
    pub(super) fn smallest(self) -> Self {
        let small = self.chunk > 0 && self.chunk <= SMALL_CHUNK;
        Self {
            neurons: self.neurons.div_ceil(4).max(1),
            chunk: if small { self.chunk } else { SMALL_CHUNK },
        }
    }

    /// What changes on the way to `other`, for the log.
    pub(super) fn changes(self, other: Self) -> String {
        let mut changes = vec![];
        if other.neurons < self.neurons {
            changes.push(format!("maxNeurons {}->{}", self.neurons, other.neurons));
        }
        if other.chunk != self.chunk {
            let chunk = match self.chunk {
                0 => "unbounded".to_string(),
                chunk => chunk.to_string(),
            };
            changes.push(format!("chunkSize {chunk}->{}", other.chunk));
        }
        if changes.is_empty() {
            return "already at minimal footprint".to_string();
        }
        format!("minimal footprint: {}", changes.join(", "))
    }
}

#[cfg(test)]
mod tests {
    use super::Footprint;

    /// What is left of `neurons`, `chunk` at a time, and what the log says.
    fn small(neurons: usize, chunk: usize) -> (usize, usize, String) {
        let all = Footprint { neurons, chunk };
        let smallest = all.smallest();
        (smallest.neurons, smallest.chunk, all.changes(smallest))
    }

    #[test]
    fn little_memory_leaves_a_quarter_of_the_neurons_and_four_at_a_time() {
        for (neurons, chunk, left, at_a_time, changes) in [
            (
                16,
                32,
                4,
                4,
                "minimal footprint: maxNeurons 16->4, chunkSize 32->4",
            ),
            (
                9,
                5,
                3,
                4,
                "minimal footprint: maxNeurons 9->3, chunkSize 5->4",
            ),
            (
                12,
                0,
                3,
                4,
                "minimal footprint: maxNeurons 12->3, chunkSize unbounded->4",
            ),
            (8, 4, 2, 4, "minimal footprint: maxNeurons 8->2"),
            (8, 2, 2, 2, "minimal footprint: maxNeurons 8->2"),
        ] {
            let expected = (left, at_a_time, changes.to_string());
            assert_eq!(small(neurons, chunk), expected, "{neurons}, {chunk}");
        }
    }

    #[test]
    fn one_neuron_at_a_time_is_as_little_as_it_gets() {
        let expected = (1, 1, "already at minimal footprint".to_string());
        assert_eq!(small(1, 1), expected);
    }
}
