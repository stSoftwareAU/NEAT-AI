/// <reference lib="dom" />
// deno-lint-ignore-file no-await-in-loop
// Keep browser scenarios sequential to bound Chromium resource use.
// cspell:ignore fulfill
import { assertEquals } from "@std/assert";
// Resolve the harness even when the security gate restores the base import map.
// deno-lint-ignore no-import-prefix
import { chromium } from "npm:playwright@1.58.2";

const pages = [
  "index.html",
  "visualize/bar_chart.html",
  "visualize/concentric_chart.html",
];
const assetSelector = 'script[src^="https://"], link[href^="https://"]';
const script = "globalThis.cdnReplacementExecuted = true;";
const stylesheet = ":root { --cdn-replacement-applied: yes; }";

async function integrity(content: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-384",
    new TextEncoder().encode(content),
  );
  return `sha384-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

function browserPath(): string {
  const override = Deno.env.get("CHROMIUM_PATH");
  if (override) return override;

  // GitHub's Ubuntu runners provide Google Chrome.
  for (
    const path of [
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/local/bin/chromium",
      chromium.executablePath(),
    ]
  ) {
    try {
      if (Deno.statSync(path).isFile) return path;
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  throw new Error(
    "Install Chrome or Chromium, or set CHROMIUM_PATH to the browser executable.",
  );
}

Deno.test("published pages reject replaced CDN assets and accept matching content", async () => {
  const browser = await chromium.launch({
    executablePath: browserPath(),
    args: ["--no-sandbox"],
  });
  try {
    const scriptHash = await integrity(script);
    const styleHash = await integrity(stylesheet);
    for (const file of pages) {
      const html = await Deno.readTextFile(
        new URL(`../../docs/${file}`, import.meta.url),
      );
      for (const matching of [true, false]) {
        const context = await browser.newContext();
        try {
          const page = await context.newPage();
          const requested: string[] = [];
          await page.addInitScript(`
            globalThis.cdnRejected = [];
            addEventListener("error", (event) => {
              const url = event.target.src || event.target.href;
              if (url) globalThis.cdnRejected.push(url);
            }, true);
          `);
          // Only matching controls change the published markup.
          const body = matching
            ? await page.evaluate(
              ({ html, selector, scriptHash, styleHash }) => {
                const doc = new DOMParser().parseFromString(html, "text/html");
                for (const asset of doc.querySelectorAll(selector)) {
                  asset.setAttribute("crossorigin", "anonymous");
                  asset.setAttribute(
                    "integrity",
                    asset.tagName === "SCRIPT" ? scriptHash : styleHash,
                  );
                }
                return "<!doctype html>" + doc.documentElement.outerHTML;
              },
              { html, selector: assetSelector, scriptHash, styleHash },
            )
            : html;
          await context.route("**/*", async (route) => {
            const url = new URL(route.request().url());
            if (url.hostname === "pages.test") {
              await route.fulfill({ contentType: "text/html", body });
            } else {
              requested.push(url.href);
              await route.fulfill({
                contentType: url.pathname.endsWith(".css")
                  ? "text/css"
                  : "text/javascript",
                headers: { "Access-Control-Allow-Origin": "*" },
                body: url.pathname.endsWith(".css") ? stylesheet : script,
              });
            }
          });
          // Local modules are irrelevant to the CDN execution boundary.
          await context.route(
            "https://pages.test/**/*.js",
            (route) =>
              route.fulfill({ contentType: "text/javascript", body: "" }),
          );
          await page.goto(`https://pages.test/${file}`, { waitUntil: "load" });
          const assets = await page.locator(
            assetSelector,
          ).evaluateAll(
            (elements) =>
              elements.map((element) => ({
                url: element.getAttribute("src") ??
                  element.getAttribute("href")!,
                script: element.tagName === "SCRIPT",
              })),
          );
          assertEquals(
            assets.length,
            file.endsWith("concentric_chart.html")
              ? 3
              : file === "index.html"
              ? 1
              : 2,
          );
          const rejected = await page.evaluate(
            "globalThis.cdnRejected",
          ) as string[];
          for (const asset of assets) {
            assertEquals(
              requested.includes(asset.url),
              true,
              `${file}: requested ${asset.url}`,
            );
            assertEquals(
              rejected.includes(asset.url),
              !matching,
              `${file}: integrity refusal for ${asset.url}`,
            );
          }
          assertEquals(
            await page.evaluate(() =>
              Reflect.get(globalThis, "cdnReplacementExecuted") === true
            ),
            matching && assets.some((asset) => asset.script),
            `${file}: replacement script execution`,
          );
          assertEquals(
            await page.evaluate(
              'getComputedStyle(document.documentElement).getPropertyValue("--cdn-replacement-applied").trim()',
            ),
            matching ? "yes" : "",
            `${file}: replacement stylesheet application`,
          );
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
});
