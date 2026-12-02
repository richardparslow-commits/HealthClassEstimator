#!/usr/bin/env node
/* Build the self-contained single-file HTML used by the Streamlit deployment.

   Inlines css/styles.css into a <style> tag and js/{intake-questions,state,engine,app}.js
   into inline <script> tags (intake-questions -> state -> engine -> app document order),
   replacing the dynamic cache-busted script loader, because a relative href/script src
   cannot resolve inside a Streamlit component iframe. The deployment receives this output
   plus a manifest of it (scripts/write-artifact-manifest.js) and verifies the pair
   before serving it; there is no second implementation of this build anywhere,
   because the two drifted while there was one.

   js/rules.js and js/underwriting-engine.js are not in the inlined list and must never be
   (HCE-003): they hold the carrier tables, guide document IDs and PDF hashes, and the
   carrier screens Engine.run / Engine.compare, which no applicant-facing screen calls.
   They are loaded by the test suite only. The guard at the end of this script fails the
   build if carrier content reaches the output by any route.

   Usage:  node scripts/build-embedded.js [output-path]
   Default output: dist/app.html
*/
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, "dist", "app.html");

const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let index = read("index.html");
const css = read("css/styles.css");
const sources = ["js/intake-questions.js", "js/state.js", "js/engine.js", "js/app.js"].map(read);

// Capture the release version before the loader that defines it is stripped,
// so the embedded build still exposes window.HCE_VERSION (the acknowledgment
// record prints "App version N" — same as the desktop/index.html build).
const versionMatch = index.match(/var HCE_VERSION = "(\d+)"/);
if (!versionMatch) {
  console.error("ERROR: could not find HCE_VERSION in index.html — aborting.");
  process.exit(1);
}
const versionScript = "<script>\nwindow.HCE_VERSION = \"" + versionMatch[1] + "\"; // stamped by build-embedded.js\n</script>\n";

// Inline the stylesheet — a relative href cannot resolve inside the iframe.
// NB: split/join instead of String.replace: replace() interprets $ patterns in
// the replacement string (e.g. "$$" collapses to "$"), which would corrupt
// JS source containing "$$".
index = index.split(/<link rel="stylesheet"[^>]*>/).join("<style>\n" + css + "\n</style>");

// Drop the dynamic cache-busted script loader (anchored on its comment so the
// build fails loudly if the loader's structure changes) and inline the scripts.
index = index.split(/<script>\s*\/\* Single cache-busting version[\s\S]*?<\/script>/).join("");

const inline = versionScript + sources.map((src) => "<script>\n" + src + "\n</script>").join("\n");
index = index.split("</body>").join(inline + "\n</body>");

/* `createElement("script")` is the loader's signature and appears nowhere else in the
   sources (js/app.js builds elements from a tag parameter and never passes "script").
   The strip above is anchored on the loader's comment, so a document whose loader
   survived for any other reason — including an edit to that comment — still has to
   fail the build: without this marker, renaming the comment defeats both the strip
   and the "Single cache-busting" check, and the build silently emits a document that
   loads js/ over the network. */
if (
  index.includes('href="css/') ||
  index.includes('src="js/') ||
  index.includes("Single cache-busting") ||
  index.includes('createElement("script")')
) {
  console.error("ERROR: build output still references external assets or the loader — aborting.");
  process.exit(1);
}

/* HCE-003: the carrier tables and the carrier screens are internal, and the repository's
   own policy is that the public estimator holds no insurer-specific scoring table. The
   check runs on the output bytes rather than on the source list above, so re-adding a file
   to that list fails here instead of shipping carrier criteria to every visitor. The
   document-hash and guide-URL material lives only in js/rules.js, which these markers name:
   PRODUCT_RULES / RULE_SOURCES / BUILD_CHARTS / VITAL_RULES are its tables, and
   UnderwritingEngine is the file that reads them. */
const CARRIER_MARKERS = ["PRODUCT_RULES", "RULE_SOURCES", "BUILD_CHARTS", "VITAL_RULES", "UnderwritingEngine"];
const carrierFound = CARRIER_MARKERS.filter((marker) => index.includes(marker));
if (carrierFound.length) {
  console.error("ERROR: build output carries internal carrier material (" + carrierFound.join(", ") + ") — js/rules.js and js/underwriting-engine.js must not be inlined. Aborting.");
  process.exit(1);
}
if (/js\/(rules|underwriting-engine)\.js/.test(index)) {
  console.error("ERROR: build output still names js/rules.js or js/underwriting-engine.js — aborting.");
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, index);
// Byte length, not String length: the artifact is UTF-8, so multi-byte
// punctuation would report a size that does not match the file on disk.
console.log("Built " + path.relative(ROOT, OUT) + " (" + Buffer.byteLength(index) + " bytes)");
