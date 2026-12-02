"use strict";
const fs=require("fs"),path=require("path"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
// Ensure the build exists; build it if missing (HCE-025)
try { fs.accessSync(path.join(root,"dist/app.html")); }
catch { require("child_process").execSync("npm run build", { cwd: root, stdio: "inherit" }); }
const html=fs.readFileSync(path.join(root,"dist/app.html"),"utf8"),index=fs.readFileSync(path.join(root,"index.html"),"utf8");
const version=index.match(/var HCE_VERSION = "(\d+)"/)[1];
assert.ok(html.includes('window.HCE_VERSION = "'+version+'"'));
assert.ok(!html.includes('src="js/')&&!html.includes('href="css/')&&!html.includes("Single cache-busting"));
// HCE-003: four shipped scripts execute in dependency order (rules.js moved out of the build)
const positions=["const IntakeQuestions =","const InterviewState =","const Engine =","const App ="].map(marker=>html.indexOf(marker));
assert.ok(positions.every((p,i)=>p>=0&&(!i||p>positions[i-1])),"Four shipped scripts must execute in dependency order (HCE-003)");
assert.equal((html.match(/const Engine =/g)||[]).length,1,"Only the audited engine is deployed");
// HCE-003: The built artifact must not contain PRODUCT_RULES or carrier guide URLs
assert.ok(!html.includes("PRODUCT_RULES"), "Built artifact must not contain PRODUCT_RULES (HCE-003)");
assert.ok(!html.includes("RULE_SOURCES"), "Built artifact must not contain carrier source URLs (HCE-003)");
console.log("Passed standalone version, asset, script-order, single-engine, and decoupling checks.");
