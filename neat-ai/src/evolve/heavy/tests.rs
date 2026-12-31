use std::fs;
use std::sync::mpsc;

use tempfile::TempDir;

use super::*;
use crate::discovery::log::Level;
use crate::evolve::events::Note;
use crate::evolve::member::tests::small;
use crate::evolve::recorded::config;
use crate::evolve::regressions::Effect;

/// Data in which the output is twice the input, and the means to work with it.
pub(super) fn means(folder: &TempDir, options: &str, environment: Environment) -> Means {
    let records = (0..64).flat_map(|at| {
        let input = f64::from(at) / 32.0 - 1.0;
        [input as f32, 2.0 * input as f32]
    });
    let bytes: Vec<u8> = records.flat_map(f32::to_le_bytes).collect();
    fs::write(folder.path().join("0.bin"), bytes).unwrap();
    Means {
        config: Arc::new(config(options)),
        corpus: Some(Arc::new(Corpus::open(folder.path(), 1, 1).unwrap())),
        environment: Arc::new(environment),
        cost: CostKind::Mse,
        gpu: Gpu::Missing("none in a test".to_owned()),
        colours: Colours(false),
    }
}

/// The heavy work of a run with these options, and what it says.
struct Bench {
    heavy: Heavy,
    notes: Arc<Notes>,
    _folder: TempDir,
}

impl Bench {
    fn new(options: &str) -> Self {
        Self::until(options, Ends::default())
    }

    fn until(options: &str, ends: Ends) -> Self {
        let folder = TempDir::new().unwrap();
        let cache = folder.path().join("cache");
        let options = options.replace("CACHE", &cache.display().to_string());
        let means = means(&folder, &options, Environment::default());
        let notes = Arc::new(Notes::new(means.config.verbose, Colours(false)));
        Self {
            heavy: Heavy::start(means, ends, Arc::default(), &notes).unwrap(),
            notes,
            _folder: folder,
        }
    }

    /// Starts a job that goes on until something is sent, and ends in an error then.
    fn hold(&mut self, uuid: &str, kind: Kind, length: Length) -> mpsc::Sender<()> {
        let (end, ended) = mpsc::channel();
        let is_started = self.heavy.begin(uuid, kind, length, move |_, log| {
            log.info("held");
            let _ = ended.recv_timeout(Duration::from_secs(60));
            Err(Error::invalid("let go"))
        });
        assert!(is_started);
        end
    }

    /// Waits for the next job to end.
    fn wait(&mut self) {
        let until = Instant::now() + Duration::from_secs(60);
        self.heavy.wait(until, &|| true);
    }

    /// The lines it said since the last call.
    fn said(&self) -> Vec<String> {
        let notes = self.notes.read(Duration::ZERO).into_iter();
        let line = |note| match note {
            Note::Line(line) => Some(line.text),
            Note::Event(_) | Note::Ask(_) => None,
        };
        notes.filter_map(line).collect()
    }
}

fn creature(weight: f64, error: f64) -> Member {
    let mut member = Member::new(small(weight));
    member.set_score(error, -error);
    member
}

fn training(deadline: Option<f64>, is_trained: bool) -> Kind {
    Kind::Training {
        deadline,
        is_trained: Arc::new(AtomicBool::new(is_trained)),
    }
}

fn now() -> f64 {
    system_epoch_ms() as f64
}

const MSE: &str = r#"{"costName":"MSE"}"#;
const REPLAYS: &str = r#"{"costName":"MSE","discoveryCacheDir":"CACHE",
    "discoverySuccessCacheDir":"CACHE/successes"}"#;

#[test]
fn a_training_settles_once_for_each_creature() {
    let mut bench = Bench::new(MSE);
    let source = creature(1.0, 0.334);
    let id = last_eight(source.uuid());
    for _ in 0..2 {
        bench.heavy.train(&source, Allowance::Unlimited, || Some(7));
        assert_eq!(bench.heavy.trainings(), 1);
    }
    bench.wait();
    assert_eq!(
        (bench.heavy.trainings(), bench.heavy.settled().len()),
        (0, 1)
    );
    assert_eq!(bench.heavy.regressions().totals().improvements, 1);
    assert_eq!(bench.heavy.take_settled().trained[0].id, id);
    assert_eq!(bench.heavy.settled().len(), 0);

    // It had its turn.
    bench.heavy.train(&source, Allowance::Unlimited, || Some(7));
    assert_eq!(bench.heavy.trainings(), 0);
    assert_eq!(bench.said(), [format!("Training {id} scheduled")]);
}

#[test]
fn as_many_trainings_go_on_as_there_are_threads_for_them() {
    let at_once = |options: &str| {
        let bench = Bench::new(options);
        (bench.heavy.trainings, bench.heavy.lanes)
    };
    assert_eq!(at_once(r#"{"threads":8}"#), (8, 9));
    let kept = r#"{"threads":8,"heavyTaskWorkerCount":3,"allowPoolBorrowing":false,
        "maxConcurrentDiscoveries":2}"#;
    assert_eq!(at_once(kept), (3, 5));
    let few = r#"{"threads":2,"heavyTaskWorkerCount":1,"allowPoolBorrowing":false}"#;
    assert_eq!(at_once(few), (2, 3));
}

#[test]
fn a_training_without_a_thread_is_asked_for_again_later() {
    let mut bench = Bench::new(r#"{"costName":"MSE","threads":1}"#);
    let source = creature(1.0, 0.334);
    let end = bench.hold("11111111-aaaaaaaa", training(None, false), Length::Long);
    bench
        .heavy
        .train(&source, Allowance::Unlimited, || panic!("no draw"));
    assert_eq!(bench.heavy.trainings(), 1);
    assert_eq!(bench.said(), ["[Neat] No workers available for training"]);

    end.send(()).unwrap();
    bench.wait();
    bench.heavy.train(&source, Allowance::Unlimited, || Some(7));
    assert_eq!(bench.heavy.trainings(), 1);
}

#[test]
fn no_training_starts_that_could_only_run_out_of_time() {
    let ends = Ends {
        end: Some(now() + 900.0),
        hard: None,
    };
    let mut bench = Bench::until(MSE, ends);
    let source = creature(1.0, 0.334);
    bench
        .heavy
        .train(&source, Allowance::Minutes(1.0), || panic!("no draw"));
    assert_eq!(bench.heavy.trainings(), 0);
    let said = bench.said().remove(0);
    let start = format!(
        "[Neat] Skipping training {}: implausibly small budget of ",
        last_eight(source.uuid())
    );
    assert!(said.starts_with(&start), "{said}");
}

#[test]
fn creatures_that_training_makes_worse_are_left_out() {
    let mut bench = Bench::new(
        r#"{"costName":"MSE","skipTrainingAfterConsecutiveRegressions":1,
            "skipTrainingAfterPopulationRegressions":1}"#,
    );
    let (first, second) = (creature(1.0, 0.334), creature(1.5, 0.084));
    let regressions = &mut bench.heavy.regressions;
    regressions.record(first.uuid(), Effect::Regression, Instant::now());
    for source in [&second, &first] {
        bench
            .heavy
            .train(source, Allowance::Unlimited, || panic!("no draw"));
    }
    let notes = bench.notes.read(Duration::ZERO);
    let [
        Note::Event(second_out),
        Note::Line(line),
        Note::Event(first_out),
    ] = &notes[..]
    else {
        panic!("{notes:?}");
    };
    let out = |uuid: &str, reason, total_skipped| Happening::TrainingSkipped {
        uuid: uuid.to_owned(),
        reason,
        threshold: 1,
        consecutive_no_progress: 1,
        total_skipped,
    };
    assert_eq!(first_out.what, out(first.uuid(), Reason::Creature, 2));
    assert_eq!(second_out.what, out(second.uuid(), Reason::Regressions, 1));
    assert_eq!(line.level, Level::Warn);
}

#[test]
fn a_job_that_fails_says_so_and_leaves_the_rest_alone() {
    let mut bench = Bench::new(MSE);
    let end = bench.hold("11111111-aaaaaaaa", training(None, false), Length::Long);
    end.send(()).unwrap();
    bench.wait();
    assert_eq!(
        bench.said(),
        ["held", "Training failed for creature aaaaaaaa: let go"]
    );
    assert_eq!(bench.heavy.settled().len(), 0);

    let kind = Kind::Search(bench.heavy.controls.open());
    drop(bench.hold("11111111-bbbbbbbb", kind, Length::Long));
    bench.wait();
    let said = bench.said();
    let start = "[Neat] Discovery failed for creature bbbbbbbb after ";
    assert!(said[1].starts_with(start), "{said:?}");
    let found = bench.heavy.take_settled().found.remove(0);
    assert_eq!(found.outcome, Discovered::NoChange);
    assert!(bench.heavy.last_search.is_none());
}

#[test]
fn a_stuck_training_is_given_up_after_its_grace() {
    let mut bench = Bench::new(r#"{"costName":"MSE","heavyTaskWorkerCount":3}"#);
    let past = Some(now() - GRACE_MS - 1.0);
    let _stuck = bench.hold("11111111-aaaaaaaa", training(past, false), Length::Long);
    let _tuned = bench.hold("11111111-bbbbbbbb", training(past, true), Length::Long);
    let soon = Some(now() - 1.0);
    let _late = bench.hold("11111111-cccccccc", training(soon, false), Length::Long);
    bench.wait();
    assert_eq!(bench.heavy.trainings(), 2);
    assert_eq!(
        bench.said(),
        [
            "[Neat] Stuck-task watchdog abandoning 1 training request(s) still unanswered after \
             deadline + grace: aaaaaaaa"
        ]
    );
}

#[test]
fn there_is_one_replay_at_a_time_and_the_newest_is_next() {
    let mut bench = Bench::new(REPLAYS);
    let kind = Kind::Replay(bench.heavy.controls.open());
    let end = bench.hold("held", kind, Length::Short);
    let sources = [creature(1.0, 0.334), creature(1.5, 0.084)];
    for source in &sources {
        bench.heavy.replay(source, Allowance::Unlimited, || Some(1));
    }
    assert_eq!(bench.heavy.tasks.len(), 1);
    let next = bench.heavy.next_replay.as_ref().unwrap();
    assert_eq!(next.source.uuid(), sources[1].uuid());

    end.send(()).unwrap();
    // The second one may be over as soon as the first is taken in.
    while bench.heavy.is_replaying() {
        bench.wait();
    }
    assert!(bench.heavy.next_replay.is_none());
    assert_eq!(bench.heavy.spans.len(), 2);
    assert_eq!(
        bench.said(),
        ["held", "[DiscoveryReplayQueue] Replay failed: let go"]
    );
}

#[test]
fn a_search_needs_as_long_as_the_last_one() {
    let mut bench = Bench::new(
        r#"{"costName":"MSE","verbose":true,"discoverySampleRate":0.2,
            "discoveryBaseDirectory":"CACHE"}"#,
    );
    let source = creature(1.0, 0.334);
    let id = last_eight(source.uuid());
    let short = |left: &str, needed| {
        format!("Skipping discovery: insufficient time ({left}m remaining, {needed}m estimated)")
    };
    let search = |bench: &mut Bench, minutes| {
        bench.heavy.search(&source, minutes, || Some(1));
        bench.heavy.searches()
    };
    assert_eq!(search(&mut bench, Allowance::Spent), 0);
    assert_eq!(search(&mut bench, Allowance::Unlimited), 0);
    assert_eq!(search(&mut bench, Allowance::Minutes(1.0)), 0);
    bench.heavy.last_search = Some(2.5 * MINUTE);
    assert_eq!(search(&mut bench, Allowance::Minutes(3.0)), 0);
    assert_eq!(bench.said(), [short("0", 2), short("1", 2), short("3", 4)]);

    assert_eq!(search(&mut bench, Allowance::Minutes(4.0)), 1);
    assert_eq!(bench.said()[0], format!("Discovery {id} scheduled"));
    // One at a time.
    assert_eq!(search(&mut bench, Allowance::Minutes(4.0)), 1);
    bench.wait();
    let found = bench.heavy.take_settled().found;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].id, source.uuid());
}

#[test]
fn what_is_dropped_comes_to_nothing() {
    let mut bench = Bench::new(REPLAYS);
    let start = Instant::now();
    let long = bench.hold("11111111-aaaaaaaa", training(None, false), Length::Long);
    let control = bench.heavy.controls.open();
    let kind = Kind::Search(Arc::clone(&control));
    let search = bench.hold("11111111-bbbbbbbb", kind, Length::Long);
    let kind = Kind::Replay(bench.heavy.controls.open());
    let replay = bench.hold("11111111-cccccccc", kind, Length::Short);
    let source = creature(1.0, 0.334);
    bench
        .heavy
        .replay(&source, Allowance::Unlimited, || Some(1));

    let dropped = bench.heavy.drop_all();
    assert_eq!(dropped.trainings, ["aaaaaaaa"]);
    assert_eq!(dropped.searches, ["bbbbbbbb"]);
    assert!(control.is_stopped());
    let work = bench.heavy.work_since(start);
    assert_eq!((work.threads, work.depth), (bench.heavy.lanes, 3));
    assert!(work.busy_ms > 0.0);

    for end in [long, search, replay] {
        // One that had not begun yet does not listen any more.
        let _ = end.send(());
    }
    bench.wait();
    // Nothing new starts either.
    bench.heavy.train(&source, Allowance::Unlimited, || Some(1));
    bench
        .heavy
        .replay(&source, Allowance::Unlimited, || Some(1));
    assert!(bench.heavy.tasks.is_empty());
    assert_eq!(bench.heavy.settled().len(), 0);
    assert!(bench.said().is_empty());
    assert_eq!(bench.heavy.stop(Duration::from_secs(60)), 0);
}

#[test]
fn a_run_does_not_wait_for_a_job_that_never_stops() {
    let mut bench = Bench::new("{}");
    let (started, is_started) = mpsc::channel();
    let (end, ended) = mpsc::channel::<()>();
    bench.heavy.begin(
        "aaaaaaaa",
        training(None, true),
        Length::Long,
        move |_, _| {
            started.send(()).unwrap();
            let _ = ended.recv();
            Err(Error::invalid("let go"))
        },
    );
    is_started.recv().unwrap();
    bench.heavy.drop_all();
    assert_eq!(bench.heavy.stop(Duration::from_millis(10)), 1);
    drop(end);
}
