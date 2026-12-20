"use strict";
/* Fixtures for scripts/check-workflow-coverage.js.

   The guard exists because the gate quietly stopped covering the branch that ships:
   audit-checks.yml ran on `pull_request` and on pushes to every branch except main,
   which was correct while main changes arrived as pull requests (the last merged one
   was on 2026-10-10) and wrong every day since, when they arrived as pushes. No run
   after that date exists, so twelve suites — parity, the drift alert, the workflow
   guards, the canary decision, the interpreter pin, the publish read-back, and the
   browser suite that was invoked by nothing at all — could not fail before a release.

   These fixtures are the guard's own cases, each a shape that must not pass: the
   branch filter that caused this, a schedule-only invocation, a comment that names a
   command, a longer script name that contains a shorter one, a fixture no script
   runs, and a repository with nothing to check. Then the real repository is checked
   through the module, and the workflows are read to confirm the suites are wired.

   Needs only node and git-free filesystem work; the browser suite it checks is run
   by audit-checks.yml, not here.
*/
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts", "check-workflow-coverage.js");
const { auditCoverage, runsOnPushToMain } = require(script);
let checks = 0;
function equal(actual, expected, label) {
  assert.equal(actual, expected, label);
  checks++;
}
function ok(actual, label) {
  assert.ok(actual, label);
  checks++;
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "hce-workflow-coverage-"));

// A small repository to shape: two suites, so a case can cover one and leave the
// other unreachable.
function makeRepo(name, { workflows, scripts, files = [] }) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(path.join(dir, "workflows"), { recursive: true });
  fs.mkdirSync(path.join(dir, "test"), { recursive: true });
  for (const [file, text] of Object.entries(workflows)) fs.writeFileSync(path.join(dir, "workflows", file), text);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, scripts }, null, 2) + "\n");
  for (const file of ["alpha", "beta"]) {
    const command = scripts["test:" + file] || scripts.test || "";
    if (command.includes("test/" + file + ".test.js")) fs.writeFileSync(path.join(dir, "test", file + ".test.js"), '"use strict";\n');
  }
  for (const file of files) fs.writeFileSync(path.join(dir, "test", file + ".test.js"), '"use strict";\n');
  return dir;
}

function run(dir) {
  const result = spawnSync(process.execPath, [script, "--dir", path.join(dir, "workflows"), "--package", path.join(dir, "package.json")], {
    cwd: root,
    encoding: "utf8",
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

const SUITES = { test: "node test/alpha.test.js", "test:beta": "node test/beta.test.js" };

/* --- a suite covered on main passes -------------------------------------- */

const covered = makeRepo("covered", {
  workflows: {
    "ci.yml": ["on:", "  push:", "  pull_request:", "jobs:", "  verify:", "    steps:", "      - run: npm test"].join("\n") + "\n",
    "nightly.yml": ["on:", "  schedule:", "    - cron: \"0 3 * * *\"", "jobs:", "  nightly:", "    steps:", "      - run: npm run test:beta"].join("\n") + "\n",
  },
  scripts: SUITES,
  files: ["beta"],
});
// `npm test` covers alpha and the nightly covers beta, but the nightly is scheduled;
// beta must therefore be reported, which is the whole point of reading triggers.
const scheduledOnly = run(covered);
equal(scheduledOnly.status, 1, "a suite run only by a scheduled workflow does not count as covered");
ok(/test:beta {2}\(npm run test:beta\)/.test(scheduledOnly.out), "the failure names the suite that cannot run");
ok(/nightly\.yml {2}\(not on main\)/.test(scheduledOnly.out), "and shows the workflow that runs it but not on main");

fs.writeFileSync(
  path.join(covered, "workflows", "nightly.yml"),
  ["on:", "  push:", "  schedule:", "    - cron: \"0 3 * * *\"", "jobs:", "  nightly:", "    steps:", "      - run: npm run test:beta"].join("\n") + "\n"
);
const nowCovered = run(covered);
equal(nowCovered.status, 0, "adding a push trigger to the workflow that runs it makes it covered: " + nowCovered.err);
ok(/test:beta\s+← nightly\.yml/.test(nowCovered.out), "the pass names which workflow runs each suite");
ok(/test\s+← ci\.yml/.test(nowCovered.out), "and does so per suite");

/* --- the branch filter that caused this ---------------------------------- */

const excluded = makeRepo("excluded", {
  workflows: {
    "ci.yml": ["on:", "  pull_request:", "  push:", "    branches-ignore: [main]", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: npm run test:beta"].join("\n") + "\n",
  },
  scripts: SUITES,
  files: ["beta"],
});
const excludedRun = run(excluded);
equal(excludedRun.status, 1, "a workflow that excludes main does not cover anything");
ok(/test {2}\(npm run test\)/.test(excludedRun.out) && /test:beta {2}/.test(excludedRun.out), "both suites are named: " + excludedRun.out);
ok(/ci\.yml {2}\(not on main\)/.test(excludedRun.out), "and the workflow is reported as not running on main");
ok(/cannot run when main changes/.test(excludedRun.out), "the verdict says what the consequence is");

// The same file with the filter removed covers both, so the failure is about the
// trigger and not about how the workflow was read.
fs.writeFileSync(
  path.join(excluded, "workflows", "ci.yml"),
  ["on:", "  pull_request:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: npm run test:beta"].join("\n") + "\n"
);
equal(run(excluded).status, 0, "removing the branch filter is the fix");

/* --- a comment is not a run --------------------------------------------- */

const commented = makeRepo("commented", {
  workflows: {
    "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      # npm run test:beta is covered by the nightly", "      - run: npm test"].join("\n") + "\n",
  },
  scripts: SUITES,
  files: ["beta"],
});
const commentedRun = run(commented);
equal(commentedRun.status, 1, "a command named only in a comment does not count as a run");
ok(/test:beta/.test(commentedRun.out), "and the suite it named is reported as uncovered");

/* --- metadata and unreachable steps are not a run ------------------------- */

for (const [label, steps] of [
  ["a step name", ["      - name: npm run test:beta", "        run: echo hi"]],
  ["an env value", ["      - run: echo hi", "        env:", "          NOTE: npm run test:beta"]],
  ["an inline comment", ["      - run: echo hi # npm run test:beta"]],
  ["an if: false step", ["      - if: false", "        run: npm run test:beta"]],
  ["an if: false step with the key after run", ["      - run: npm run test:beta", "        if: ${{ false }}"]],
]) {
  const inert = makeRepo("inert-" + label.replace(/\W+/g, "-"), {
    workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", ...steps].join("\n") + "\n" },
    scripts: SUITES,
    files: ["beta"],
  });
  const inertRun = run(inert);
  equal(inertRun.status, 1, label + " does not count as running a suite");
  ok(/test:beta {2}/.test(inertRun.out), "and test:beta is reported as uncovered for " + label);
}

const falseJob = makeRepo("false-job", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    if: false", "    steps:", "      - run: npm test", "      - run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(falseJob).status, 1, "a job under if: false runs nothing");

const blockRun = makeRepo("block-run", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - name: both", "        run: |", "          echo hi", "          npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(blockRun).status, 0, "a command in a run: block scalar still counts");

/* --- additional security tests for pentest mitigation -------------------- */

// Test that `with:` parameter values don't count as execution
const withParam = makeRepo("with-param", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - uses: actions/setup-node@v3", "        with:", "          note: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(withParam).status, 1, "a suite name in a with: parameter does not count as execution");
ok(/test:beta {2}/.test(run(withParam).out), "and test:beta is reported as uncovered");

// Test that `if:` expression text doesn't count as execution
const ifExpression = makeRepo("if-expression", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - if: github.event_name == 'push' # npm run test:beta", "        run: echo hi"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(ifExpression).status, 1, "a suite name in an if: expression does not count as execution");

// Test various constant-false if: conditions
for (const [label, ifValue] of [
  ["literal false", "false"],
  ["expression false", "${{ false }}"],
  ["zero", "0"],
  ["empty string single quotes", "''"],
  ["empty string double quotes", '""'],
  ["null", "null"],
  ["negated true", "!true"],
  ["negated true with space", "! true"],
  ["quoted false", '"false"'],
  ["quoted false with expression", '${{ "false" }}'],
]) {
  const constantFalse = makeRepo("constant-false-" + label.replace(/\W+/g, "-"), {
    workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - if: " + ifValue, "        run: npm run test:beta"].join("\n") + "\n" },
    scripts: SUITES,
    files: ["beta"],
  });
  equal(run(constantFalse).status, 1, "if: " + ifValue + " (" + label + ") prevents execution");
  ok(/test:beta {2}/.test(run(constantFalse).out), "and test:beta is uncovered for " + label);
}

// Test that context-dependent if: conditions are NOT filtered (they might execute)
const contextIf = makeRepo("context-if", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - if: github.event_name == 'push'", "        run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(contextIf).status, 0, "a context-dependent if: condition is treated as potentially executable");

// Test inline comment with quotes (should strip correctly)
const inlineQuoted = makeRepo("inline-quoted", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", '      - run: echo "test" # npm run test:beta'].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(inlineQuoted).status, 1, "inline comment after quoted string does not count");

// Test that suite name in job-level if: false is not counted
const jobIfFalse = makeRepo("job-if-false-metadata", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "  beta-suite:", "    if: false", "    steps:", "      - run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(jobIfFalse).status, 1, "a job with if: false does not execute its steps");

// Test multiple inline comments and edge cases
const complexInline = makeRepo("complex-inline", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: echo 'npm run test:beta' # this is just a comment about npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(complexInline).status, 1, "suite name in both quoted string and inline comment does not count");

// Test that run: under a with: block doesn't count (not a step's run:)
const runUnderWith = makeRepo("run-under-with", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - uses: some/action@v1", "        with:", "          run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(runUnderWith).status, 1, "run: under with: is not a step's run: command");

// Test block scalar with inline comment in content
const blockWithComment = makeRepo("block-with-comment", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: |", "          # This comment mentions npm run test:beta", "          echo done"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(blockWithComment).status, 1, "comment inside block scalar does not count as execution");

// Test that actual execution in block scalar works
const blockWithExecution = makeRepo("block-with-execution", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: |", "          echo starting", "          npm run test:beta", "          echo done"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(blockWithExecution).status, 0, "actual command in block scalar is recognized");

// Test if: with expression containing suite name
const ifWithSuiteName = makeRepo("if-with-suite-name", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - if: contains('npm run test:beta', 'beta')", "        run: echo hi"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(ifWithSuiteName).status, 1, "suite name in if: expression does not count");

// Test env: block with suite name
const envBlock = makeRepo("env-block", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: echo hi", "        env:", "          DESCRIPTION: npm run test:beta is tested elsewhere"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(envBlock).status, 1, "suite name in env: block does not count");

// Test job-level env with suite name
const jobEnv = makeRepo("job-env", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    env:", "      NOTE: npm run test:beta", "    steps:", "      - run: npm test"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(jobEnv).status, 1, "suite name in job-level env does not count");

// Test that if: ${{ false }} with extra whitespace is recognized
const ifFalseWhitespace = makeRepo("if-false-whitespace", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - if: ${{  false  }}", "        run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(ifFalseWhitespace).status, 1, "if: with whitespace around false is recognized as constant false");

// Test step with if: after run: (order shouldn't matter)
const ifAfterRun = makeRepo("if-after-run-order", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - name: beta", "        run: npm run test:beta", "        if: false"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(ifAfterRun).status, 1, "if: false after run: still prevents execution");

// Test nested job with if: false at job level
const nestedJobIf = makeRepo("nested-job-if", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "  beta-job:", "    if: ${{ false }}", "    steps:", "      - name: run beta", "        run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(nestedJobIf).status, 1, "job-level if: false prevents all steps from executing");

/* --- direct invocations and complete job reachability --------------------- */

for (const [label, command, expected] of [
  ["printed-command", "echo npm run test:beta", 1],
  ["printed-filename", "echo test/beta.test.js", 1],
  ["read-filename", "cat test/beta.test.js", 1],
  ["direct-invocation", "node test/beta.test.js", 0],
  ["named-invocation", "npm run test:beta", 0],
]) {
  const repo = makeRepo("invocation-" + label, {
    workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: " + command].join("\n") + "\n" },
    scripts: SUITES,
    files: ["beta"],
  });
  equal(run(repo).status, expected, label + " has the expected coverage verdict");
}

const truthyString = makeRepo("truthy-string", {
  workflows: { "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - if: ${{ 'false' }}", "        run: npm run test:beta"].join("\n") + "\n" },
  scripts: SUITES,
  files: ["beta"],
});
equal(run(truthyString).status, 0, "a nonempty single-quoted expression string is truthy");

const disabledJobResult = auditCoverage({
  dir: path.join(falseJob, "workflows"),
  packagePath: path.join(falseJob, "package.json"),
  testDir: path.join(falseJob, "test"),
});
equal(disabledJobResult.uncovered.map(({ suite }) => suite.name).join(","), "test,test:beta",
  "every step of a disabled job is uncovered, not just its first step");

/* --- a longer script name is a different suite --------------------------- */

const prefix = makeRepo("prefix", {
  workflows: {
    "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test", "      - run: npm run test:beta-extras"].join("\n") + "\n",
  },
  scripts: SUITES,
  files: ["beta"],
});
const prefixRun = run(prefix);
equal(prefixRun.status, 1, "npm run test:beta-extras does not cover test:beta");
ok(/test:beta {2}/.test(prefixRun.out), "the suite is still reported as uncovered");

/* --- a fixture no script runs -------------------------------------------- */

const orphan = makeRepo("orphan", {
  workflows: {
    "ci.yml": ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: npm test"].join("\n") + "\n",
  },
  scripts: SUITES,
  files: ["beta"],
});
fs.writeFileSync(path.join(orphan, "test", "orphan.test.js"), "\"use strict\";\n");
const orphanRun = run(orphan);
equal(orphanRun.status, 1, "a test file no script runs fails the check");
ok(/test\/orphan\.test\.js {2}— no test\* script runs it/.test(orphanRun.out), "the failure names the file and why");

/* --- nothing to check ---------------------------------------------------- */

const empty = path.join(scratch, "empty");
fs.mkdirSync(path.join(empty, "workflows"), { recursive: true });
fs.mkdirSync(path.join(empty, "test"), { recursive: true });
fs.writeFileSync(path.join(empty, "package.json"), JSON.stringify({ name: "empty", scripts: SUITES }, null, 2) + "\n");
const noWorkflows = run(empty);
equal(noWorkflows.status, 1, "a directory with no workflows fails rather than passing");
ok(/No workflow files found/.test(noWorkflows.err), "and says why that is a failure");

const noSuites = path.join(scratch, "no-suites");
fs.mkdirSync(path.join(noSuites, "workflows"), { recursive: true });
fs.mkdirSync(path.join(noSuites, "test"), { recursive: true });
fs.writeFileSync(path.join(noSuites, "workflows", "ci.yml"), ["on:", "  push:", "jobs:", "  verify:", "    steps:", "      - run: echo hi"].join("\n") + "\n");
fs.writeFileSync(path.join(noSuites, "package.json"), JSON.stringify({ name: "no-suites", scripts: { build: "node scripts/build.js" } }, null, 2) + "\n");
const noScripts = run(noSuites);
equal(noScripts.status, 1, "a repository with no suites fails rather than passing");
ok(/No test\* scripts/.test(noScripts.err), "and says that a scan of nothing is not a pass");

/* --- an exception has to be a decision ----------------------------------- */

assert.throws(
  () => auditCoverage({ dir: path.join(covered, "workflows"), packagePath: path.join(covered, "package.json"), exceptions: { "test:beta": "  " }, testDir: path.join(covered, "test") }),
  /has no reason/,
  "an exception without a reason is refused"
);
checks++;
assert.throws(
  () => auditCoverage({ dir: path.join(covered, "workflows"), packagePath: path.join(covered, "package.json"), exceptions: { "test:gamma": "does not exist" }, testDir: path.join(covered, "test") }),
  /names no suite/,
  "an exception for a suite that does not exist is refused"
);
checks++;

const excepted = auditCoverage({
  dir: path.join(commented, "workflows"),
  packagePath: path.join(commented, "package.json"),
  exceptions: { "test:beta": "needs a browser download, run by hand" },
  testDir: path.join(commented, "test"),
});
equal(excepted.uncovered.length, 0, "a written exception clears the suite");
ok(excepted.covered.some((entry) => entry.exception === "needs a browser download, run by hand"), "and is carried into the report");

/* --- trigger reading ----------------------------------------------------- */

const trigger = (on) => runsOnPushToMain("name: x\n" + on + "jobs:\n  a:\n    steps:\n");
ok(trigger("on:\n  push:\n"), "a bare push trigger covers main");
ok(trigger("on:\n  push:\n    branches: [main]\n"), "branches: [main] covers main");
ok(trigger("on:\n  push:\n    branches:\n      - main\n"), "and so does the block form");
ok(trigger("on:\n  push: { branches: [main] }\n"), "and the inline mapping");
equal(trigger("on:\n  push:\n    branches: [release]\n"), false, "a push scoped to another branch does not cover main");
equal(trigger("on:\n  push:\n    branches-ignore: [main]\n"), false, "excluding main does not cover it");
equal(trigger("on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [release]\n"), true, "another trigger's branch filter is not read as the push's");
equal(trigger("on:\n  pull_request:\n"), false, "pull_request alone does not cover a push to main");
equal(trigger("on:\n  schedule:\n    - cron: \"0 0 * * *\"\n"), false, "a schedule does not cover main");
equal(trigger("on: [push, pull_request]\n"), true, "an inline trigger list that includes push covers main");
equal(trigger("on: {push: {branches: [main]}}\n"), true, "an inline push mapping covering main is read");
equal(trigger("on: {push: {branches: [release]}}\n"), false, "an inline push mapping to another branch does not cover main");
equal(trigger("on: push\n"), true, "a bare inline push trigger covers main");
equal(trigger("on: [pull_request]\n"), false, "an inline list without push does not cover main");
equal(runsOnPushToMain("name: x\njobs:\n"), false, "a workflow with no on: block does not cover main");

/* --- this repository ------------------------------------------------------ */

const real = auditCoverage({
  dir: path.join(root, ".github", "workflows"),
  packagePath: path.join(root, "package.json"),
  testDir: path.join(root, "test"),
});
equal(real.uncovered.length, 0, "every suite in this repository is run by a workflow on a push to main: " + real.uncovered.map((entry) => entry.suite.name).join(", "));
equal(real.unreferenced.length, 0, "and every fixture in test/ is run by one of those suites: " + real.unreferenced.join(", "));
ok(
  real.covered.some((entry) => entry.suite.name === "test:parity" && entry.by.includes("audit-checks.yml")),
  "the audit suite covers parity on main — the regression this guard was written for"
);
ok(
  real.covered.some((entry) => entry.suite.name === "test:ui" && entry.by.includes("audit-checks.yml")),
  "and the browser suite, which no workflow ran at all before"
);
ok(real.mainWorkflows.some((workflow) => workflow.name === "deploy-streamlit.yml"), "the release workflow is recognised as running on main");

const audit = fs.readFileSync(path.join(root, ".github", "workflows", "audit-checks.yml"), "utf8");
ok(!/branches-ignore: \[main\]/.test(audit), "audit-checks.yml no longer excludes main");
ok(/^  push:$/m.test(audit), "it runs on pushes to every branch, main included");
ok(/npm run test:coverage/.test(audit), "and CI runs the coverage guard's fixtures");
ok(/npm run check:workflow-coverage/.test(audit) || /node scripts\/check-workflow-coverage\.js/.test(audit), "and reports the coverage it found");

const browser = audit.slice(audit.indexOf("  browser:"));
ok(/^  browser:/m.test(audit), "the browser suite has its own job so its runtime cannot hide the other results");
// Every offline suite runs in the job that has no browser to download: a step placed
// after a job's installer only runs when the installer worked, so the suite would
// report nothing on the day a download failed. One run had the read-back in there.
ok(
  audit.indexOf("      - name: Verify the publish read-back") < audit.indexOf("  browser:"),
  "the offline publish read-back runs in the verify job, not after the browser job's installer"
);
// The reason this is a list of commands and not a step count: what must not live in
// there is an offline suite, so the assertion names the three commands that belong.
const browserCommands = (browser.match(/npm run [a-z:]+/g) || []).sort();
equal(
  browserCommands.join(", "),
  "npm run build, npm run test:deployed, npm run test:ui",
  "and the browser job holds only the installer, the build and the two suites that need a browser: " + browserCommands.join(", ")
);
ok(/npm ci/.test(browser), "and installs the pinned browser deterministically from the committed lockfile");
ok(/npx playwright install --with-deps chromium/.test(browser), "and the browser it drives");
ok(browser.indexOf("npm run build") < browser.indexOf("npm run test:ui"), "and builds dist/app.html before the suite that visits it");
ok(/npm run test:ui/.test(browser), "then runs the interview flows");

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
equal(pkg.scripts["test:coverage"], "node test/workflow-coverage.test.js", "the fixtures are wired into npm scripts");
equal(pkg.scripts["check:workflow-coverage"], "node scripts/check-workflow-coverage.js", "and the guard can be run by hand");

fs.rmSync(scratch, { recursive: true, force: true });
console.log("Passed " + checks + " workflow-coverage assertions.");
