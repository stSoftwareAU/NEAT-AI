## Summary

Pinned Plotly to 1.58.5 and added SHA-384 integrity checks and anonymous CORS
requests to the six CDN references in the model listing and chart pages. Closes
#4415.

## Spec

### Intent and Rationale

- Browsers must reject replaced CDN scripts and stylesheets before executing or
  applying them. The owning controls are the HTML asset elements; chart logic
  and the Pages workflow are unchanged.
- Preserve Bootstrap 5.3.3 and Cytoscape 3.21.1. Plotly documents its old
  `plotly-latest` bundle as frozen at 1.58.5 in its
  [getting-started guide](https://plotly.com/javascript/getting-started/).

### Essential Design Decisions

- Plotly uses the versioned jsDelivr npm distribution. Integrity pins cover the
  exact package files; upgrading a library requires updating its URL and digest
  together.
- The browser regression isolates the CDN boundary using harmless replacement
  scripts and CSS. Its matching-content controls change the served document’s
  expected digest and CORS attribute; rejection cases retain the published HTML.
  Local modules are suppressed in this isolated test.
- The standalone browser test imports pinned Playwright directly so restoring
  the base import map cannot manufacture a regression failure. `deno.lock` adds
  Playwright and playwright-core 1.58.2 for this import; existing MCP dependency
  references gain version qualifiers because two Playwright versions now
  resolve.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@8f078a1f59ac — since
  2026-12-25T15:19:13Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: actionable. The branch began at that
  Develop revision with no existing changes; no `INTENT.md` was present.
- The proxy rejected direct CDN downloads with
  `CONNECT tunnel failed, response
  403`. Asset bytes came from the versioned
  npm tarballs, each verified against the registry’s SHA-512 metadata. Their
  extracted files produced the SHA-384 pins below. Live CDN byte equality and
  availability were not verified.
- Playwright MCP initially returned
  `Error: EACCES: permission denied, mkdir
  /opt/playwright-browsers/mcp-chrome-1d18ce5`.
  Retrying with an isolated browser succeeded. MCP was driven over stdio through
  Deno because browser tools were not exposed in the session tool catalogue.
- The full quality gate stopped before running checks because `rust_scorer` was
  absent. The repository’s mandatory UUID and version tests ran separately and
  passed.

## Evidence

- #4415: Published chart pages load CDN scripts without integrity checks, one
  from a floating latest URL (`docs/visualize/bar_chart.html:11`).
- Regression identifier:
  `e2e/cdn_integrity_test.ts::published pages reject replaced CDN assets and accept matching content`.
  Observed red against Develop’s three HTML files: the replacement Bootstrap
  stylesheet was accepted (`integrity refusal`, actual false, expected true).
  The identical final test passed after restoring the fixed HTML.
- The original trigger is closed with no trivial bypass within the CDN-only
  attacker model: each of the six external references has a SHA-384 pin and
  `crossorigin="anonymous"`. Replacing CDN response bytes cannot alter the
  expected digest in the site’s HTML; mismatching resources are refused. This
  does not protect against someone who can change the published HTML itself.
- Playwright MCP loaded the actual pages at 1280×900 with controlled responses
  containing the verified package bytes: four model rows, two XOR bars with
  Plotly 1.58.5, five Cytoscape nodes and eight edges, and a tooltip showing
  `UUID: input-0` and `Influence: 77%`. Tooltip verification emitted Cytoscape’s
  mouseover event. There were no browser console errors.

![Model listings](docs/evidence/issue-4415-models.png)

![XOR bar chart](docs/evidence/issue-4415-bar.png)

![XOR concentric chart with tooltip](docs/evidence/issue-4415-concentric-tooltip.png)

### Asset pins and updates

These are the files beneath `https://cdn.jsdelivr.net/npm/` and the base64
portion of their SHA-384 integrity values:

| Asset                            | Versioned file                                    | SHA-384                                                            |
| -------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| Bootstrap CSS (three references) | `bootstrap@5.3.3/dist/css/bootstrap.min.css`      | `QWTKZyjpPEjISv5WaRU9OFeRpok6YctnYmDr5pNlyT2bRjXh0JMhjY6hW+ALEwIH` |
| Bootstrap bundle                 | `bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js` | `YvpcrYf0tY3lHB60NNkmXc5s9fDVZLESaAA55NDzOxhy9GkcIdslK1eN7N6jIeHz` |
| Cytoscape                        | `cytoscape@3.21.1/dist/cytoscape.min.js`          | `GBe5OmD2fEYScgrRpNRFmHv0tWYwMMX91kIIIMvdfK1Hm0M5RJNQKalCiLWWSIxm` |
| Plotly                           | `plotly.js-dist-min@1.58.5/plotly.min.js`         | `W7FXNbEY44RgDK8MunBe4gETSKi3Qo2bJAXX3PH8v5l3hdabFb9dbCIn3X69OFjX` |

For an update, choose an explicit compatible version, download the exact CDN
file with
`curl --fail --location --compressed --output asset.js <versioned-url>`, compare
its bytes with the corresponding file from the release’s verified npm package,
then compute:

<!-- cspell:ignore dgst -->

```sh
openssl dgst -sha384 -binary asset.js | openssl base64 -A
```

Prefix the result with `sha384-`, update every affected HTML reference and this
table, retain anonymous CORS, and run the regression and normal chart/tooltip
checks. Check the live CDN’s CORS response as part of that update; do not
replace a pin with a digest calculated from unexpected replacement content.

## Test Plan

- Added `e2e/cdn_integrity_test.ts`; no existing tests or expectations were
  removed. `deno test -A e2e/cdn_integrity_test.ts < /dev/null` passed (one
  test, six page/control scenarios covering all six external references). Each
  CDN reference must be requested, accepted for matching controls and refused
  for replacements; execution and computed CSS checks verify the effects. Pass a
  Chromium executable after `--` on hosts without `/usr/local/bin/chromium`.
- Observed the final regression fail with the base HTML and pass with the fixed
  HTML, using the same harness and dependency resolution.
- Targeted `deno fmt --check`, `deno lint`, `deno check` and `git diff --check`
  passed for the changed HTML and browser test as applicable.
- `deno test -A test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts < /dev/null`
  passed: 24 tests.
- `timeout 1200 ./quality.sh < /dev/null` failed at preflight:
  `Native rust_scorer is required (quality.sh default) but was not found.` No
  full-suite success is claimed. No gate checks were weakened.
- Documentation search found no surviving production references to the floating
  Plotly URL, and no separate manual section describing these chart pages. Graft
  reported no graph; repository searches supplied the file locations.

## Deno regression avoided

The browser harness runs through Deno’s npm support with a pinned dependency; no
Node manifest, install directory or Node test runner was added.

## Merge verification

Full quality execution remains pending a provisioned `rust_scorer` binary. CI
and routine review are pending the completion phase. Live CDN delivery was not
checked; normal rendering used verified package bytes and browser-enforced SRI.
Push and PR creation are assigned to the completion phase.
