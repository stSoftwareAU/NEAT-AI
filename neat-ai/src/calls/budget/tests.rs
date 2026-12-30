use super::super::answer;
use crate::Error;

fn ask(call: &str, fields: &str) -> Result<String, Error> {
    answer(&format!(r#"{{"call": "budget.{call}", {fields}}}"#))
}

/// What the call answers to each of the requests.
fn check(call: &str, cases: &[(&str, &str)]) {
    for (fields, expected) in cases {
        let answer = ask(call, fields).expect("an answer");
        assert_eq!(answer, *expected, "{call} {fields}");
    }
}

#[test]
fn a_deadline_that_is_not_set_is_0() {
    let none = r#"{"end":0,"overrun":0,"hard":0,"firstGeneration":0}"#;
    let some = r#"{"end":61000,"overrun":121000,"hard":121000,"firstGeneration":361000}"#;
    check(
        "deadlines",
        &[
            (r#""start": 1000"#, none),
            (r#""start": 1000, "minutes": 0"#, none),
            (r#""start": 1000, "minutes": 1, "factor": 2"#, some),
        ],
    );
}

#[test]
fn a_run_with_nothing_left_has_minus_one_minute() {
    check(
        "left",
        &[
            (r#""now": 1000, "end": 0"#, r#"{"minutes":0}"#),
            (r#""now": 1000, "end": 121000"#, r#"{"minutes":2}"#),
            (r#""now": 1000, "end": 1000"#, r#"{"minutes":-1}"#),
        ],
    );
    check(
        "cap",
        &[
            (r#""minutes": 0, "cap": 5"#, r#"{"minutes":5}"#),
            (r#""minutes": 9"#, r#"{"minutes":9}"#),
            (r#""minutes": -1, "cap": 5"#, r#"{"minutes":-1}"#),
        ],
    );
}

#[test]
fn no_training_starts_when_nothing_is_left() {
    let cases = [
        (r#""minutes": 0"#, 0, true),
        (r#""minutes": -1"#, 0, false),
        (r#""minutes": -1, "end": 90000"#, 90000, false),
        (r#""minutes": 1"#, 61000, true),
        (r#""minutes": 1, "end": 41000, "hard": 90000"#, 41000, true),
        (r#""minutes": 1, "end": 41000, "hard": 1999"#, 1999, false),
    ];
    for (fields, deadline, enough) in cases {
        let answer = ask("train", &format!(r#""now": 1000, {fields}"#)).expect("an answer");
        let expected = format!(r#"{{"deadline":{deadline},"enough":{enough}}}"#);
        assert_eq!(answer, expected, "{fields}");
    }
}

#[test]
fn a_task_without_a_deadline_is_never_overdue() {
    let deadlines = r#""now": 40000, "deadlines": [0, -1, null, 9999, 10000]"#;
    let usual = r#"{"overdue":[false,false,false,true,false]}"#;
    let strict = r#"{"overdue":[false,false,false,true,true]}"#;
    let with = |grace: u32| format!(r#"{deadlines}, "grace": {grace}"#);
    let cases = [(&*with(30_000), usual), (&*with(0), strict)];
    check("overdue", &cases);
}

#[test]
fn the_budget_of_a_generation_is_a_number() {
    let kinds = r#""elitists": 1, "trained": 1, "fineTuned": 1, "bred": 1, "dna": 1"#;
    let some = format!(r#"{kinds}, "most": 2.9"#);
    let none = format!(r#"{kinds}, "most": -3"#);
    check(
        "generation",
        &[
            (
                &some,
                r#"{"elitists":1,"trained":0,"fineTuned":0,"bred":0,"dna":1}"#,
            ),
            (
                &none,
                r#"{"elitists":1,"trained":0,"fineTuned":0,"bred":0,"dna":0}"#,
            ),
        ],
    );
    let error = ask("generation", &format!(r#"{kinds}, "most": null"#)).expect_err("no budget");
    assert!(error.to_string().contains("finite"), "{error}");
}
