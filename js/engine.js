/* Applicant-facing, carrier-neutral profile of what was reported. This file is the
 * one the browser runs: it makes no health-class, carrier, route, benefit-design or
 * eligibility claim, and it carries no carrier table, guide URL or document hash.
 * The carrier screens (Engine.run / Engine.compare) and the carrier rule tables live
 * only in the internal underwriting-engine and rules files, which no build inlines —
 * see HCE-003.
 * Dates use calendar anniversaries, never approximate "years ago" arithmetic.
 */
"use strict";
const Engine = (() => {
  const present = v => v !== "" && v != null;
  const numeric = v => (typeof v === "number" || typeof v === "string" && v.trim()!=="") && Number.isFinite(Number(v)) ? Number(v) : null;
  function date(v) {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(v + "T00:00:00Z");
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === v ? d : null;
  }
  function shift(v, months) {
    const d = date(v); if (!d) return null;
    const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
    const last = new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
    d.setUTCDate(Math.min(day,last)); return d.toISOString().slice(0,10);
  }
  function ageAt(dob, asOf, basis = "last") {
    if (!date(dob) || !date(asOf) || dob > asOf) return null;
    const b = date(dob), a = date(asOf);
    let n = a.getUTCFullYear() - b.getUTCFullYear();
    const birthday = shift(dob,n*12);
    if (birthday > asOf) n--;
    if (basis === "nearest") {
      const last = date(shift(dob,n*12)), next = date(shift(dob,(n+1)*12));
      if (a-last >= next-a) n++;
    }
    return n;
  }
  function within(v, months, asOf, inclusive = false) {
    return !!date(v) && v <= asOf && (inclusive ? v >= shift(asOf,-months) : v > shift(asOf,-months));
  }
  // Product-neutral screening deliberately makes no health-class, carrier, route,
  // benefit-design or eligibility claim. In particular, never use a default
  // carrier's rules to turn an unknown product into a favorable class.
  function profile(input = {}, options = {}) {
    const d = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const asOf = options.asOf || new Date().toISOString().slice(0,10);
    if (!date(asOf)) throw new Error("Assessment date must be a valid YYYY-MM-DD date.");
    const missing = [], concerns = [], otherReview = [], measurements = [];
    const add = (list, message) => {if (!list.includes(message))list.push(message);};
    const known = value => value !== "" && value != null && value !== "unknown";
    const answer = (key, label) => {
      if (!["yes","no"].includes(d[key])) {add(missing,"Confirm "+label+".");return null;}
      return d[key] === "yes";
    };
    const history = (key, listKey, label, concernText) => {
      const yes = answer(key,label), rows = d[listKey];
      if (!Array.isArray(rows) || rows.some(r=>!r || typeof r !== "object" || Array.isArray(r))) {
        add(missing,"Recheck the saved "+label+" entries.");
        return [];
      }
      if (yes && !rows.length) add(missing,"Provide details for "+label+".");
      if (yes) add(concerns,concernText);
      if (yes === false && rows.length) add(missing,"Reconcile "+label+" with its listed entries.");
      return rows;
    };

    const age = ageAt(d.dob,asOf);
    if (age === null) add(missing,"Enter a valid date of birth on or before the assessment date.");
    else if (age < 18) add(concerns,"Juvenile applications require separate age-appropriate insurance underwriting.");
    else if (age > 120) add(missing,"Enter a valid date of birth (a plausible applicant age is required).");
    // Completeness across the always-visible questions of the 11-section intake
    // (HCE-001). Free-text "if known" / optional evidence (face amount, income,
    // employer, contact details, the vitals an applicant may not have) stays
    // optional; the intake's "unsure" markers are withheld as needing confirmation.
    const requireChoice = (key,label,allowed) => {
      if (!allowed.includes(d[key]) || d[key] === "unknown") { add(missing,"Confirm "+label+"."); return false; }
      return true;
    };
    const states = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP".split(" "));
    requireChoice("sex","sex recorded at birth",["male","female"]);
    if (!states.has(d.state)) add(missing,"Confirm the state of residence.");
    requireChoice("citizenship","citizenship or immigration status",["citizen","permanent","visa","itin","other"]);
    for (const [key,label] of [
      ["usResident","US residence"],["intentStay","intent to remain in the US"],["foreignResidence","planned foreign residence"],
      ["travelHistory","foreign travel in the past two years or planned next two years"],["replacement","whether coverage replaces a policy"],
      ["financing","premium financing"],["hazardousOccupation","hazardous occupation"],["aviation","private aviation"],
      ["hazardousSports","hazardous sports"],["militaryDeployment","current or ordered hazardous military deployment"],
      ["drivingHistory","driving history"],["criminalHistory","criminal history"],["incarcerated","current incarceration"],
      ["pendingCharges","pending criminal charges"],["probationCurrent","current probation"],["paroleCurrent","current parole"],
      ["priorInsuranceAdverse","past rated, declined or postponed life insurance"],["healthInsurance","US health insurance"]
    ]) requireChoice(key,label,["yes","no"]);
    requireChoice("employment","work status",["employed","retired","disabled","student","homemaker","unemployed","other"]);
    requireChoice("licenseStatus","current driver's license status",["valid","never","restricted","suspended","revoked","expired"]);
    requireChoice("policyPurpose","purpose of coverage",["income","mortgage","family","estate","business","final_expense","other"]);
    requireChoice("weightChange","weight change in the last 12 months",["none","loss","gain"]);
    requireChoice("marijuana","marijuana use",["none","past","current","medical"]);
    if (!known(d.fullLegalName)) add(missing,"Confirm the applicant's full legal name.");
    const height = numeric(d.heightIn), weight = numeric(d.weightLb);
    let bmi = null;
    if (height === null || height < 36 || height > 100)
      add(missing,"Enter a valid height in inches.");
    if (weight === null || weight < 30 || weight > 1000)
      add(missing,"Enter a valid current weight.");
    if (height !== null && height >= 36 && height <= 100 &&
        weight !== null && weight >= 30 && weight <= 1000) {
      bmi = weight * 703 / (height * height);
      measurements.push("Height "+height+" in; weight "+weight+" lb; calculated BMI "+bmi.toFixed(1)+".");
    }
    if (d.weightChange === "loss" && d.weightCause !== "intentional")
      add(concerns,"Reported weight loss needs its cause and stability reviewed.");
    if (d.weightChange === "unknown")
      add(missing,"Confirm recent weight change.");
    const sys=numeric(d.bpSys), dia=numeric(d.bpDia);
    if (sys !== null && dia !== null && sys >= 60 && sys <= 260 && dia >= 30 && dia <= 160)
      measurements.push("Reported blood pressure "+sys+"/"+dia+" mmHg (not a medical diagnosis).");
    else if (known(d.bpSys) || known(d.bpDia)) add(missing,"Recheck both blood-pressure values.");
    const total=numeric(d.cholTotal), hdl=numeric(d.cholHdl);
    if (total !== null && hdl !== null && total >= 40 && total <= 700 && hdl >= 5 && hdl <= 200)
      measurements.push("Reported total cholesterol "+total+" mg/dL; HDL "+hdl+" mg/dL.");
    else if (known(d.cholTotal) || known(d.cholHdl)) add(missing,"Recheck both cholesterol values.");

    const nicotine = d.nicotineHistory;
    if (!["never","yes"].includes(nicotine)) add(missing,"Confirm tobacco and nicotine history.");
    const nicotineRows = Array.isArray(d.nicotine) ? d.nicotine : null;
    if (!nicotineRows || nicotineRows.some(r=>!r || typeof r !== "object" || Array.isArray(r)))
      add(missing,"Recheck tobacco and nicotine entries.");
    if (nicotine === "yes") {
      add(concerns,"Disclosed tobacco or nicotine history needs product-specific timing and evidence reviewed by an insurer.");
      if (!nicotineRows?.length) add(missing,"List the disclosed tobacco and nicotine products.");
      if (d.nicotineComplete !== "yes") add(missing,"Confirm the nicotine history is complete.");
    }
    if (nicotine === "never" && nicotineRows?.length)
      add(missing,"Reconcile the no-use answer with saved nicotine entries.");

    const conditionRows = history("medicalHistory","conditions","past and current physical diagnoses",
      "Disclosed medical history requires individualized review; a condition alone is not an automatic exclusion.");
    for (const condition of conditionRows) {
      if ((!known(condition.id) || condition.id === "other" && !known(condition.name)) ||
          !known(condition.status) || !known(condition.diagnosisDate))
        add(missing,"Confirm the diagnosis, status and date for every condition.");
    }
    const hospitalRows = history("hospitalHistory","hospitals","hospitalizations",
      "Reported hospitalizations require review of cause and recovery.");
    const procedureRows = history("surgeryHistory","surgeries","operations and procedures",
      "Reported surgeries and procedures require review of their reason and outcome.");
    for (const row of [...hospitalRows,...procedureRows]) {
      if (!known(row.date) || !known(row.reason)) add(missing,"Confirm date and reason for each hospitalization or procedure.");
    }
    history("medicationHistory","medications","prescription history",
      "Reported prescriptions should be reviewed with their indications, not used as diagnoses.");
    history("familyHistory","family","biological family history",
      "Reported family history may warrant closer review; it does not determine a class.");
    for (const key of ["medicalComplete","medicationsComplete","familyComplete","historyConfirmed"]) {
      if (d[key] !== "yes") add(missing,"Confirm "+({
        medicalComplete:"the medical history",medicationsComplete:"the prescription list",
        familyComplete:"the family history",historyConfirmed:"all submitted answers"
      })[key]+" is complete.");
    }
    for (const [key,label] of [
      ["pendingCare","pending tests or treatment"],["activeSymptoms","unexplained symptoms"],
      ["oxygen","prescribed oxygen"],["dialysis","dialysis"],["adlAssistance","daily-living assistance"],
      ["careFacility","facility or hospice care"],["homeHealth","home nursing care"],
      ["terminalIllness","terminal illness"],["substanceHistory","substance-use history"],
      ["disabled","recent disability"]]) {
      // The revised interview gathers substance history once in dated alcohol
      // and drug records; do not demand the old redundant aggregate answer.
      if (key === "substanceHistory" && d.intakeRevision === "2026-11") continue;
      if (answer(key,label)) add(concerns,"Reported "+label+" calls for individual review.");
    }
    if (d.pendingCare === "yes" && !known(d.pendingDetails))
      add(missing,"Describe pending care.");
    if (d.activeSymptoms === "yes" && !known(d.symptomDetails))
      add(missing,"Describe unexplained symptoms.");
    if (d.substanceHistory === "yes" && !known(d.substanceDetails))
      add(concerns,"Clarify the substance-use treatment and timing.");
    if (d.marijuana === "current" || d.marijuana === "medical" || d.marijuana === "past")
      add(concerns,"Disclosed marijuana use needs context and review.");
    for (const [key,label] of [
      ["hazardousOccupation","hazardous occupation"],["aviation","private aviation"],
      ["hazardousSports","hazardous activities"],["militaryDeployment","military deployment"],
      ["drivingHistory","driving history"],["criminalHistory","criminal history"],
      ["pendingCharges","pending charges"],["probationCurrent","current probation"],
      ["paroleCurrent","current parole"],["financing","premium financing"]]) {
      if (d[key] === "yes") add(otherReview,"Reported "+label+" may affect an insurer's nonmedical review.");
    }
    // New carrier-neutral sectioned intake. Legacy fixtures and rule-only
    // paths do not receive these additional requirements.
    if (d.intakeRevision === "2026-11") {
    if (Object.hasOwn(d,"mentalHistory")) {
      history("mentalHistory","mentalConditions","mental health conditions",
        "Reported mental health diagnoses or care require individualized review.");
      if (d.mentalRiskNow === "yes")
        add(concerns,"Current thoughts of self-harm require immediate support. In the United States, call or text 988; for immediate danger call 911. This tool cannot alert anyone.");
      else if (!["yes","no"].includes(d.mentalRiskNow))
        add(missing,"Confirm current safety and whether help is needed.");
    }
    for (const [key,label] of [
      ["militaryService","past military service"],["bankruptcyHistory","past personal/business bankruptcy"],
      ["existingInsurance","existing insurance or annuities"],["recentApplications","recent insurance applications"],
      ["travelHistory","foreign travel"],["foreignResidence","foreign residence"],
      ["hazardousOccupation","occupational hazards"],["mentalHistory","mental health history"],
      ["alcoholPastYear","alcohol use within the past year"],["alcoholProblem","alcohol misuse or treatment"],
      ["drugHistory","non-prescribed or illicit drug use"],["licenseRestrictedMedical","medical driving restrictions"],
      ["supervisionRecent","past court supervision"],["mobilityEquipment","recent mobility or respiratory equipment"],
      ["transplantRecommended","organ/tissue transplant recommendation"]
    ]) {
      if (Object.hasOwn(d,key) && !["yes","no"].includes(d[key]))
        add(missing,"Confirm "+label+".");
    }
    const flagged=[
      ["mentalWorkImpact","mental-health-related work limitations"],
      ["mentalPsychiatricCare","psychiatric or hospital mental health care"],
      ["mentalSuicidalHistory","past suicidal thoughts or attempts"],
      ["alcoholProblem","alcohol-use problems or treatment"],
      ["drugHistory","non-prescribed or illicit substance use"],
      ["prescribedNotTaking","a prescribed medicine not currently being taken"],
      ["abnormalLabs","abnormal laboratory results under observation"],
      ["disabilityWork","recent health-related inability to work"],
      ["transplantRecommended","transplant history or recommendation"],
      ["covidComplications","recent COVID-19 complications"],
      ["mobilityEquipment","recent mobility or medical equipment use"]
    ];
    for(const [key,label] of flagged)if(d[key]==="yes")add(concerns,"Reported "+label+" requires individual review.");
    if(Array.isArray(d.substances)&&d.substances.some(r=>r.treatment==="yes"))
      add(concerns,"Reported advice or treatment for substance use requires individual review.");
    for(const [key,label] of [
      ["bankruptcyHistory","bankruptcy history"],["militaryService","military service"],
      ["foreignResidence","extended foreign residence"],["travelHistory","international travel"],
      ["hazardousSports","hazardous sports"],["aviation","aviation"],
      ["recentApplications","recent insurance applications"]
    ])if(d[key]==="yes")add(otherReview,"Reported "+label+" should be discussed with a licensed broker.");
    const additionalRecords=[
      ["bankruptcies","bankruptcy"],["insurancePolicies","existing coverage"],
      ["recentInsuranceApps","recent application"],["substances","substance-use"],
      ["mentalConditions","mental-health"],["avocations","avocation"],["flights","aviation"]
    ];
    for (const [key,label] of additionalRecords) {
      if (Object.hasOwn(d,key) && !Array.isArray(d[key]))
        add(missing,"Recheck the saved "+label+" records.");
    }
    }
    const status = missing.length ? "needs_details" :
      (concerns.length || otherReview.length) ? "review" : "profile_complete";
    return {
      status, assessed:asOf, age, bmi, measurements, missing, concerns, otherReview,
      completeness:missing.length ? "Information incomplete" : "Entered answers confirmed",
      healthClass:null, finalClass:null, benefitTier:null,
      productId:null, carrier:null, route:null
    };
  }
  return {profile, ageAt, within, shift, present, numeric, date};
})();
