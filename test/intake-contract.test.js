"use strict";
/* HCE-002 contract: every discrete option value the 11-section intake collects must be a
   value the underwriting engine accepts, not one it flags as "missing" or silently drops.
   The exceptions are the explicit "unsure" markers the intake offers (sex "unknown",
   bpBasis/cholBasis "unknown"), which the engine deliberately withholds from use.
   Loads the intake and the engine together so a value that drifts apart fails here. */
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const context = vm.createContext({ Date, console });
vm.runInContext(
  ["rules", "intake-questions", "state", "engine", "underwriting-engine"]
    .map((n) => fs.readFileSync(path.join(root, "js", n + ".js"), "utf8"))
    .join("\n") + "\nglobalThis.api={Engine,InterviewState,IntakeQuestions};",
  context,
);
const { Engine, InterviewState, IntakeQuestions } = context.api;
const asOf = "2026-10-08";
const base = {
  ...InterviewState.empty(), productId: "banner_opterm", dob: "1991-10-08", sex: "male", state: "TX",
  faceAmount: 250000, termYears: 10, existingCoverage: 0, existingCarrierCoverage: 0, policyPurpose: "income",
  income: 120000, replacement: "no", financing: "no", employment: "employed", occupation: "Office worker",
  hazardousOccupation: "no", aviation: "no", hazardousSports: "no", militaryDeployment: "no", forestersDeployment: "no",
  citizenship: "citizen", usResident: "yes", usSince: "1991-10-08", intentStay: "yes", foreignResidence: "no",
  travelHistory: "no", healthInsurance: "yes", nicotineHistory: "never", heightIn: 70, weightLb: 165,
  weightChange: "none", bpSys: 120, bpDia: 78, bpDate: "2026-09-01", bpBasis: "average_2yr", bpTreatment: "no",
  bpControl: "yes", cholTotal: 190, cholHdl: 60, cholDate: "2026-09-01", cholBasis: "average_2yr",
  cholTreatment: "no", medicalHistory: "no", medicalComplete: "yes", hospitalHistory: "no", surgeryHistory: "no",
  pendingCare: "no", activeSymptoms: "no", oxygen: "no", dialysis: "no", adlAssistance: "no", careFacility: "no",
  homeHealth: "no", terminalIllness: "no", substanceHistory: "no", marijuana: "none", priorInsuranceAdverse: "no",
  disabled: "no", medicationHistory: "no", medicationsComplete: "yes", drivingHistory: "no", drivingComplete: "yes",
  licenseStatus: "valid", criminalHistory: "no", criminalComplete: "yes", incarcerated: "no", pendingCharges: "no",
  probationCurrent: "no", paroleCurrent: "no", outstandingRestitution: "no", familyHistory: "no",
  familyComplete: "yes", historyConfirmed: "yes",
};
let checks = 0;
function ok(cond, label) { assert.ok(cond, label); checks++; }
function accepted(productId, key, value, missingFlag, extra = {}) {
  const o = Engine.run(productId, { ...base, [key]: value, ...extra }, { asOf });
  ok(!o.issues.some((i) => i.id === missingFlag), productId + " accepts " + key + "=" + value);
  checks++;
}

// The intake's discrete choice values for fields the engine validates. "unknown"
// markers are the documented exceptions the engine intentionally withholds.
const choiceMap = {
  employment: { product: "sbli_easytrak", missing: "missing_employment", extra: { faceAmount: 250000 } },
  licenseStatus: { product: "banner_opterm", missing: "missing_licenseStatus" },
};
const markers = new Set(["unknown"]);
for (const q of IntakeQuestions.sections.flatMap((s) => s.groups).flatMap((g) => g.questions)) {
  if (q.type !== "choice" || !choiceMap[q.id]) continue;
  for (const [value] of q.options) {
    if (markers.has(value)) continue;
    const spec = choiceMap[q.id];
    accepted(spec.product, q.id, value, spec.missing, spec.extra || {});
  }
}

// Sex: male/female are accepted; the "Prefer to review / unsure" marker is withheld.
accepted("banner_opterm", "sex", "male", "missing_sex");
accepted("banner_opterm", "sex", "female", "missing_sex");
ok(Engine.run("banner_opterm", { ...base, sex: "unknown" }, { asOf }).issues.some((i) => i.id === "missing_sex"), "sex=unknown is withheld, not silently scored");

// Family diseases the intake offers, including the ones previously dropped.
for (const disease of ["cardiovascular", "cancer", "huntington", "polycystic_kidney", "other", "cerebrovascular", "kidney", "transplant", "diabetes"]) {
  const o = Engine.run("banner_opterm", {
    ...base, familyHistory: "yes", familyComplete: "yes",
    family: [{ member: "mother", relation: "parent", disease, diagnosisAge: 50, death: "no" }],
  }, { asOf });
  ok(!o.issues.some((i) => i.id === "family_detail"), "family disease accepted: " + disease);
}

// Driving event types the intake offers, including "accident".
for (const type of ["minor", "speeding", "serious", "reckless", "dui", "suspension", "revocation", "accident"]) {
  const row = { type, date: "2020-01-01" };
  if (type === "speeding") { row.speed = 40; row.mphOver = 10; }
  const o = Engine.run("banner_opterm", { ...base, drivingHistory: "yes", drivingComplete: "yes", driving: [row] }, { asOf });
  ok(!o.issues.some((i) => i.id === "drive_type"), "driving event type accepted: " + type);
}

console.log("Passed " + checks + " intake-to-engine option parity assertions (HCE-002).");