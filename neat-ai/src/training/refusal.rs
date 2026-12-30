//! What the trainer cannot do.

use neat_ai_backpropagation::{OUTPUT_WEIGHTS_COSTS, TrainCost};

use crate::js_text::number;

/// The costs the trainer can measure with.
pub const COSTS: [TrainCost; 3] = [TrainCost::Mse, TrainCost::Mae, TrainCost::Rmse];

/// The parts of a request that can rule the trainer out.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Candidacy<'a> {
    /// Whether the creature is feed-forward only.
    pub forward_only: bool,
    /// The share of neurons to drop, when asked for.
    pub dropout_rate: Option<f64>,
    /// The name of the gradient orthogonalisation, when asked for.
    pub gradient_orthogonalisation: Option<&'a str>,
    /// Whether outputs are fed back as inputs.
    pub feedback_loop: bool,
    /// The share of neurons to update, when asked for.
    pub sparse_ratio: Option<f64>,
}

/// Why the trainer cannot take a request.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Refusal {
    /// Dropout was asked for, at this rate.
    Dropout(f64),
    /// Muon gradient orthogonalisation was asked for.
    Muon,
    /// The creature is recurrent.
    Recurrent,
    /// A feedback loop was asked for.
    FeedbackLoop,
    /// Sparse training was asked for, at this ratio.
    Sparse(f64),
}

impl Refusal {
    /// The short name a program tests for.
    pub fn reason(self) -> &'static str {
        match self {
            Self::Dropout(_) => "DROPOUT",
            Self::Muon => "MUON",
            Self::Recurrent => "RECURRENT",
            Self::FeedbackLoop => "FEEDBACK_LOOP",
            Self::Sparse(_) => "SPARSE",
        }
    }

    /// The words a person reads.
    pub fn message(self) -> String {
        match self {
            Self::Dropout(rate) => {
                format!("dropout (dropoutRate {}) is not supported", number(rate))
            }
            Self::Muon => "Muon gradient orthogonalisation is not supported".to_string(),
            Self::Recurrent => {
                "a recurrent creature (forwardOnly !== true) is not supported".to_string()
            }
            Self::FeedbackLoop => "feedbackLoop is not supported".to_string(),
            Self::Sparse(ratio) => format!(
                "sparse training (sparseRatio {}) is not supported; the Rust trainer updates every neuron",
                number(ratio)
            ),
        }
    }
}

/// All that a request can ask of the trainer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ask<'a> {
    /// The name of the cost.
    pub cost: &'a str,
    /// The trainer asked for by name.
    pub trainer: Option<&'a str>,
    /// Whether the outputs have weights.
    pub output_weights: bool,
    /// The rest of the options.
    pub candidacy: Candidacy<'a>,
}

/// The first reason the trainer cannot take `ask`: its short name, and the words
/// a person reads.
pub fn check(ask: &Ask) -> Option<(&'static str, String)> {
    let cost = ask.cost;
    let has = |costs: &[TrainCost]| costs.iter().any(|known| known.as_str() == cost);
    if !has(&COSTS) {
        let known = COSTS.map(TrainCost::as_str).join(", ");
        let message = format!("cost {cost} is not supported (the Rust trainer takes {known})");
        return Some(("COST", message));
    }
    if let Some(found) = refusal(&ask.candidacy) {
        return Some((found.reason(), found.message()));
    }
    if let Some(trainer) = ask.trainer.filter(|&trainer| trainer != "ordinary") {
        let message = format!("trainer {trainer} is not supported; it must be ordinary");
        return Some(("VARIATIONAL", message));
    }
    if ask.output_weights && !has(&OUTPUT_WEIGHTS_COSTS) {
        let known = OUTPUT_WEIGHTS_COSTS.map(TrainCost::as_str).join(", ");
        let message = format!(
            "outputWeights with cost {cost} is not supported (the Rust trainer weights {known})"
        );
        return Some(("OUTPUT_WEIGHTS", message));
    }
    None
}

/// The first reason in `request` why the trainer cannot take it, or `None`.
pub fn refusal(request: &Candidacy) -> Option<Refusal> {
    if let Some(rate) = request.dropout_rate.filter(|&rate| rate > 0.0) {
        return Some(Refusal::Dropout(rate));
    }
    if request.gradient_orthogonalisation == Some("muon") {
        return Some(Refusal::Muon);
    }
    if !request.forward_only {
        return Some(Refusal::Recurrent);
    }
    if request.feedback_loop {
        return Some(Refusal::FeedbackLoop);
    }
    // The trainer updates every neuron, so a smaller ratio would be ignored.
    request
        .sparse_ratio
        .filter(|&ratio| ratio < 1.0)
        .map(Refusal::Sparse)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Candidacy = Candidacy {
        forward_only: true,
        dropout_rate: None,
        gradient_orthogonalisation: None,
        feedback_loop: false,
        sparse_ratio: None,
    };

    #[test]
    fn the_whole_of_a_request_is_checked_and_the_cost_first() {
        let fine = Ask {
            cost: "MSE",
            trainer: Some("ordinary"),
            output_weights: true,
            candidacy: PLAIN,
        };
        assert_eq!(check(&fine), None);
        let bad = Ask {
            cost: "CROSS_ENTROPY",
            trainer: Some("variational"),
            candidacy: Candidacy::default(),
            ..fine
        };
        for (ask, reason, message) in [
            (
                bad,
                "COST",
                "cost CROSS_ENTROPY is not supported (the Rust trainer takes MSE, MAE, RMSE)",
            ),
            (
                Ask { cost: "MAE", ..bad },
                "RECURRENT",
                "a recurrent creature (forwardOnly !== true) is not supported",
            ),
            (
                Ask {
                    trainer: bad.trainer,
                    ..fine
                },
                "VARIATIONAL",
                "trainer variational is not supported; it must be ordinary",
            ),
            (
                Ask {
                    cost: "MAE",
                    ..fine
                },
                "OUTPUT_WEIGHTS",
                "outputWeights with cost MAE is not supported (the Rust trainer weights MSE, RMSE)",
            ),
        ] {
            assert_eq!(check(&ask), Some((reason, message.to_string())));
        }
    }

    #[test]
    fn each_reason_has_its_message_and_the_first_wins() {
        let all = Candidacy {
            forward_only: false,
            dropout_rate: Some(0.25),
            gradient_orthogonalisation: Some("muon"),
            feedback_loop: true,
            sparse_ratio: Some(1e-7),
        };
        let no_dropout = Candidacy {
            dropout_rate: None,
            ..all
        };
        let no_muon = Candidacy {
            gradient_orthogonalisation: None,
            ..no_dropout
        };
        let forward = Candidacy {
            forward_only: true,
            ..no_muon
        };
        let no_loop = Candidacy {
            feedback_loop: false,
            ..forward
        };
        for (request, reason, message) in [
            (
                all,
                "DROPOUT",
                "dropout (dropoutRate 0.25) is not supported",
            ),
            (
                no_dropout,
                "MUON",
                "Muon gradient orthogonalisation is not supported",
            ),
            (
                no_muon,
                "RECURRENT",
                "a recurrent creature (forwardOnly !== true) is not supported",
            ),
            (forward, "FEEDBACK_LOOP", "feedbackLoop is not supported"),
            (
                no_loop,
                "SPARSE",
                "sparse training (sparseRatio 1e-7) is not supported; the Rust trainer updates every neuron",
            ),
        ] {
            let found = refusal(&request).expect("a refusal");
            assert_eq!(
                (found.reason(), found.message().as_str()),
                (reason, message)
            );
        }
    }

    #[test]
    fn the_boundaries_are_accepted() {
        let boundary = Candidacy {
            dropout_rate: Some(0.0),
            gradient_orthogonalisation: Some("none"),
            sparse_ratio: Some(1.0),
            ..PLAIN
        };
        assert_eq!(refusal(&PLAIN), None);
        assert_eq!(refusal(&boundary), None);
    }
}
