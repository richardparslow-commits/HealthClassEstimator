#!/usr/bin/env node
/* Fail when a workflow reads a repository file over raw.githubusercontent.com.

   Both consumer-parity jobs used to read the deployed copy that way, and the CDN
   keeps serving the previous commit for minutes after a push (measured: ~3 minutes
   on 2026-10-16). A run dispatched just after a deploy therefore judged the release
   before it, and because the artifact and its manifest were two separate requests
   they could come from two different commits — a combination that never shipped,
   which reads as "edited outside the build" and sends someone to republish a copy
   that was already correct. Both jobs now fetch one commit with git and print the
   commit they read (commit ae6ab00), and the live website read is cache-proof in
   scripts/check-consumer-parity.js.

   This is the guard that keeps that from coming back. It fails on a CDN read
   anywhere in a workflow — a `run:` line, an `env:` value, a `uses:` reference —
   rather than trying to decide which URLs name a deployed copy: the CDN is stale
   for every repository it serves, and a guard that has to classify URLs is one
   someone can argue past.

   Prose is not a fetch. A comment line is skipped, shell comments inside a `run:`
   block included, so a workflow (and this file) can still explain the bug it was
   fixed from — that explanation is the reason the shape is recognisable.

   What to do instead, and the reason to print the commit:

     git init --quiet deployed
     git -C deployed remote add origin https://github.com/<owner>/<repo>.git
     git -C deployed fetch --quiet --depth 1 origin <ref>   # branch, tag or full SHA
     git -C deployed checkout --quiet --detach FETCH_HEAD
     git -C deployed rev-parse HEAD                          # name what was read

   Usage:  node scripts/check-workflow-fetches.js              # .github/workflows
           node scripts/check-workflow-fetches.js --dir <dir>  # any directory
   Exit status: 0 when no workflow reads from the CDN; 1 otherwise, or 1 when there
   are no workflow files to check at all — a scan of nothing passes for the wrong
   reason.
*/
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

// raw.github.com is the legacy hostname for the same CDN; matching both keeps this
// guard working if a URL is copied from an older run log. Domains are
// case-insensitive, so the match is too.
const CDN = /raw\.githubusercontent\.com|raw\.github\.com/i;
const WORKFLOW = /\.ya?ml$/i;
const SCRIPT = /\.(?:js|mjs|py|sh)$/i;

function parseArgs(argv) {
  const args = { dir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") args.dir = argv[++i];
    else if (a === "--help" || a === "-h") args.help = true;
    else throw new Error("Unknown argument: " + a);
  }
  // `--dir` without a value is a mistake, and treating it as "scan the default"
  // would quietly check something other than what was asked for.
  if (args.dir === undefined) throw new Error("--dir needs a directory");
  return args;
}

// Every line of every file of interest, minus the ones that cannot fetch anything.
// `extRe` selects which file kinds to scan (workflows by default, scripts for the
// repository guard), and the walk is recursive so a nested file cannot hide.
function findCdnReads(dir, extRe = WORKFLOW, commentMarks = ["#"]) {
  const files = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (extRe.test(name)) files.push(full);
    }
  };
  walk(dir);
  files.sort();
  const findings = [];
  for (const file of files) {
    fs.readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, index) => {
        const text = line.trim();
        // Prose is not a fetch. Workflow/shell `#` comments and script `//`, `#` and
        // block-comment `*` lines can explain the bug without naming a read that happens.
        if (!text || commentMarks.some((mark) => text.startsWith(mark))) return;
        if (!CDN.test(text)) return;
        findings.push({ file, line: index + 1, text: text.replace(/\s+/g, " ").slice(0, 200) });
      });
  }
  return { files, findings };
}

// Every workflow must declare an explicit top-level `permissions:` block so the
// GITHUB_TOKEN is never given the repository's default scope. Returns the names of
// the workflows that omit it.
function missingPermissions(dir) {
  const missing = [];
  for (const name of fs.readdirSync(dir).filter((n) => WORKFLOW.test(n)).sort()) {
    const text = fs.readFileSync(path.join(dir, name), "utf8");
    const head = text.slice(0, text.indexOf("jobs:") >= 0 ? text.indexOf("jobs:") : text.length);
    if (!/^permissions:\s*$/m.test(head)) missing.push(name);
  }
  return missing;
}

function report(result, dir) {
  if (!result.files.length) {
    throw new Error("No workflow files found in " + dir + " — a check that scans nothing passes for the wrong reason.");
  }
  if (!result.findings.length) {
    console.log("Passed: " + result.files.length + " workflow file(s) read no repository file over raw.githubusercontent" + ".com.");
    return 0;
  }
  for (const finding of result.findings) {
    // Relative inside the repository, absolute outside it: a fixture in a temp
    // directory should not be reported as a chain of "../".
    const relative = path.relative(process.cwd(), finding.file);
    console.log("  " + (relative.startsWith("..") ? finding.file : relative) + ":" + finding.line + "  " + finding.text);
  }
  console.log("");
  console.log("FAIL — a workflow reads a repository file over raw.githubusercontent" + ".com.");
  console.log("       That CDN keeps serving the previous commit for minutes after a push (measured");
  console.log("       ~3 minutes on 2026-10-16), so a run shortly after a deploy compares the release");
  console.log("       before it. Two files read separately can even come from two different commits,");
  console.log("       which is reported as \"edited outside the build\" for a copy that is correct.");
  console.log("       Fetch one commit with git instead, and print the commit that was read:");
  console.log("         git init --quiet deployed");
  console.log("         git -C deployed remote add origin https://github.com/<owner>/<repo>.git");
  console.log("         git -C deployed fetch --quiet --depth 1 origin <ref>");
  console.log("         git -C deployed checkout --quiet --detach FETCH_HEAD");
  console.log("       A comment naming the CDN is not a fetch, so keep the explanation and drop the URL.");
  return 1;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(fs.readFileSync(__filename, "utf8").split("*/")[0].replace(/^[\s\S]*?\/\*/, "").trim());
    return 0;
  }
  // `--dir` mode scans exactly that directory (fixtures and one-off checks), keeping the
  // exported `findCdnReads`/`report` contract intact.
  if (args.dir) {
    const dir = path.resolve(process.cwd(), args.dir);
    if (!fs.existsSync(dir)) throw new Error("No workflow directory at " + dir);
    return report(findCdnReads(dir), dir);
  }
  // The repository guard (no `--dir`) covers the workflows, the helper scripts that can
  // read a deployed copy, and the least-privilege invariant that every workflow declares
  // an explicit top-level `permissions:`.
  const wfDir = path.join(ROOT, ".github", "workflows");
  const scriptsDir = path.join(ROOT, "scripts");
  if (!fs.existsSync(wfDir)) throw new Error("No workflow directory at " + wfDir);
  const wf = findCdnReads(wfDir);
  const scripts = findCdnReads(scriptsDir, SCRIPT, ["#", "//", "*", "/*"]);
  const perms = missingPermissions(wfDir);
  const problems = [];
  for (const finding of wf.findings) problems.push("workflow " + finding.file + ":" + finding.line + "  " + finding.text);
  for (const finding of scripts.findings) problems.push("script " + finding.file + ":" + finding.line + "  " + finding.text);
  for (const name of perms) problems.push("workflow " + path.join(wfDir, name) + "  declares no explicit top-level permissions:");
  if (!problems.length) {
    console.log("Passed: " + wf.files.length + " workflow file(s) and " + scripts.files.length + " script file(s) read no repository file over raw.githubusercontent" + ".com, and every workflow declares top-level permissions.");
    return 0;
  }
  for (const p of problems) console.log("  " + p);
  console.log("");
  console.log("FAIL — a workflow/script reads a deployed copy over raw.githubusercontent" + ".com, or a workflow lacks an explicit top-level permissions: block.");
  return 1;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error("workflow-fetch-check: " + error.message);
    process.exitCode = 1;
  }
}

module.exports = { findCdnReads, CDN, SCRIPT, missingPermissions };
