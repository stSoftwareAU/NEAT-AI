//! Saving a population and starting from it again, on a real disk.

use std::fs;
use std::path::{Path, PathBuf};
use std::thread;

use neat_ai::Error;
use neat_ai::checkpoint::{Save, Warmup, load};
use neat_ai::identity::identity;
use neat_core::Creature;
use tempfile::TempDir;

const NO_WARMUP: Warmup = Warmup {
    generations: 0.0,
    current: 0.0,
};

/// A creature whose one hidden neuron has this `bias`, with all that a file can say.
fn creature(bias: f64) -> Creature {
    let text = format!(
        r#"{{"semanticVersion":"4.0.0","forwardOnly":true,"input":2,"output":1,
        "neurons":[
            {{"type":"hidden","uuid":"hidden-1","bias":{bias},"squash":"TANH",
              "tags":[{{"name":"why","value":"test"}}]}},
            {{"type":"output","uuid":"output-0","bias":-0.25,"squash":"IDENTITY"}}],
        "synapses":[
            {{"fromUUID":"input-0","toUUID":"hidden-1","weight":0.5}},
            {{"fromUUID":"input-1","toUUID":"output-0","weight":-1.5}},
            {{"fromUUID":"hidden-1","toUUID":"output-0","weight":2}}],
        "tags":[{{"name":"score","value":"{bias}"}},{{"name":"approach","value":"fine"}}],
        "memetic":{{"generation":3,"score":0.1,"biases":{{"hidden-1":0.75}},
          "weights":[{{"fromUUID":"input-0","toUUID":"hidden-1","weight":0.4}}]}}}}"#
    );
    Creature::from_json(&text).expect("a creature")
}

fn population(biases: &[f64]) -> Vec<(usize, Creature)> {
    let places = 1..;
    let creatures = biases.iter().map(|&bias| creature(bias));
    places.zip(creatures).collect()
}

fn save(folder: &Path, biases: &[f64]) -> Result<(), Error> {
    let mut save = Save::begin(folder, NO_WARMUP)?;
    save.add(population(biases))?;
    save.commit(0)
}

/// The biases of the creatures that [`load`] finds.
fn saved(folder: &Path) -> Vec<f64> {
    let population = load(folder).expect("a saved population");
    assert_eq!(population.damaged, []);
    let creatures = population.creatures.iter();
    let biases = creatures.map(|(_, creature)| creature.structure().neurons[0].bias);
    biases.collect()
}

fn names(folder: &Path) -> Vec<String> {
    let entries = fs::read_dir(folder).expect("a folder");
    let names = entries.map(|entry| entry.expect("an entry").file_name());
    let mut names: Vec<_> = names
        .map(|name| name.into_string().expect("text"))
        .collect();
    names.sort();
    names
}

/// A folder for a population, in a folder that goes at the end of the test.
struct Store {
    around: TempDir,
    folder: PathBuf,
}

impl Store {
    fn new() -> Self {
        let around = TempDir::new().expect("a folder");
        let folder = around.path().join("store");
        Self { around, folder }
    }

    fn holding(biases: &[f64]) -> Self {
        let store = Self::new();
        save(&store.folder, biases).expect("saved");
        store
    }

    fn beside(&self, name: &str) -> PathBuf {
        self.around.path().join(name)
    }

    /// Checks that `biases` are saved and that nothing is left beside them.
    fn assert_holds(&self, biases: &[f64]) {
        assert_eq!(saved(&self.folder), biases);
        assert_eq!(names(self.around.path()), ["store"]);
    }
}

#[test]
fn a_champion_comes_back_with_all_that_it_had_and_seeds_another_run() {
    let store = Store::holding(&[0.25, 0.75, 0.5]);
    let population = load(&store.folder).expect("a saved population");

    let champion = population.champion().expect("a champion");
    let original = creature(0.75);
    assert_eq!(champion, &original);
    assert_eq!(champion.to_json(), original.to_json());
    assert_eq!(identity(champion), identity(&original));
    assert_eq!(champion.tags().get("score"), Some("0.75"));
    assert!(champion.memetic().is_some());

    // The next run starts from it, and saves what comes of it.
    let mut child = champion.clone();
    child
        .set_bias("hidden-1", 0.875)
        .expect("it has the neuron");
    let mut save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    let next = vec![(1, champion.clone()), (2, child)];
    save.add(next).expect("written");
    save.commit(0).expect("saved");
    store.assert_holds(&[0.75, 0.875]);
}

#[test]
fn a_file_has_the_text_that_the_creature_has() {
    let store = Store::holding(&[0.25, 0.5]);
    assert_eq!(names(&store.folder), ["1.json", "2.json"]);
    let text = fs::read_to_string(store.folder.join("2.json")).expect("a file");
    assert_eq!(text, creature(0.5).to_json().expect("text"));
}

#[test]
fn the_champion_is_the_first_of_the_best_and_has_a_score() {
    let store = Store::new();
    let scores = ["NaN", "-1", "-0.5", "-0.5", "none"];
    let creatures = scores.iter().enumerate().map(|(at, score)| {
        let mut creature = creature(at as f64);
        creature.tags_mut().set("score", score);
        (at + 1, creature)
    });
    let mut save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    save.add(creatures.collect()).expect("written");
    save.commit(0).expect("saved");

    let population = load(&store.folder).expect("a saved population");
    let champion = population.champion().expect("a champion");
    assert_eq!(champion.structure().neurons[0].bias, 2.0);
}

#[test]
fn a_population_takes_the_place_of_all_of_the_last_one() {
    let store = Store::holding(&[0.1, 0.2, 0.3]);
    fs::write(store.folder.join("notes.txt"), "not a creature").expect("written");
    save(&store.folder, &[0.4]).expect("saved");
    store.assert_holds(&[0.4]);
    assert_eq!(names(&store.folder), ["1.json"]);
}

#[test]
fn a_separator_at_the_end_of_the_folder_changes_nothing() {
    let store = Store::holding(&[0.1]);
    let folder = format!("{}/", store.folder.display());
    save(Path::new(&folder), &[0.2]).expect("saved");
    store.assert_holds(&[0.2]);
}

#[test]
fn creatures_come_back_in_the_order_of_their_places() {
    let biases: Vec<_> = (1..=12).map(f64::from).collect();
    Store::holding(&biases).assert_holds(&biases);
}

#[test]
fn a_run_without_a_population_saves_an_empty_one() {
    let store = Store::holding(&[0.1]);
    save(&store.folder, &[]).expect("saved");
    store.assert_holds(&[]);
}

#[test]
fn the_last_population_stays_when_a_creature_cannot_be_written() {
    let store = Store::holding(&[0.1, 0.2]);
    let mut save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    // A folder has the name that a creature's file needs.
    fs::create_dir(store.beside("store.tmp").join("2.json")).expect("a folder");
    let refused = save.add(population(&[0.3, 0.4])).expect_err("no file");
    let Error::File { path, cause } = &refused else {
        panic!("{refused}");
    };
    assert_eq!(path, &store.folder);
    assert!(cause.starts_with("saving the population: "), "{cause}");
    drop(save);
    store.assert_holds(&[0.1, 0.2]);
}

#[test]
fn the_last_population_stays_when_the_new_one_was_not_committed() {
    let store = Store::holding(&[0.1, 0.2]);
    let mut save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    save.add(population(&[0.3])).expect("written");
    assert_eq!(saved(&store.folder), [0.1, 0.2]);
    drop(save);
    store.assert_holds(&[0.1, 0.2]);
}

#[test]
fn the_last_population_stays_when_the_new_one_is_gone_at_the_commit() {
    let store = Store::holding(&[0.1]);
    let mut save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    save.add(population(&[0.2])).expect("written");
    fs::remove_dir_all(store.beside("store.tmp")).expect("removed");
    save.commit(0).expect_err("nothing to commit");
    store.assert_holds(&[0.1]);
}

#[test]
fn the_last_population_stays_when_no_creature_of_the_new_one_can_be_saved() {
    let store = Store::holding(&[0.1]);
    let save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    let refused = save.commit(3).expect_err("nothing to commit").to_string();
    assert!(refused.contains("none of the 3 creatures"), "{refused}");
    store.assert_holds(&[0.1]);
}

#[test]
fn a_creature_that_could_not_be_read_again_is_left_out() {
    let store = Store::new();
    let mut save = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    let mut creatures = population(&[0.1, 0.2, 0.3, 0.4]);
    let mut broken = creatures[1].1.structure().clone();
    broken.neurons[0].bias = f64::NAN;
    creatures[1].1.replace_structure(broken);
    let mut backwards = creatures[2].1.structure().clone();
    backwards.neurons.reverse();
    creatures[2].1.replace_structure(backwards);
    let left_out = save.add(creatures).expect("the others are written");
    let places: Vec<_> = left_out.iter().map(|&(place, _)| place).collect();
    assert_eq!(places, [2, 3]);
    save.commit(2).expect("saved");
    store.assert_holds(&[0.1, 0.4]);
}

#[test]
fn a_plain_file_in_the_place_of_a_folder_makes_way() {
    for name in ["store", "store.tmp", "store.old"] {
        let store = Store::new();
        fs::write(store.beside(name), "a file").expect("written");
        for bias in [0.1, 0.2] {
            save(&store.folder, &[bias]).expect("saved");
            store.assert_holds(&[bias]);
        }
    }
}

#[test]
fn a_save_that_was_overtaken_changes_nothing() {
    let store = Store::holding(&[0.1]);
    let mut late = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    late.add(population(&[0.2, 0.3])).expect("written");

    let mut newer = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    newer.add(population(&[0.4])).expect("written");
    let refused = late.add(population(&[0.5])).expect_err("overtaken");
    assert!(refused.to_string().contains("a newer save"), "{refused}");
    late.commit(0).expect_err("overtaken");
    newer.commit(0).expect("saved");
    store.assert_holds(&[0.4]);
}

#[test]
fn a_late_save_cannot_replace_a_newer_population() {
    let store = Store::new();
    let mut late = Save::begin(&store.folder, NO_WARMUP).expect("begun");
    late.add(population(&[0.1])).expect("written");
    save(&store.folder, &[0.2]).expect("saved");
    late.commit(0).expect_err("overtaken");
    store.assert_holds(&[0.2]);
}

#[test]
fn saves_from_many_threads_never_mix() {
    let store = Store::holding(&[0.0; 3]);
    let wrote: Vec<bool> = thread::scope(|scope| {
        let threads: Vec<_> = (1..=8)
            .map(|number| {
                let folder = &store.folder;
                scope.spawn(move || save(folder, &[f64::from(number); 3]).is_ok())
            })
            .collect();
        let ended = threads
            .into_iter()
            .map(|thread| thread.join().expect("no panic"));
        ended.collect()
    });
    assert!(wrote.contains(&true));
    let biases = saved(&store.folder);
    assert!(biases[0] > 0.0);
    store.assert_holds(&[biases[0]; 3]);
}

#[test]
fn a_process_that_ended_while_it_wrote_leaves_nothing_in_the_next_save() {
    let store = Store::holding(&[0.1]);
    let unfinished = store.beside("store.tmp");
    fs::create_dir(&unfinished).expect("a folder");
    fs::write(unfinished.join("9.json"), "{\"input\":").expect("written");
    assert_eq!(saved(&store.folder), [0.1]);
    save(&store.folder, &[0.2]).expect("saved");
    store.assert_holds(&[0.2]);
}

#[test]
fn a_process_that_ended_during_the_exchange_loses_no_population() {
    let store = Store::holding(&[0.1, 0.2]);
    fs::rename(&store.folder, store.beside("store.old")).expect("renamed");
    // It is found, and stays where it is.
    assert_eq!(saved(&store.folder), [0.1, 0.2]);
    assert_eq!(names(store.around.path()), ["store.old"]);

    // The next save puts it back first, so it is still there when that one fails.
    drop(Save::begin(&store.folder, NO_WARMUP).expect("begun"));
    store.assert_holds(&[0.1, 0.2]);
}

#[test]
fn a_process_that_ended_after_the_exchange_leaves_the_new_population() {
    let store = Store::holding(&[0.2]);
    save(&store.beside("store.old"), &[0.1]).expect("saved");
    assert_eq!(saved(&store.folder), [0.2]);
    drop(Save::begin(&store.folder, NO_WARMUP).expect("begun"));
    store.assert_holds(&[0.2]);
}

#[test]
fn damaged_files_are_named_and_the_others_are_read() {
    let store = Store::holding(&[0.1, 0.2, 0.3, 0.4, 0.5]);
    let whole = fs::read_to_string(store.folder.join("1.json")).expect("a file");
    let damage = |place: usize, text: &str| {
        let path = store.folder.join(format!("{place}.json"));
        fs::write(&path, text).expect("written");
        path
    };
    let damaged = [
        damage(1, &whole[..whole.len() / 2]),
        damage(2, ""),
        damage(
            4,
            &whole.replace("\"toUUID\":\"output-0\"", "\"toUUID\":\"gone\""),
        ),
    ];

    let population = load(&store.folder).expect("a saved population");
    let places = population.creatures.iter().map(|&(place, _)| place);
    assert_eq!(places.collect::<Vec<_>>(), [3, 5]);
    let named = population.damaged.iter().map(|cause| match cause {
        Error::File { path, .. } => path,
        other => panic!("{other}"),
    });
    assert!(named.eq(&damaged));
}

#[test]
fn a_folder_without_a_creature_to_start_from_is_an_error() {
    let store = Store::holding(&[0.1]);
    fs::write(store.folder.join("1.json"), "{").expect("written");
    let refused = load(&store.folder).expect_err("nothing to read");
    assert!(refused.to_string().contains("1.json"), "{refused}");

    let nowhere = store.beside("nowhere");
    let refused = load(&nowhere).expect_err("no folder");
    assert!(refused.to_string().contains("nowhere"), "{refused}");
}

#[test]
fn a_folder_that_cannot_be_made_is_an_error() {
    let store = Store::new();
    fs::write(&store.folder, "a file").expect("written");
    let refused = Save::begin(&store.folder.join("inside"), NO_WARMUP);
    refused.expect_err("a file is in the way");
    Save::begin(Path::new("/"), NO_WARMUP).expect_err("the root has no name");
}

/// The warm-up tags that a creature with `had` generations is saved with.
fn marked(had: Option<&str>, generations: f64, current: f64) -> [Option<String>; 2] {
    let store = Store::new();
    let mut creature = creature(0.1);
    if let Some(had) = had {
        creature.tags_mut().set("warmupGenerations", "20");
        creature.tags_mut().set("currentGeneration", had);
    }
    let warmup = Warmup {
        generations,
        current,
    };
    let mut save = Save::begin(&store.folder, warmup).expect("begun");
    save.add(vec![(1, creature)]).expect("written");
    save.commit(0).expect("saved");
    let population = load(&store.folder).expect("a saved population");
    let tags = population.creatures[0].1.tags();
    ["warmupGenerations", "currentGeneration"].map(|name| tags.get(name).map(str::to_string))
}

#[test]
fn a_creature_says_how_far_its_warm_up_is() {
    let tags = |generations: &str, current: &str| {
        [Some(generations.to_string()), Some(current.to_string())]
    };
    assert_eq!(marked(None, 10.0, 4.0), tags("10", "4"));
    assert_eq!(marked(None, 10.0, 10.0), tags("10", "10"));
    assert_eq!(marked(Some("7"), 10.0, 4.0), tags("10", "7"));
    assert_eq!(marked(Some("2"), 10.0, 4.0), tags("10", "4"));
    assert_eq!(marked(Some("many"), 10.0, 4.0), tags("10", "4"));
    assert_eq!(marked(None, 10.5, 4.5), tags("10", "4"));
    // Before the first generation there is no number to save.
    assert_eq!(marked(None, 10.0, 0.0), [Some("10".to_string()), None]);
}

#[test]
fn the_tags_go_once_the_warm_up_is_over() {
    assert_eq!(marked(Some("7"), 10.0, 11.0), [None, None]);
    assert_eq!(marked(Some("7"), 0.0, 0.0), [None, None]);
    assert_eq!(marked(Some("7"), f64::NAN, 1.0), [None, None]);
    assert_eq!(marked(Some("7"), 10.0, f64::NAN), [None, None]);
}
