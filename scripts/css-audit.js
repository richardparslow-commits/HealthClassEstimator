#!/usr/bin/env node
/* Find stylesheet rules that no element can match, and gate on them.

   Dead CSS is not only clutter: this stylesheet is inlined into every consumer of
   the build, and a rule whose class was removed with the interface it styled keeps
   describing behaviour the product no longer has. Release 78 shipped roughly 440
   lines of it — the cross-carrier comparison table, the print-sheet/ack-sheet
   system whose replacement prints through a popup window, and the carrier-panel,
   condition-picker and acknowledgement-chip styles from the interface before the
   edition-specific interview (ISSUE-010). Nothing detected it, so it accumulated.

   A rule is dead when any class or id its selector requires is referenced nowhere:
   a compound such as `.result-hero .hero-meta` cannot match when `hero-meta` is
   built by no code path, even though `result-hero` is. A selector *list* is judged
   part by part (HCE-023): `.source-panel, .migration-notice` kept shipping
   `.source-panel` — a name no markup or script can produce — because the live part
   beside it made the whole rule look alive. Each dead part is reported on its own,
   and the rule as a whole is called removable only when every part is dead.

   References are read from the two places a class or id can legitimately come from:
     - `class=` / `id=` attribute values in index.html, so prose that happens to
       contain a word ("United States flag") cannot keep a dead `.flag` rule alive;
     - string literals in the scripts the build ships — js/intake-questions.js,
       js/state.js, js/engine.js, js/app.js — which is how js/app.js assigns classes
       and ids: `node(tag, cls, text)` writes `className`, and `$()`/`getElementById`
       take ids. js/rules.js and js/underwriting-engine.js are deliberately not read
       here (HCE-003): nothing they contain is ever shipped, so nothing they name may
       hold a shipped rule open.

   js/app.js never assembles a class name from fragments, which is what makes a
   literal search sound. methods below re-assert that assumption rather than trust it.

   Usage:  node scripts/css-audit.js                 # report every dead rule
           node scripts/css-audit.js compare|print   # only matching selectors
   Exit status: 1 when a dead rule was found, 0 when the stylesheet is clean.
*/
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

/* The scripts the build actually ships (scripts/build-embedded.js inlines exactly these).
   js/rules.js and js/underwriting-engine.js are internal (HCE-003) and are never shipped,
   so a class they name cannot justify a rule that ships to applicants. */
const SHIPPED_SCRIPTS = ["intake-questions", "state", "engine", "app"];

function parseArgs(argv) {
  const args = { filter: null, quiet: false };
  for (const value of argv) {
    if (value === "--quiet") args.quiet = true;
    else if (!value.startsWith("--")) args.filter = value;
    else throw new Error("Unknown argument: " + value);
  }
  return args;
}

const escape = (token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* Parse the sheet into rules with absolute source offsets. `start` reaches back to
   the end of the previous rule in the same container, so a rule's own comment is
   part of its range — removing a rule removes the comment that documents it. */
function parse(text, from, to, context, out) {
  let prev = from;
  let i = from;
  while (i < to) {
    if (text[i] === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? to : close + 2;
      continue;
    }
    if (text[i] !== "{") {
      i++;
      continue;
    }
    const head = text.slice(prev, i).replace(/\/\*[\s\S]*?\*\//g, "").trim();
    let depth = 1;
    let j = i + 1;
    while (j < to && depth > 0) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") depth--;
      j++;
    }
    if (head.startsWith("@") && !/^@(font-face|keyframes|page|import|counter-style)/.test(head)) {
      // A container (@media, @supports) holds further rules; record it so its parts
      // can be reported, and recurse for the rules inside it.
      out.push({ selector: head, start: prev, end: j, context: context.slice(), container: true, tokens: [] });
      parse(text, i + 1, j - 1, context.concat(head), out);
    } else if (head && !/[;}]/.test(head)) {
      // One selector list is split so each part is judged on its own: a stale name
      // beside a live one must not condemn the whole rule.
      const parts = head.split(",").map((part) => part.trim()).filter(Boolean);
      out.push({ selector: head, parts, start: prev, end: j, context: context.slice() });
    } else {
      /* A declaration block with no selector in front of it — the shape left behind when
         a rule's selector is deleted and its body is left in place. The browser throws
         away everything up to the stray "}", so the styles simply stop existing and every
         reader of the sheet still counts it as clean (HCE-023). */
      out.push({ selector: head, parts: [], start: prev, end: j, context: context.slice(), corrupt: true });
    }
    prev = j;
    i = j;
  }
}

function sources() {
  const css = fs.readFileSync(path.join(ROOT, "css/styles.css"), "utf8");
  const markup = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const scripts = SHIPPED_SCRIPTS.map((name) => fs.readFileSync(path.join(ROOT, "js", name + ".js"), "utf8")).join("\n");
  const attributes = [];
  for (const match of markup.matchAll(/(?:class|id)\s*=\s*"([^"]*)"/g)) attributes.push(match[1]);
  return { css, references: attributes.join(" ") + "\n" + scripts };
}

/* A class name built from fragments (`node("span", "chip-" + type)`, a template
   literal, or a variable handed to classList) would look unreferenced here, and this
   audit would then delete a live rule. The app assigns classes from literals today;
   that is checked rather than documented and hoped for. `n.className = cls` inside
   the node() helper is fine — cls arrives from the literal at each call site. */
const ASSEMBLED_CLASS = [
  /node\([^,]*,\s*(?:"[^"]*"\s*\+|'[^']*'\s*\+|`[^`]*\$\{)/,
  /classList\.(?:add|remove|toggle)\(\s*[^"'`)]/,
  /className\s*=\s*[^;\n]*\+[^;\n]*(?:;|$)/,
];
function assertLiteralClassNames(scripts) {
  for (const pattern of ASSEMBLED_CLASS) {
    const found = scripts.match(pattern);
    if (found) {
      throw new Error(
        "A class name is assembled at runtime (" + found[0].trim() + "). This audit matches class names as " +
          "literals, so it cannot see that one: keep class names literal, or teach scripts/css-audit.js to resolve them."
      );
    }
  }
}

function deadRules(options = {}) {
  const filter = options.filter ? new RegExp(options.filter, "i") : null;
  const { css, references } = sources();
  assertLiteralClassNames(SHIPPED_SCRIPTS.map((n) => fs.readFileSync(path.join(ROOT, "js", n + ".js"), "utf8")).join("\n"));
  const referenced = (token) =>
    new RegExp("(^|[^A-Za-z0-9_-])" + escape(token) + "([^A-Za-z0-9_-]|$)").test(references);

  const rules = [];
  parse(css, 0, css.length, [], rules);
  const lineOf = (offset) => css.slice(0, offset).split("\n").length;

  const corrupt = rules
    .filter((rule) => rule.corrupt)
    .map((rule) => ({
      context: rule.context.join(" "),
      line: lineOf(rule.start),
      endLine: lineOf(rule.end),
      text: css.slice(rule.start, Math.min(rule.end, rule.start + 200)).replace(/\s+/g, " ").trim(),
    }));

  const found = [];
  for (const rule of rules) {
    if (rule.container || rule.corrupt) continue;
    if (filter && !filter.test(rule.selector)) continue;
    const parts = rule.parts.map((part) => {
      const tokens = [...part.matchAll(/[.#]([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
      return { part, tokens, unused: tokens.filter((token) => !referenced(token)) };
    });
    if (!parts.length) continue;
    // Each part of the list stands on its own. `.source-panel, .migration-notice` is
    // half dead, and the live half is no reason to keep shipping the dead one.
    const deadParts = parts.filter((entry) => entry.tokens.length && entry.unused.length === entry.tokens.length);
    if (!deadParts.length) continue;
    found.push({
      selector: rule.selector.replace(/\s+/g, " "),
      context: rule.context.join(" "),
      line: lineOf(rule.start),
      endLine: lineOf(rule.end),
      deadParts: deadParts.map((entry) => entry.part.replace(/\s+/g, " ")),
      wholeRule: deadParts.length === parts.length,
      unused: [...new Set(deadParts.flatMap((entry) => entry.unused))],
    });
  }
  return {
    dead: found,
    corrupt,
    rules: rules.filter((rule) => !rule.container && !rule.corrupt),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { dead, corrupt, rules } = deadRules({ filter: args.filter });
  if (!args.quiet) {
    for (const rule of corrupt) {
      const where = rule.context ? rule.context + " " : "";
      console.log(`BROKEN  L${rule.line}-${rule.endLine}  ${where}${rule.text}   <-- a declaration block with no selector: its selector was deleted and its body was not`);
    }
    for (const rule of dead) {
      const where = rule.context ? rule.context + " " : "";
      const what = rule.wholeRule ? rule.selector : rule.deadParts.join(", ");
      const shape = rule.wholeRule ? "whole rule" : rule.deadParts.length + " of " + rule.selector;
      console.log(`DEAD  L${rule.line}-${rule.endLine}  ${where}${what}   <-- never referenced: ${rule.unused.join(", ")}  (${shape})`);
    }
    console.log(`\n${dead.length} dead selector(s); ${corrupt.length} broken block(s); ${rules.length - dead.length} referenced rule(s) of ${rules.length} class/id rules in css/styles.css.`);
  }
  if (dead.length || corrupt.length) {
    console.error(
      "\nA rule no element can match is shipped to every consumer of the build, and a declaration block whose " +
        "selector was deleted silently drops those styles. Remove the dead selector(s) and the broken block(s), " +
        "or restore the class that uses them (see scripts/css-audit.js)."
    );
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { deadRules };
