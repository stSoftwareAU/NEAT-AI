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
- Chromium parses each matching control with `DOMParser` and sets the digest and
  anonymous CORS attributes on external scripts and stylesheets. The browser
  handles mixed-case HTML names. Rejection cases serve the published HTML
  unchanged. Both cases use harmless replacement assets and suppress local
  modules.
- The browser test imports pinned Playwright directly so restoring the base
  import map cannot manufacture a regression failure. `deno.lock` adds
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

## Evidence

- #4415: Published chart pages load CDN scripts without integrity checks, one
  from a floating latest URL (`docs/visualize/bar_chart.html:11`).
- Regression identifier:
  `test/docs/PublishedPagesCdnIntegrity.ts::published pages reject replaced CDN assets and accept matching content`.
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

- The browser regression now lives under `test/docs/`. The normal `./quality.sh`
  test and lint steps include it, and the CI coverage workflow selects it
  through `scripts/shard_test_files.ts`. Local verification found the test in
  the shard list and confirmed exactly-once coverage across eight shards. A
  local coverage run also recorded the passing test in JUnit.
- Run `deno test -A test/docs/PublishedPagesCdnIntegrity.ts` to check all six
  requests, resource errors, script execution and computed CSS. Set
  `CHROMIUM_PATH` to override browser discovery. The test checks standard Linux
  Chrome and Chromium locations and Playwright’s browser installation. A missing
  browser fails the test.
- Chromium passed both scenarios on each of the three pages and on temporary
  copies with uppercase script tags and mixed-case link and attribute names. The
  same test failed on Develop’s HTML as described above.
- The browser regression and the 24 tests in
  `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts` passed together with the gate’s
  preload, parallel execution and leak tracing.
- Deno formatting, lint and type checks passed, along with Markdown lint and
  `git diff --check`.

## Deno regression avoided

The browser harness uses Deno’s npm support with a pinned dependency. It adds no
Node manifest, install directory or Node test runner.

## Merge verification

The full `./quality.sh` run stopped at preflight because the native
`rust_scorer` binary was unavailable. GitHub Actions must confirm coverage and
CodeQL on the pushed revision. Live CDN delivery remains unverified.
