use super::*;

fn read(words: &str) -> Result<Asked, String> {
    Asked::read(words.split_whitespace().map(str::to_owned))
}

#[test]
fn the_command_line_names_its_files_in_any_order() {
    let asked = read("--data d --creature c.json --options o.json --result r.json").unwrap();
    let expected = Asked {
        creature: "c.json".into(),
        data: "d".into(),
        result: "r.json".into(),
        options: Some("o.json".into()),
    };
    assert_eq!(asked, expected);
    let asked = read("--creature c --data d --result r").unwrap();
    assert_eq!(asked.options, None);
}

#[test]
fn a_command_line_that_is_not_right_says_why() {
    let wrong = |words| read(words).unwrap_err();
    assert_eq!(wrong("--creature c --data d"), "--result is missing");
    assert_eq!(wrong("--speed 9"), "neat_ai evolve has no '--speed'");
    assert_eq!(wrong("--creature"), "--creature needs a path");
}
