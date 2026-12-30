//! The calls that change the creatures of a run at random.
//!
//! What the changes of a run share is kept here under the name that the caller gives
//! as `mutations`, from [`start`] to [`end`]. The caller has a number for each
//! creature, its `id`.

use neat_core::JsonValue;
use neat_core::creature_load::LoadOptions;
use neat_core::mutate::MutationOptions;

use super::kept::Kept;
use super::species::{genus, scores};
use super::{Answer, Request, lines};
use crate::Error;
use crate::discovery::log::Log;
use crate::mutation::{Choice, Mutations, Rules, Subject, Turn, operator};
use crate::options::{
    AdaptiveMutationThresholds, BiasRegularisation, Mcmc, SquashEffectiveness, Value,
    WeightRegularisation,
};
use crate::random::Numbers;

static RUNS: Kept<Option<(Mutations, Numbers)>> = Kept::new();

fn with<A>(
    request: &Request,
    work: impl FnOnce(&mut Mutations, &Numbers) -> Result<A, Error>,
) -> Result<A, Error> {
    RUNS.with(request, "mutations", |run| match run {
        Some((mutations, numbers)) => work(mutations, numbers),
        None => Err(Error::invalid("these mutations have not started")),
    })
}

/// Starts a run. `options` are those of evolution, where `mutation` has the names of
/// the operators. `squashDraws` lists the only squashes to draw from, each with how
/// often, and `keepOutputSquash` leaves outputs alone.
pub(super) fn start(request: &Request) -> Answer {
    let rules = rules(request)?;
    RUNS.with(request, "mutations", |run| {
        *run = Some((Mutations::new(rules), Numbers::new(request.seed())));
        Ok(vec![])
    })
}

fn rules(request: &Request) -> Result<Rules, Error> {
    let given = request.options();
    let options = request.nested("options")?;
    let operators = options.names("mutation")?;
    let operators: Result<_, _> = operators.iter().map(|name| operator(name)).collect();
    Ok(Rules {
        choice: Choice {
            operators: operators?,
            feedback_loop: options.truthy("feedbackLoop"),
            skip_connection_rate: options.number("skipConnectionRate")?,
            sizes: AdaptiveMutationThresholds::read(given.get("adaptiveMutationThresholds"))?,
        },
        amount: options.count("mutationAmount")?,
        focus: options.places("focusList")?,
        focus_rate: options.number("focusRate")?,
        changes: changes(request, &options, &given)?,
        squashes: SquashEffectiveness::read(given.get("squashEffectiveness"))?,
        mcmc: Mcmc::read(given.get("mcmc"))?,
    })
}

fn changes(request: &Request, options: &Request, given: &Value) -> Result<MutationOptions, Error> {
    let mut changes = MutationOptions::default();
    changes.structural_weight_scale = options.number("structuralWeightScale")?;
    changes.structural_newborn_grace_rounds = options.count("structuralNewbornGraceRounds")? as u32;
    changes.skip_min_run_length = options.count("skipMinRunLength")?;
    changes.deep_chain_squash_bias = options.number("deepChainSquashBias")?;
    changes.deep_chain_min_length = options.count("deepChainMinLength")?;
    changes.keep_output_squash = request.truthy("keepOutputSquash");
    if request.optional("squashDraws").is_some() {
        changes.squash_weights = Some(squash_draws(request)?);
    }

    let given_weights = WeightRegularisation::read(given.get("weightRegularisation"))?;
    let weights = &mut changes.weight_regularisation;
    weights.enabled = given_weights.enabled;
    weights.max_absolute = Some(given_weights.max_absolute_weight);
    weights.max_change = Some(given_weights.max_weight_change);
    weights.l2_strength = given_weights.l2_strength;
    weights.prefer_small_changes = given_weights.prefer_small_changes;
    weights.small_change_scale = given_weights.small_change_scale;

    let given_biases = BiasRegularisation::read(given.get("biasRegularisation"))?;
    let biases = &mut changes.bias_regularisation;
    biases.enabled = given_biases.enabled;
    biases.max_absolute = Some(given_biases.max_absolute_bias);
    biases.max_change = Some(given_biases.max_bias_change);
    biases.l2_strength = given_biases.l2_strength;
    biases.prefer_small_changes = given_biases.prefer_small_changes;
    biases.small_change_scale = given_biases.small_change_scale;
    Ok(changes)
}

fn squash_draws(request: &Request) -> Result<Vec<(String, f64)>, Error> {
    let draws = request.array("squashDraws")?.iter().map(|draw| {
        let [name, weight] = draw.as_array()? else {
            return None;
        };
        Some((name.as_str()?.to_string(), weight.as_number()?))
    });
    draws
        .collect::<Option<_>>()
        .ok_or_else(|| Error::invalid("an item of 'squashDraws' is not a name and a weight"))
}

/// Which of `count` creatures get a turn when each does at this `rate`: their places
/// are `chosen`, the last one first.
pub(super) fn choose(request: &Request) -> Answer {
    let (count, rate) = (request.count("count")?, request.number("rate")?);
    with(request, |_, numbers| {
        let chosen = Mutations::chosen(count, rate, &mut || numbers.next());
        let chosen = chosen
            .into_iter()
            .map(|place| JsonValue::Number(place as f64));
        Ok(vec![("chosen", JsonValue::Array(chosen.collect()))])
    })
}

/// Gives the `creature` its turn. The changes are drawn for it, and one that is still
/// `growing` loses nothing. A `plan` has them instead: the `operator` of each, and as
/// its `focus` the places of the neurons to keep it to. An empty one only repairs.
///
/// `uuid`, `score` and `parentScore` are for when they are known. With `byChance`, a
/// change of weights and biases that costs more may be taken back.
///
/// The answer has the `creature` when it is any different, says whether it is
/// `mutated` and whether it is `forwardOnly` now.
pub(super) fn turn(request: &Request) -> Answer {
    let plan = request.optional("plan").map(|_| {
        request.list("plan", |change| {
            let focus = change.optional("focus");
            let focus = focus.map(|_| change.places("focus")).transpose()?;
            Ok((
                operator(change.text("operator")?)?,
                focus.unwrap_or_default(),
            ))
        })
    });
    let plan = plan.transpose()?;
    let stated = request.object("creature")?.get("forwardOnly");
    let stated = stated.and_then(super::boolean);

    with(request, |mutations, numbers| {
        let forward_only = stated.unwrap_or(!mutations.rules().choice.feedback_loop);
        let options = LoadOptions {
            strip_recurrent: forward_only,
            ..LoadOptions::default()
        };
        let (mut creature, put_right) = request.load("creature", &options)?;
        let random = &mut || numbers.next();
        let planned = match &plan {
            Some(plan) => Mutations::planned(&creature, plan),
            None => mutations.plan(&creature, forward_only, request.truthy("growing"), random)?,
        };
        let known = |score: f64| score.is_finite().then_some(score);
        let subject = Subject {
            id: request.count("id")? as u64,
            uuid: request.optional_text("uuid")?,
            score: known(request.score("score")?),
            parent_score: known(request.score("parentScore")?),
            forward_only,
            put_right,
        };
        let mut log = Log::default();
        let by_chance = request.truthy("byChance");
        let Turn {
            is_mutated,
            is_changed,
        } = mutations.turn(
            &mut creature,
            &subject,
            &planned,
            by_chance,
            &mut log,
            random,
        )?;

        let is_forward_only = forward_only && (is_changed || planned.is_empty());
        let mut answer = vec![
            ("mutated", JsonValue::Bool(is_mutated)),
            ("forwardOnly", JsonValue::Bool(is_forward_only)),
            ("lines", lines(log)),
        ];
        if is_changed {
            let creature = creature.to_json().map_err(|cause| {
                Error::invalid(format!("a changed creature is broken: {cause}"))
            })?;
            answer.push(("creature", JsonValue::String(creature)));
        }
        Ok(answer)
    })
}

/// Hears the `scores` of a generation: for each creature its `id` and `score`, and
/// its `ms` when it was scored for this generation.
pub(super) fn scored(request: &Request) -> Answer {
    let scores = request.list("scores", |creature| {
        let milliseconds = creature.optional("ms").map(|_| creature.number("ms"));
        Ok((
            creature.count("id")? as u64,
            creature.score("score")?,
            milliseconds.transpose()?,
        ))
    })?;
    with(request, |mutations, _| {
        for (id, score, milliseconds) in scores {
            mutations.scored(id, score, milliseconds);
        }
        Ok(vec![])
    })
}

/// Learns how the `scores` of a generation are spread, by place in its `genus`. The
/// creatures there have these `uuids`.
pub(super) fn spread(request: &Request) -> Answer {
    let (genus, uuids, scores) = (genus(request)?, request.names("uuids")?, scores(request)?);
    with(request, |mutations, _| {
        mutations.spread(&genus, &uuids, &scores);
        Ok(vec![])
    })
}

/// Ends the changes of a generation that has so many `species`.
pub(super) fn cool(request: &Request) -> Answer {
    let species = request.count("species")?;
    with(request, |mutations, _| {
        let mut log = Log::default();
        mutations.cool(species, &mut log);
        Ok(vec![("lines", lines(log))])
    })
}

/// Ends a generation, of which the creatures with an id among `survivors` live on. The
/// `report` says what the operators did in it.
pub(super) fn finish(request: &Request) -> Answer {
    let survivors: Vec<_> = request.places("survivors")?;
    let survivors: Vec<_> = survivors.into_iter().map(|id| id as u64).collect();
    let report = with(request, |mutations, _| Ok(mutations.finish(&survivors)))?;
    let report = serde_json::to_string(&report).expect("a report is only names and numbers");
    let report = JsonValue::parse(&report).expect("what was just written is JSON");
    Ok(vec![("report", report)])
}

/// Drops what is kept as `mutations`.
pub(super) fn end(request: &Request) -> Answer {
    RUNS.end(request, "mutations")?;
    Ok(vec![])
}

#[cfg(test)]
mod tests;
