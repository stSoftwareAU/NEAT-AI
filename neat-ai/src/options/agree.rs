//! Settings that are each fine alone and wrong together.

use super::config::EvolveConfig;
use super::value::number;
use crate::Error;
use crate::error::Refusal;

/// Refuses the first pair that does not go together.
pub(super) fn check(config: &EvolveConfig) -> Result<(), Error> {
    let refuse = |wrong: bool, message: &dyn Fn() -> String| {
        if wrong {
            Err(Error::option(Refusal::CrossField, message()))
        } else {
            Ok(())
        }
    };
    // `what` says how the two should stand, then both are named with their
    // values.
    let pair = |wrong, what: &str, (left, a): (&str, f64), (right, b): (&str, f64)| {
        refuse(wrong, &|| {
            let (a, b) = (number(a), number(b));
            format!("{what}. {left}: {a}, {right}: {b}")
        })
    };
    let whole = |value: u64| value as f64;

    let (elitism, population) = (config.elitism, config.population_size);
    pair(
        elitism >= population,
        "elitism must be less than populationSize",
        ("elitism", whole(elitism)),
        ("populationSize", whole(population)),
    )?;

    refuse(
        config.output_weights.is_some() && !config.output_ranges.is_empty(),
        &|| {
            "outputWeights cannot be combined with outputRanges: the out-of-range penalty has no \
             native equivalent and the weighted cost has no TypeScript one, so no scorer can \
             apply both"
                .to_string()
        },
    )?;

    refuse(config.structural_weight_scale <= 0.0, &|| {
        let scale = number(config.structural_weight_scale);
        format!("structuralWeightScale must be greater than zero, got: {scale}")
    })?;

    let memory = &config.memory;
    pair(
        memory.critical_threshold < memory.warning_threshold,
        "Memory criticalThreshold must be >= warningThreshold",
        ("criticalThreshold", memory.critical_threshold),
        ("warningThreshold", memory.warning_threshold),
    )?;

    let step = &config.quantum_step;
    pair(
        step.max_step < step.min_step,
        "Quantum step maxStep must be >= minStep",
        ("maxStep", step.max_step),
        ("minStep", step.min_step),
    )?;

    let tune = &config.fine_tune_population;
    let min = ("minPopulationFraction", tune.min_population_fraction);
    let max = ("maxPopulationFraction", tune.max_population_fraction);
    let base = ("basePopulationFraction", tune.base_population_fraction);
    pair(
        max.1 < min.1,
        "Fine-tune population maxPopulationFraction must be >= minPopulationFraction",
        max,
        min,
    )?;
    pair(
        base.1 < min.1,
        "Fine-tune population basePopulationFraction must be >= minPopulationFraction",
        base,
        min,
    )?;
    pair(
        base.1 > max.1,
        "Fine-tune population basePopulationFraction must be <= maxPopulationFraction",
        base,
        max,
    )?;

    let disk = &config.discovery_disk_space;
    pair(
        disk.critical_free_disk_mb > disk.min_free_disk_mb,
        "Disk space criticalFreeDiskMB must be <= minFreeDiskMB",
        ("criticalFreeDiskMB", disk.critical_free_disk_mb),
        ("minFreeDiskMB", disk.min_free_disk_mb),
    )?;

    pair(
        config.inter_species_crossover_threshold > config.genetic_compatibility_threshold,
        "interSpeciesCrossoverThreshold must be <= geneticCompatibilityThreshold",
        (
            "interSpeciesCrossoverThreshold",
            config.inter_species_crossover_threshold,
        ),
        (
            "geneticCompatibilityThreshold",
            config.genetic_compatibility_threshold,
        ),
    )?;

    let mcmc = &config.mcmc;
    pair(
        mcmc.min_temperature > mcmc.initial_temperature,
        "MCMC minTemperature must be <= initialTemperature",
        ("minTemperature", mcmc.min_temperature),
        ("initialTemperature", mcmc.initial_temperature),
    )?;

    let (heavy, threads) = (config.heavy_task_worker_count, config.threads);
    pair(
        threads > 2 && heavy >= threads,
        "heavyTaskWorkerCount must be less than threads when threads > 2",
        ("heavyTaskWorkerCount", whole(heavy)),
        ("threads", whole(threads)),
    )?;

    refuse(
        config.feedback_loop && !config.disable_random_samples,
        &|| "Feedback Loop, Disable Random Samples must be set together".to_string(),
    )?;

    let sizes = &config.adaptive_mutation_thresholds;
    pair(
        sizes.large <= sizes.medium,
        "Adaptive mutation large threshold must be greater than medium threshold",
        ("Large", whole(sizes.large)),
        ("Medium", whole(sizes.medium)),
    )?;

    let plateau = &config.plateau_detection;
    pair(
        plateau.rapid_improvement_rate <= plateau.min_improvement_rate,
        "Plateau detection rapidImprovementRate must be greater than minImprovementRate",
        ("rapidImprovementRate", plateau.rapid_improvement_rate),
        ("minImprovementRate", plateau.min_improvement_rate),
    )?;

    for (index, range) in config.output_ranges.iter().enumerate() {
        pair(
            range.max < range.min,
            &format!("Output range [{index}]: max must be >= min"),
            ("min", range.min),
            ("max", range.max),
        )?;
    }

    let stagnation = &config.species_stagnation;
    let (extinct, halt) = (stagnation.extinction_window, stagnation.halt_window);
    pair(
        extinct <= halt,
        "speciesStagnation.extinctionWindow must be greater than haltWindow",
        ("extinctionWindow", whole(extinct)),
        ("haltWindow", whole(halt)),
    )
}
