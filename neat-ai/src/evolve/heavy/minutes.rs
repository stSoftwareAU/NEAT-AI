//! How long a search may record, and how long it may analyse. All in minutes.

use crate::js_text::trim;
use crate::options::Environment;

#[cfg(test)]
mod tests;

/// The largest whole number that a JavaScript number holds exactly.
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// When the task that this process works for has to be done, in seconds since the Unix
/// epoch.
const TASK_DEADLINE: &str = "GRQ_TASK_DEADLINE_EPOCH";
/// The most seconds that such a task gets.
const TASK_LIMIT: &str = "GRQ_TASK_MAX_SECONDS";

/// The least and the most that recording a creature takes.
const RECORDING: (f64, f64) = (0.5, 10.0);
/// Half a minute is the least that a step is worth starting for.
const LEAST: f64 = 0.5;

/// How long recording takes for a creature with so many neurons, the inputs included,
/// and so many synapses. It grows with their number, but ever slower, and gets to the
/// most at 1,000 neurons with 10,000 synapses.
pub(super) fn for_size(neurons: usize, synapses: usize) -> f64 {
    let size = |neurons: f64, synapses: f64| 1.0 + neurons * (synapses + 1.0).ln();
    let share = size(neurons as f64, synapses as f64).ln() / size(1_000.0, 10_000.0).ln();
    let (least, most) = RECORDING;
    least + (most - least) * share.clamp(0.0, 1.0)
}

/// What a search may take in all.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Budget {
    pub minutes: f64,
    /// Whether that is less than the run gave it, as its task has to be done sooner.
    pub is_cut: bool,
}

impl Budget {
    /// The `given` minutes, or what is `left` of the task when that is less.
    pub(super) fn of(given: f64, left: Option<f64>) -> Self {
        let given = given.max(0.0);
        match left.filter(|&left| left < given) {
            Some(left) => Self {
                minutes: left.max(0.0),
                is_cut: true,
            },
            None => Self {
                minutes: given,
                is_cut: false,
            },
        }
    }

    /// Divides it. Recording takes no longer than `recording`, and analysing no longer
    /// than `analysis`. Each has half a minute at least, unless there is less than one
    /// for both.
    pub(super) fn divide(self, recording: f64, analysis: f64) -> Parts {
        let all = self.minutes;
        let least = if all < 2.0 * LEAST { 0.0 } else { LEAST };
        let most_recording = if least == 0.0 { all / 2.0 } else { all - LEAST };
        let recording = recording.max(0.0).min(most_recording).max(least);
        let analysis = analysis.max(0.0).min(all - recording).max(least);
        Parts {
            recording,
            analysis,
        }
    }
}

/// How long each step of a search may take.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Parts {
    pub recording: f64,
    pub analysis: f64,
}

/// What is left at `now`, in milliseconds since the Unix epoch, of the task that this
/// process works for, if the environment says when that has to be done.
pub(super) fn left_of_task(environment: &Environment, now: f64) -> Option<f64> {
    let seconds = |name| {
        let text = trim(environment.text(name)?);
        let is_whole = text.bytes().all(|byte| byte.is_ascii_digit());
        let seconds = is_whole.then(|| text.parse::<u64>().ok()).flatten()?;
        ((1..=MAX_SAFE_INTEGER).contains(&seconds)).then_some(seconds as f64)
    };
    let left = seconds(TASK_DEADLINE)? - now / 1_000.0;
    let left = seconds(TASK_LIMIT).map_or(left, |most| left.min(most));
    Some((left / 60.0).max(0.0))
}
