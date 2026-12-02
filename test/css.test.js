"use strict";
/* Guard the stylesheet against dead rules (ISSUE-010).

   The stylesheet is inlined into every consumer of the build, so a rule whose class
   left with the interface it styled is shipped to applicants and to the website and
   Streamlit copies. Nothing detected that, and roughly 440 lines of it accumulated —
   the cross-carrier comparison table, the print-sheet/ack-sheet system, and the
   pre-release-78 carrier-panel and condition-picker styles. This is the check that
   would have caught each of them. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { deadRules } = require("../scripts/css-audit.js");

const root = path.resolve(__dirname, "..");
const { dead, corrupt, rules } = deadRules();

assert.ok(rules.length > 0, "The audit must find rules to judge; an empty parse is a broken audit, not a clean sheet.");
assert.deepEqual(
  dead.map((rule) => `${rule.context ? rule.context + " " : ""}${rule.wholeRule ? rule.selector : rule.deadParts.join(", ")} (no: ${rule.unused.join(", ")})`),
  [],
  "Dead CSS: these selectors name classes or ids no markup or script can produce. Remove the selector, or restore the class that uses it."
);
// HCE-023: deleting a rule's selector while leaving its declarations behind is worse
// than a dead rule — the browser discards the whole block, so the styles vanish and a
// selector-based audit has nothing left to notice.
assert.deepEqual(
  corrupt.map((rule) => `${rule.context ? rule.context + " " : ""}L${rule.line}-${rule.endLine}: ${rule.text}`),
  [],
  "Broken CSS: a declaration block with no selector in front of it. Restore the selector or remove the block whole."
);

// The audited file must be the one that ships: the builder inlines css/styles.css
// into dist/app.html, so a mismatch means the guard is watching a different sheet.
// Ensure the build exists; build it if missing (HCE-025)
try { fs.accessSync(path.join(root, "dist/app.html")); }
catch { require("child_process").execSync("npm run build", { cwd: root, stdio: "inherit" }); }
const css = fs.readFileSync(path.join(root, "css/styles.css"), "utf8");
const build = fs.readFileSync(path.join(root, "dist/app.html"), "utf8");
assert.ok(build.includes(css.trim()), "dist/app.html must inline the audited css/styles.css");

console.log(`Passed stylesheet audit: ${rules.length} rules, none unreachable, none missing its selector, all inlined into the build.`);
