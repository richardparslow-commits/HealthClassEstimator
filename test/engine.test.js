"use strict";
const fs=require("fs"),path=require("path"),vm=require("vm"),assert=require("node:assert/strict");
const root=path.resolve(__dirname,"..");
const ctx=vm.createContext({Date,console});
// HCE-003: the carrier engine is a separate, never-shipped file. js/engine.js holds only
// the neutral profile; js/underwriting-engine.js attaches Engine.run / Engine.compare, and
// js/rules.js holds the carrier tables. The shipped artifact contains none of the three.
vm.runInContext(["rules","state","engine","underwriting-engine"].map(n=>fs.readFileSync(path.join(root,"js",n+".js"),"utf8")).join("\n")+"\nglobalThis.api={Engine,InterviewState,PRODUCT_RULES,BUILD_CHARTS,RULE_SOURCES};",ctx);
const {Engine,InterviewState,PRODUCT_RULES,BUILD_CHARTS,RULE_SOURCES}=ctx.api;
const asOf="2026-10-08";
const base={...InterviewState.empty(),productId:"banner_opterm",dob:"1991-10-08",sex:"male",state:"TX",faceAmount:500000,termYears:20,existingCoverage:0,existingCarrierCoverage:0,policyPurpose:"income",income:120000,replacement:"no",financing:"no",employment:"employed",occupation:"Office worker",hazardousOccupation:"no",aviation:"no",hazardousSports:"no",militaryDeployment:"no",forestersDeployment:"no",citizenship:"citizen",usResident:"yes",usSince:"1991-10-08",intentStay:"yes",foreignResidence:"no",travelHistory:"no",healthInsurance:"yes",nicotineHistory:"never",heightIn:70,weightLb:165,weightChange:"none",bpSys:120,bpDia:78,bpDate:"2026-09-01",bpBasis:"average_2yr",bpTreatment:"no",bpControl:"yes",cholTotal:190,cholHdl:60,cholDate:"2026-09-01",cholBasis:"average_2yr",cholTreatment:"no",medicalHistory:"no",medicalComplete:"yes",hospitalHistory:"no",surgeryHistory:"no",pendingCare:"no",activeSymptoms:"no",oxygen:"no",dialysis:"no",adlAssistance:"no",careFacility:"no",homeHealth:"no",terminalIllness:"no",substanceHistory:"no",marijuana:"none",priorInsuranceAdverse:"no",disabled:"no",medicationHistory:"no",medicationsComplete:"yes",drivingHistory:"no",drivingComplete:"yes",licenseStatus:"valid",criminalHistory:"no",criminalComplete:"yes",incarcerated:"no",pendingCharges:"no",probationCurrent:"no",paroleCurrent:"no",outstandingRestitution:"no",familyHistory:"no",familyComplete:"yes",historyConfirmed:"yes"};
const clone=x=>JSON.parse(JSON.stringify(x));
const run=(id="banner_opterm",changes={})=>Engine.run(id,{...clone(base),...(id === "uhl_simple20" ? {faceAmount:25000} : {}),...changes,productId:id},{asOf});
let checks=0;
function equal(actual,expected,label){assert.equal(actual,expected,label);checks++;}
function ok(actual,label){assert.ok(actual,label);checks++;}
function review(id,changes,label){const o=run(id,changes);equal(o.status,"manual_review",label);equal(o.healthClass,null,label+" withholds class");return o;}
const family=(member,relation,deathAge,disease="cardiovascular",extra={})=>({member,relation,diagnosisAge:45,death:"yes",deathAge,disease,sex:"female",...extra});
const criminal=(extra={})=>({type:"felony",offense:"Theft",date:"2016-01-01",convictionDate:"2016-02-01",disposition:"convicted",jail:"no",probation:"yes",probationEnd:"2020-02-01",parole:"no",...extra});
const condition=(id,extra={})=>({id,name:id,diagnosisDate:"2020-01-01",status:"current",treatment:"Documented treatment",complications:"no",recurrence:"no",hospitalized:"no",...extra});
const rx=(name,conditionId,extra={})=>({name,conditionId,indication:conditionId,dose:"As prescribed daily",current:"yes",start:"2020-01-01",lastFill:"2026-09-01",...extra});
const cigar={product:"cigar",lastDate:asOf,current:"yes",perMonth:1,perYear:12};
// Quantum ADV4682, Rev. 09-2026, physical page 1: separate juvenile face cap.
let oQuantum;
for (const dob of ["2010-10-08","2009-10-08","2009-10-09"]) {
  oQuantum=run("fg_quantum",{dob,faceAmount:500000});
  equal(oQuantum.status,"manual_review","Quantum juvenile exact cap still needs carrier review");
  equal(oQuantum.healthClass,null,"Quantum juvenile cap never establishes an adult class");
  ok(!oQuantum.issues.some(i=>i.id==="face_limit"),"Quantum juvenile exact cap passes amount screen");
  oQuantum=run("fg_quantum",{dob,faceAmount:500001});
  equal(oQuantum.status,"unavailable","Quantum certain juvenile above $500k fails amount screen");
  equal(oQuantum.issues.find(i=>i.id==="face_limit")?.source?.id,"FG-QT-SPECS","Quantum juvenile cap cites current product sheet");
  equal(oQuantum.issues.find(i=>i.id==="face_limit")?.source?.pages[0],1,"Quantum juvenile cap cites physical page 1");
}
for(const [dob,faceAmount] of [["2009-01-01",500001],["2009-01-01",1000000],["2008-10-08",1000000],["1966-01-01",1000000]]) {
  oQuantum=run("fg_quantum",{dob,faceAmount});
  equal(oQuantum.status,"manual_review","Quantum unknown-age boundary or adult cap remains review");
  equal(oQuantum.healthClass,null,"Quantum unresolved age basis withholds class");
  ok(!oQuantum.issues.some(i=>i.id==="face_limit"),"Quantum possible adult is not excluded by juvenile cap");
  ok(oQuantum.issues.some(i=>i.id==="age_basis"),"Quantum age basis review preserved");
}
equal(run("fg_quantum",{dob:"2009-01-01",faceAmount:1000001}).status,"unavailable","Quantum age uncertainty cannot permit above adult maximum");
equal(run("fg_quantum",{dob:"2008-10-08",faceAmount:49999}).status,"unavailable","Quantum minimum $50k preserved");
equal(run("fg_quantum",{dob:"",faceAmount:600000}).status,"manual_review","Quantum missing DOB cannot establish juvenile cap");
// Quantum's conflicting state statements require a separate NY review gate.
const quantumNY=review("fg_quantum",{state:"NY"},"Quantum NY source conflict requires review");
const quantumNYIssue=quantumNY.issues.find(i=>i.id==="quantum_state_conflict");
ok(quantumNYIssue,"Quantum NY result explains the source conflict");
equal(quantumNYIssue.status,"review","Quantum conflict is a review, not an inferred exclusion");
equal(quantumNYIssue.source.id,"FG-QT-SPECS","Quantum state conflict cites its own current sheet");
equal(quantumNYIssue.source.pages[0],4,"Quantum state conflict cites issuer disclosure on physical page 4");
ok(!quantumNY.issues.some(i=>i.id==="state_limit"),"Quantum NY is not assigned another product's state exclusion");
ok(quantumNY.sources.find(s=>s.id==="FG-QT-SPECS").pages.includes(4),"Result source list includes the state disclosure page");
for(const state of ["TX","NJ","CT",""])ok(!run("fg_quantum",{state}).issues.some(i=>i.id==="quantum_state_conflict"),"Quantum NY conflict does not affect other or unanswered state: "+state);
// Isolated test prerequisite only: production rules remain immutable/unconfirmed.
const quantumRulesSource=fs.readFileSync(path.join(root,"js/rules.js"),"utf8");
const quantumAgeControlRules=quantumRulesSource.replace(/("id": "fg_quantum",[\s\S]*?"ageBasis": )"unconfirmed"/,'$1"last"');
ok(quantumAgeControlRules!==quantumRulesSource,"Independent state-guard test changes only its isolated age prerequisite");
const quantumAgeContext=vm.createContext({Date,console});
vm.runInContext([quantumAgeControlRules,...["state","engine","underwriting-engine"].map(n=>fs.readFileSync(path.join(root,"js",n+".js"),"utf8"))].join("\n")+"\nglobalThis.controlEngine=Engine;",quantumAgeContext);
const quantumKnownAge=state=>quantumAgeContext.controlEngine.run("fg_quantum",{...clone(base),productId:"fg_quantum",state},{asOf});
const quantumNYKnownAge=quantumKnownAge("NY"),quantumTXKnownAge=quantumKnownAge("TX");
ok(!quantumNYKnownAge.issues.some(i=>i.id==="age_basis"),"NY guard test isolates state conflict from age review");
equal(quantumNYKnownAge.status,"manual_review","Quantum NY still requires review after age prerequisite is satisfied");
equal(quantumNYKnownAge.healthClass,null,"State conflict independently withholds a favorable class");
ok(quantumTXKnownAge.healthClass!==null,"Control case confirms state gate is the remaining NY limitation");
equal(PRODUCT_RULES.fg_quantum.ageBasis,"unconfirmed","Controlled test never promotes the actual Quantum age basis");
equal(run("fg_pathsetter",{state:"NY"}).status,"unavailable","Pathsetter's independently documented NY exclusion is preserved");
ok(!run("fg_pathsetter",{state:"NY"}).issues.some(i=>i.id==="quantum_state_conflict"),"Quantum conflict does not leak to another F&G product");
function smoke(extra={}){return {nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product:"cigarette",lastDate:asOf,current:"yes",packsPerDay:0.5}],...extra};}
// Audit P1: missing answers, ignored review flags and optimistic ranges.
equal(run().healthClass,"preferred_plus","B-FIELD pp.4–7 healthy explicit history");
equal(Engine.run("banner_opterm",{}, {asOf}).status,"manual_review","Empty interview cannot receive a favorable class");
equal(Engine.run("banner",base,{asOf}).healthClass,null,"Carrier alone is not product identity");
for(const key of ["dob","sex","state","faceAmount","medicalHistory","criminalHistory","probationCurrent","familyHistory","drivingHistory","usSince","citizenship","nicotineHistory","medicationHistory","historyConfirmed","medicalComplete","familyComplete","drivingComplete","criminalComplete","medicationsComplete"]){review("banner_opterm",{[key]:""},"Missing "+key);review("banner_opterm",{[key]:"unknown"},"Unknown "+key);}
review("banner_opterm",{historyConfirmed:"no"},"Not confirmed is incomplete");
review("banner_opterm",{weightChange:"loss",priorWeightLb:190,weightChangeDate:"2026-09-01",weightCause:"unknown"},"Unexplained loss governs outcome");
let o=run("banner_opterm",{weightLb:280,bpSys:150,bpDia:93,cholTotal:280,cholHdl:36});
equal(o.healthClass,"standard","All limiting criteria intersect at Standard");equal(o.range.low,"standard","No unsupported Preferred Plus range endpoint");equal(o.range.high,"standard","Range matches jointly supported result");
review("banner_opterm",{bpSys:200,bpDia:110},"Outside vitals are reviewed, not a guessed table");
review("banner_opterm",{bpBasis:"current"},"Banner requires two-year BP average");
// Family disease/relationship/age thresholds are carrier specific.
equal(run("banner_opterm",{familyHistory:"yes",family:[family("mother","parent",59)]}).healthClass,"standard_plus","B-FIELD one parental death excludes Preferred");
equal(run("banner_opterm",{familyHistory:"yes",family:[family("brother","sibling",59)]}).healthClass,"preferred","B-FIELD sibling-only death may support Preferred");
review("banner_opterm",{familyHistory:"yes",family:[family("mother","parent",59),family("father","parent",58)]},"B-FIELD both parents fail Standard too");
equal(run("banner_opterm",{familyHistory:"yes",family:[family("mother","parent",59,"cancer",{cancerType:"colon"})]}).healthClass,"preferred_plus","Banner cancer rule not generalized to other carriers");
equal(run("foresters_yourterm_med",{familyHistory:"yes",family:[family("mother","parent",64)]}).healthClass,"standard_plus","D152 p.9 parent death <65 vs <60");
equal(run("foresters_yourterm_med",{familyHistory:"yes",family:[family("mother","parent",65)]}).healthClass,"preferred_plus","D152 exact age65 does not trigger <65");
equal(run("moo_full",{familyHistory:"yes",family:[family("mother","parent",59)]}).healthClass,"standard","D282 p.13 Standard Plus no longer permits one early death");
equal(run("moo_full",{dob:"1966-10-08",familyHistory:"yes",family:[family("mother","parent",59)]}).healthClass,"preferred_plus","MOO disregards at applicant60");
equal(run("moo_full",{familyHistory:"yes",family:[family("mother","parent",59,"cancer",{cancerType:"ovarian"})]}).healthClass,"preferred_plus","MOO opposite-sex gender-specific cancer exception");
equal(run("transamerica_super",{familyHistory:"yes",family:[family("mother","parent",59,"cancer",{cancerType:"colon"})]}).healthClass,"standard_plus","D370 listed parental cancer death");
review("foresters_yourterm_med",{familyHistory:"yes",family:[family("mother","parent",null)]},"Unknown relative death age withholds favorable class");
// Exact driving event windows and distinct Foresters products.
const violations=[{type:"minor",date:"2022-01-01"},{type:"minor",date:"2022-02-01"}];
equal(run("foresters_yourterm_med",{drivingHistory:"yes",driving:violations}).healthClass,"preferred","D152 Your Term <2 moving events in5yrs");
equal(run("foresters_advantage_med",{drivingHistory:"yes",driving:violations}).healthClass,"preferred_plus","D152 AP II <3 events in5yrs");
review("foresters_yourterm_med",{drivingHistory:"yes",driving:Array.from({length:10},(_,i)=>({type:"minor",date:`2026-01-${String(i+1).padStart(2,"0")}`}))},"Ten violations cannot silently pass Standard");
review("banner_opterm",{drivingHistory:"yes",driving:[{type:"dui",date:"2019-01-01"},{type:"dui",date:"2020-01-01"}]},"Repeated DUIs retained independently");
equal(run("banner_beyondterm",{drivingHistory:"yes",driving:[{type:"dui",date:"2024-10-08"}]}).status,"decline_screen","D077 requires single DUI >2yrs");
equal(run("corebridge_legacy",{dob:"1966-10-08",faceAmount:25000,drivingHistory:"yes",driving:[{type:"dui",date:"2026-01-01"}]}).status,"decline_screen","Corebridge DUI24month gate independent of vitals");
equal(run("transamerica_super",{drivingHistory:"yes",driving:[{type:"dui",date:"2026-01-01"}],bpSys:""}).status,"decline_screen","Known DUI exclusion governs with other missing info");
o=review("transamerica_super",{drivingHistory:"yes",driving:[{type:"dui",date:"2025-01-01"}]},"TA recent DUI requires flat-extra review");ok(o.flatExtra,"TA flat extra separate from health class");
equal(run("uhl_otherterm",{drivingHistory:"yes",driving:[{type:"dui",date:"2023-01-01"}]}).status,"decline_screen","UHL Part B five-year DUI");
equal(run("uhl_simple20",{drivingHistory:"yes",driving:[{type:"dui",date:"2023-01-01"}]}).status,"manual_review","UHL Part A doesn't inherit Part B DUI exclusion");
// D152 p.5: the deployment exclusion requires the stated geography/notice.
review("foresters_yourterm_med",{militaryDeployment:"yes"},"Hazardous duties alone require review, not the geographic deployment exclusion");
equal(run("foresters_yourterm_med",{forestersDeployment:"yes"}).status,"decline_screen","Foresters' explicit deployment screen");
review("foresters_yourterm_med",{forestersDeployment:""},"Foresters deployment history needs an explicit answer");
// Current and completed criminal status, not a shared anonymous note.
for(const id of ["foresters_yourterm_med","transamerica_super","fg_quantum"]){equal(run(id,{probationCurrent:"yes"}).status,"decline_screen",id+" current probation");}
equal(run("fg_quantum",{criminalHistory:"yes",criminal:[criminal({probationEnd:"2026-04-08"})]}).status,"decline_screen","D141 release in12mo");
equal(run("foresters_yourterm_med",{criminalHistory:"yes",criminal:[criminal({probationEnd:"2026-04-08"})]}).status,"decline_screen","D152 no-jail probation wait1yr");
equal(run("foresters_yourterm_med",{criminalHistory:"yes",criminal:[criminal({jail:"yes",jailEnd:"2020-01-01",probation:"no",parole:"yes",paroleEnd:"2022-01-01"})]}).status,"decline_screen","D152 jail+parole wait5yr");
review("moo_full",{criminalHistory:"yes",criminal:[criminal({convictionDate:"2021-01-01"})]},"MOO felony10yrs excludes favorable-class assumption");
review("corebridge_legacy",{dob:"1966-10-08",faceAmount:25000,criminalHistory:"yes",criminal:[criminal({type:"arrest",disposition:"dismissed",probation:"no"})]},"Arrest not fabricated as conviction");
// Tobacco is an independent basis; table risk must survive.
o=run("transamerica_super",smoke({weightLb:270}));equal(o.healthClass,"table","D370 substandard build smoker stays substandard");equal(o.tobaccoBasis,"tobacco","Table tobacco basis retained");ok(o.tableRating,"Published BMI table retained");
o=review("banner_opterm",smoke({weightLb:350}),"Out-of-chart smoker requires review");equal(o.tobaccoBasis,"tobacco","Review keeps tobacco status");
const cigarAnswers={nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[cigar],cotinineResult:"negative",cotinineDate:"2026-09-01"};
equal(run("banner_opterm",cigarAnswers).healthClass,"preferred_plus","Banner cigar evidence permits PP");
// Regression: exceptions use an applicant total, not an independently allowed count per row.
for (const id of ["banner_opterm","moo_full","transamerica_super","foresters_yourterm_med","foresters_advantage_med","foresters_smart_med"]) {
  review(id,{...cigarAnswers,nicotine:[{...cigar},{...cigar}]},id+" duplicate/split cigar totals require reconciliation");
  for (const [perMonth,perYear] of [[0,0],[0,1],[1,0],[1,-1],[0.5,6],[1,12.5],[2,1]]) {
    review(id,{...cigarAnswers,nicotine:[{...cigar,perMonth,perYear}]},id+" inconsistent/noninteger cigar counts "+perMonth+"/"+perYear);
  }
}
equal(run("moo_full",{...cigarAnswers,nicotine:[{...cigar,perMonth:2,perYear:24}]}).tobaccoBasis,"non_tobacco","MOO maximum confirmed applicant total remains supported");
review("moo_full",{...cigarAnswers,nicotine:[{...cigar,perMonth:1,perYear:13}]},"Annual total cannot exceed twelve times highest monthly count");

equal(run("foresters_yourterm_med",cigarAnswers).healthClass,"preferred","Foresters cigar maximum is Preferred");
review("banner_opterm",{...cigarAnswers,cotinineDate:""},"Cigar exception needs specimen date");
equal(run("banner_opterm",{...cigarAnswers,nicotine:[cigar,{product:"cigarette",current:"no",lastDate:"2025-01-01"}]}).healthClass,"standard_plus","Other tobacco3yr prevents Banner PP cigar class while preserving eligible NT basis");
for(const id of ["john_hancock","quility","national_life"]){o=run(id,cigarAnswers);equal(o.status,"manual_review",id+" unverified source does not crash or quote");}
o=run("foresters_strong",{nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product:"vape",current:"yes",lastDate:asOf}]});equal(o.tobaccoBasis,"non_tobacco","Strong Foundation cigarette-only definition");
equal(run("foresters_yourterm_nonmed",{nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product:"vape_no_nicotine",current:"yes",lastDate:asOf}]}).tobaccoBasis,"tobacco","Your Term nonmed includes zero-nicotine vapes");
// Product eligibility, state, visa, amount, travel and source scope.
equal(run("corebridge_legacy",{dob:"1966-10-08",faceAmount:25000,state:"NY"}).status,"unavailable","NY Corebridge product availability");
equal(run("corebridge_legacy",{dob:"1966-10-08",faceAmount:25000,foreignResidence:"yes"}).status,"unavailable","Foreign residence cannot receive Level");
equal(run("fg_quantum",{faceAmount:800000,citizenship:"permanent"}).status,"unavailable","Quantum noncitizen $300k cap");
review("fg_quantum",{citizenship:""},"Unknown citizenship is review, not ineligibility");
equal(run("fg_quantum",{faceAmount:200000,citizenship:"visa",visaType:"B2",visaExpiry:"2028-01-01"}).status,"unavailable","Quantum visa list enforced");
review("banner_opterm",{travelHistory:"yes",travels:[{country:"France",start:"2027-01-01",end:"2027-01-14",purpose:"Vacation"}]},"Country current risk sent to review");
equal(run("fg_quantum",{dob:"1965-10-08"}).status,"unavailable","Quantum issue-age max60");
equal(run("moo_tle",{dob:"1966-10-08",faceAmount:500000}).status,"unavailable","2026 TLE age60 max450k");
equal(run("foresters_yourterm_nonmed",{faceAmount:500000}).status,"unavailable","Foresters nonmed amount isn't the medical route");
for(const p of Object.values(PRODUCT_RULES).filter(p=>p.status!=="criteria"))equal(run(p.id).healthClass,null,"No final class from partial/unverified "+p.id);
// Corebridge benefit tiers; indication-specific prescriptions prevent false declines.
const core={dob:"1966-10-08",faceAmount:25000,policyPurpose:"final_expense"};
equal(run("corebridge_legacy",core).benefitTier,"level","Corebridge healthy Level benefit screen");
equal(run("corebridge_legacy",core).domains.nicotine.ceiling,null,"Corebridge tobacco basis does not imply a preferred health class");
const af=condition("atrial_fibrillation",{chronic24mo:"no",dailyAnticoagulant:"yes"});
o=run("corebridge_legacy",{...core,medicalHistory:"yes",conditions:[af],medicationHistory:"yes",medications:[rx("warfarin","atrial_fibrillation")]});equal(o.status,"estimated","Corebridge AF anticoagulant case not falsely declined");equal(o.benefitTier,"level","D106 p.4 non-chronic AF daily anticoagulant Level");equal(o.healthClass,null,"Benefit tier not disguised as Preferred");
equal(run("corebridge_legacy",{...core,medicalHistory:"yes",conditions:[{...af,chronic24mo:"yes"}],medicationHistory:"yes",medications:[rx("warfarin","atrial_fibrillation")]}).benefitTier,"graded","Chronic AF is Graded");
review("corebridge_legacy",{...core,medicationHistory:"yes",medications:[rx("warfarin","")]},"Warfarin alone needs indication review, not decline");
for(const [a1c,insulin,tier,status] of [[8.6,"no","level","estimated"],[8.6,"yes","graded","estimated"],[8.7,"no","graded","estimated"],[9.9,"no","graded","estimated"],[10,"no",null,"decline_screen"]]){
 o=run("corebridge_legacy",{...core,medicalHistory:"yes",conditions:[condition("diabetes",{a1c,a1cDate:"2026-09-01",insulin})],...(insulin === "yes"?{medicationHistory:"yes",medications:[rx("insulin","diabetes")]}:{})});equal(o.status,status,"Corebridge A1c "+a1c);equal(o.benefitTier,tier,"Corebridge diabetes tier "+a1c+insulin);
}
review("banner_opterm",{medicalHistory:"yes",conditions:[condition("other")]},"Unmodeled diagnosis cannot assume mild");
review("banner_opterm",{medicationHistory:"yes",medications:[rx("Unknown medicine","other")]},"Unmapped prescription does not count as clean history");
equal(run("amam_qsfp",{dob:"1966-10-08",faceAmount:25000,medicalHistory:"yes",conditions:[condition("stroke")],medicationHistory:"yes",medications:[rx("warfarin","stroke")]}).status,"decline_screen","D017 drug+indication+recent fill exclusion");
// Exact boundary / immutability checks.
equal(Engine.within("2024-10-08",24,asOf),false,"Exact lookback anniversary is outside past24months");equal(Engine.within("2024-10-09",24,asOf),true,"One day inside window");equal(Engine.within("not-a-date",24,asOf),false,"Invalid date not interpreted as recent");
equal(Engine.shift("2024-02-29",12),"2025-02-28","Leap-year calendar shift");equal(Engine.ageAt("1991-04-08",asOf,"last"),35,"Last birthday age");equal(Engine.ageAt("1991-04-08",asOf,"nearest"),36,"Nearest birthday age");
review("banner_opterm",{dob:"2027-01-01"},"Future DOB withheld");review("banner_opterm",{dob:"2026-02-30"},"Impossible DOB withheld");
const chart=JSON.stringify(BUILD_CHARTS.fg_quantum);run("fg_quantum",{dob:"1971-10-08",weightLb:239});equal(JSON.stringify(BUILD_CHARTS.fg_quantum),chart,"Age adjustment never mutates shared chart");
equal(run("moo_full",{weightLb:262}).tableRating.label,"1","MOO Table1 exact cap");equal(run("moo_full",{weightLb:262.1}).tableRating.label,"2","MOO cap plus fraction next table");
equal(run("banner_beyondterm",{weightLb:220}).domains.build.ceiling,"preferred","BeyondTerm70in220lb distinct chart");equal(run("banner_opterm",{weightLb:220}).healthClass,"standard_plus","OPTerm70in220lb remains distinct");
review("banner_beyondterm",{heightIn:67,weightLb:261},"Printed overlapping cell requires review");
equal(run("moo_full",{bpSys:140,bpDia:80}).healthClass,"preferred","MOO strict <140 PP systolic boundary");equal(run("moo_full",{cholTotal:250,cholHdl:50}).healthClass,"preferred","MOO strict ratio<5 PP boundary");
equal(run("transamerica_super",{bpTreatment:"yes",medicalHistory:"yes",conditions:[condition("hypertension")],medicationHistory:"yes",medications:[rx("lisinopril","hypertension")]}).healthClass,"preferred","TA BP treatment through49 excludes PP");
// Migration does not preserve favorable default answers or a forced carrier.
const migrated=InterviewState.migrate({carrier:"foresters",age:35,heightFt:5,heightIn:10,conditions:[{id:"diabetes",severity:"mild",control:"good"}],criminalActive:false,medicationsText:"warfarin"});
equal(migrated.productId,undefined,"Old carrier and product selections are discarded");equal(migrated.probationCurrent,"","Unchecked current-criminal box is not explicit no");equal(migrated.conditions[0].complications,undefined,"Legacy favorable condition defaults not retained");equal(migrated.heightIn,70,"Preserve entered height");equal(migrated.medications[0].name,"warfarin","Preserve entered prescription");
review("banner_opterm",migrated,"Migrated history must be reconfirmed");
equal(InterviewState.migrate({schemaVersion:2,productId:"banner_opterm",driving:"bad"}).driving.length,0,"Malformed saved list normalized");
const comparisons=Engine.compare({...clone(base),productId:"banner_opterm"},{asOf});ok(comparisons.length>=2,"Same-route term comparison available");ok(comparisons.every(o=>o.kind === "term" && o.route === "Fully underwritten"),"No final-expense or simplified ranks in medical term comparison");
for(const id of Object.keys(PRODUCT_RULES)) {o=run(id);ok(o.status && o.sources,"Every profile returns a reviewable result");if(o.status === "estimated")ok(o.range?.low === o.range?.high || o.kind === "final_expense","Every estimated range is supported");}
equal(run("transamerica_super",{dob:"1991-04-08"}).age,35,"D398 confirms Transamerica last-birthday age");
equal(run("banner_opterm",{dob:"1961-10-08",termYears:30}).status,"unavailable","OPTerm age65 cannot use30year term");
equal(run("banner_opterm",{faceAmount:50000}).status,"unavailable","OPTerm minimum100k");
equal(run("transamerica_super",{faceAmount:50000}).healthClass,"standard","TA preferred classes minimum100k");
equal(run("foresters_advantage_med",{faceAmount:50000}).healthClass,"standard","APII preferred-class minimum100k");
review("corebridge_legacy",{...core,medicalHistory:"yes",conditions:[condition("diabetes",{a1c:8.65,a1cDate:"2026-09-01",insulin:"no"})]},"Printed A1c gap not guessed");
review("corebridge_legacy",{...core,terminalIllness:"yes"},"Unspecified terminal prognosis not fabricated as12months");
equal(run("corebridge_legacy",{...core,terminalIllness:"yes",terminalMonths:12}).status,"decline_screen","Core terminal prognosis12months");
equal(run("corebridge_legacy",{...core,faceAmount:30000}).status,"unavailable","Core age60 Level maximum25k");
equal(run("corebridge_legacy",{...core,faceAmount:20000,existingCarrierCoverage:20000}).status,"unavailable","Core total AGL cap35k");
equal(run("uhl_simple20",{medicalHistory:"yes",conditions:[condition("cancer",{cancerType:"basal_cell"})]}).status,"manual_review","UHL basal cell not an invented cancer exclusion");
equal(run("uhl_otherterm",{medicalHistory:"yes",conditions:[condition("lupus",{lupusType:"discoid"})]}).status,"manual_review","UHL SLE exception not imposed on discoid lupus");
equal(run("transamerica_super",{drivingHistory:"yes",driving:[{type:"dui",date:"2019-01-01"}]}).healthClass,"preferred_plus","Old DUI doesn't trigger a lower unselected class review");
review("banner_opterm",{cotinineResult:"positive",cotinineDate:"2026-09-01"},"Positive specimen cannot silently pass never-use history");
review("banner_opterm",{bpTreatment:"yes"},"Treated condition must be disclosed");
review("banner_opterm",{conditions:"corrupt",bpTreatment:"yes"},"Malformed diagnosis list returns review without throwing");
review("foresters_yourterm_med",{nicotineHistory:"yes",nicotine:{product:"cigarette"}},"Malformed nicotine list safe");
equal(Engine.run("constructor",base,{asOf}).status,"manual_review","Prototype key is not a product");
for(const key of ["conditions","medications","family","driving","criminal","travels","hospitals","surgeries","nicotine"])review("banner_opterm",{[key]:[null,"bad",[]]},"Malformed record in "+key);
review("corebridge_legacy",{...core,medicalHistory:"yes",conditions:[condition("diabetes",{a1c:8.6,a1cDate:"2026-09-01",insulin:"yes"})]},"Insulin answer needs matching prescription disclosure");
review("corebridge_legacy",{...core,medicalHistory:"yes",conditions:[condition("hypertension")],medicationHistory:"yes",medications:[rx("warfarin","hypertension")]},"Known drug with unusual indication is reviewed");
review("transamerica_super",{weightLb:(28.00005*70*70/703)},"BMI printed precision gap withheld");
review("banner_opterm",{weightLb:196.5},"OPTerm printed pound gap withheld");
// Release 71: Eagle Select family limits are verified without guessing a plan or benefit tier.
const eagle = {dob:"1951-10-08",faceAmount:50000,policyPurpose:"final_expense"};
for (const [age,face,status] of [[39,5000,"unavailable"],[40,5000,"manual_review"],[75,50000,"manual_review"],[76,40000,"manual_review"],[85,40000,"manual_review"],[86,5000,"unavailable"],[40,4999,"unavailable"],[75,50001,"unavailable"],[76,40001,"unavailable"],[85,40001,"unavailable"]]) {
  o=run("americo",{...eagle,dob:`${2026-age}-10-08`,faceAmount:face});
  equal(o.status,status,`AM-ES-SPECS p.1 age${age} face${face}`);
  equal(o.healthClass,null,"Eagle Select family limits never assign a health class");
  equal(o.benefitTier,null,"Eagle Select family limits never assign a benefit tier");
}
o=run("americo",{...eagle,dob:"1950-04-08",faceAmount:40001});
equal(o.age,76,"Eagle Select uses last birthday rather than nearest birthday");
equal(o.status,"unavailable","Age76 reduced face maximum uses confirmed age basis");
equal(o.issues.find(i=>i.id==="face_limit").source.id,"AM-ES-SPECS","Amount boundary cites the exact reference sheet");
equal(run("americo",{...eagle,state:"NY"}).status,"unavailable","AM-ES-SPECS p.1 issuing company excludes New York");
o=review("americo",{...eagle,dob:"1950-10-08",faceAmount:40000,...smoke()},"Age76 nicotine case requires carrier plan selection, not an invented family exclusion");
equal(o.benefitTier,null,"Nicotine review cannot promise a level or graded tier");
o=review("americo",{...eagle,medicalHistory:"yes",conditions:[condition("diabetes")]},"Eagle Select does not borrow another final-expense medical screen");
equal(o.benefitTier,null,"Disclosed condition cannot produce an inferred Eagle Select tier");
for(const id of ["quility","national_life","john_hancock"]) {
  o=review(id,{},id+" incomplete current underwriting scope remains under review");
  ok(o.sources.length>0,id+" includes explicitly scoped identity references");
  ok(o.notes.some(n=>/application/.test(n)),id+" explains the required source gap");
}
o=Engine.run("quility",InterviewState.migrate({...clone(base),productId:"quility"}),{asOf});
equal(o.productId,"quility","Saved legacy QTP identity is not silently remapped");
equal(o.status,"manual_review","Saved QTP selection cannot inherit current BeyondTerm rating");
equal(o.healthClass,null,"Legacy identity source cannot establish a favorable rating");
equal(Engine.compare({...clone(base),productId:"quility"},{asOf}).length,0,"Unverified QTP cannot enter a current product comparison");
ok(Engine.compare({...clone(base),...eagle,productId:"americo"},{asOf}).every(r=>r.productId==="americo"),"Eagle Select does not mix with a different final-expense underwriting route");
// Release 72: Flex outer limits never turn a build component into a policy level.
const flexCase=(age,face=25000,term=10,extra={})=>run("banner_flex",{dob:`${2026-age}-10-08`,usSince:`${2026-age}-10-08`,faceAmount:face,termYears:term,...extra});
for (const [age,face,status] of [[19,25000,"unavailable"],[20,25000,"manual_review"],[44,500000,"manual_review"],[44,500001,"unavailable"],[45,250000,"manual_review"],[45,250001,"unavailable"],[54,250000,"manual_review"],[54,250001,"unavailable"],[55,100000,"manual_review"],[55,100001,"unavailable"],[65,100000,"manual_review"],[65,100001,"unavailable"],[66,25000,"unavailable"],[35,24999,"unavailable"]]) {
  o=flexCase(age,face);
  equal(o.status,status,`BF-INFO p.1 Flex age${age} face${face}`);
  equal(o.healthClass,null,"Flex limits never assign a health class");
  equal(o.benefitTier,null,"Flex limits never assign a benefit tier");
  if(o.issues.some(i=>i.id==="face_limit")) {
    equal(o.issues.find(i=>i.id==="face_limit").source.id,"BF-INFO","Flex amount limit cites the age/level table");
    equal(o.issues.find(i=>i.id==="face_limit").source.pages.join(","),"1","Flex amount decision cites physical page1");
  }
}
for(const [age,term,status] of [[65,10,"manual_review"],[60,15,"manual_review"],[61,15,"unavailable"],[55,20,"manual_review"],[56,20,"manual_review"],[60,20,"manual_review"],[61,20,"unavailable"],[55,25,"manual_review"],[56,25,"unavailable"],[35,30,"unavailable"],[35,35,"unavailable"],[35,40,"unavailable"]]) {
  o=flexCase(age,25000,term);
  equal(o.status,status,`BF-INFO p.1 Flex age${age} term${term}`);
  equal(o.healthClass,null,"Term availability never establishes a Flex class");
  const limit=o.issues.find(i=>["term_age","term_unavailable"].includes(i.id));
  if(limit)equal(limit.source.id,"BF-INFO","Flex term limit cites product information");
}
for(const [age,face,term,requiresLevel1] of [[44,250000,10,false],[44,250001,10,true],[45,100000,10,false],[45,100001,10,true],[55,50000,10,false],[55,50001,10,true],[55,25000,20,false],[56,25000,20,true],[35,25000,25,true]]) {
  o=flexCase(age,face,term);
  equal(o.issues.some(i=>i.id==="flex_level_limits"),requiresLevel1,`Level-dependent request age${age} amount${face} term${term}`);
  equal(o.status,"manual_review","Actual risk level remains carrier review");
}
o=flexCase(35,25000,30,{nicotineHistory:"unknown"});
equal(o.status,"unavailable","Unsupported Flex term is screened even without tobacco evidence");
o=flexCase(61,25000,20,{nicotineHistory:"unknown"});
equal(o.status,"unavailable","Flex term age caps apply to both tobacco bases");
for(const [dob,face,term] of [["1982-04-08",500000,10],["1972-04-08",250000,10],["1971-04-08",25000,25],["1966-04-08",25000,20]]) {
  o=run("banner_flex",{dob,usSince:dob,faceAmount:face,termYears:term});
  equal(o.status,"manual_review","Age-basis boundary cannot become an unsupported exclusion");
  ok(o.issues.some(i=>i.id==="flex_age_limits"),"Crossing a limit under nearest birthday requires explicit review");
  equal(o.ageBasis,"unconfirmed","Flex does not borrow OPTerm's age basis");
}
o=flexCase(35,25000,10,{state:"NY"});
equal(o.status,"unavailable","Flex is unavailable in New York");
equal(o.issues.find(i=>i.id==="state_limit").source.id,"BF-INFO","Flex state screen cites its own product sheet");
o=flexCase(35,500000,25,{weightLb:44*70*70/703});
equal(o.domains.build.level,1,"Printed BMI band remains a build component only");
equal(o.status,"manual_review","BMI Level1 does not establish policy Level1");
equal(o.healthClass,null,"BMI cannot promise a final Flex offer");
equal(run("banner_beyondterm",{faceAmount:500001,termYears:30}).status,"manual_review","Flex maximum is not borrowed by BeyondTerm");
equal(PRODUCT_RULES.banner_flex.status,"partial","Product-limit reconciliation does not promote underwriting criteria");
// Release 73: the optional Beyond/Flex add-back is scoped to valid recent loss.
const loss={heightIn:70,weightLb:375,priorWeightLb:425,weightChange:"loss",weightCause:"intentional",weightChangeDate:"2026-09-01"};
o=run("banner_flex",loss);
equal(o.status,"manual_review","Possible add-back alone cannot produce a Flex decline");
equal(o.domains.build.weight,375,"Current weight is retained as recorded evidence");
equal(o.domains.build.possibleWeight,400,"Half-loss calculation is retained as a carrier possibility");
ok(o.domains.build.bmi<55&&o.domains.build.possibleBmi>55,"Example crosses BMI55 only after the optional add-back");
ok(o.issues.some(i=>i.id==="flex_weight_limit_review"),"Potential threshold crossing is explicitly reviewed");
ok(!o.issues.some(i=>i.id==="flex_bmi_decline"),"An optional rating weight is not treated as actual BMI");
equal(o.domains.build.level,undefined,"Pending rating weight cannot establish a Flex build level");
equal(o.healthClass,null,"Weight-loss review withholds class");
equal(o.benefitTier,null,"Weight-loss review withholds benefit tier");
equal(o.issues.find(i=>i.id==="beyond_weight_adjustment").source.pages.join(","),"3","Add-back cites the physical build page");
for(const id of ["banner_beyondterm","banner_flex"]) {
  for(const [when,pending,windowReview] of [["2026-09-01",true,false],["2025-10-09",true,false],["2025-10-08",true,false],["2025-10-07",false,true],["2024-09-01",false,true],["2026-10-09",false,false],["",false,false],["2026-02-30",false,false]]) {
    o=run(id,{...loss,weightChangeDate:when});
    equal(o.domains.build.weight,375,id+" current weight retained for "+when);
    equal(o.domains.build.adjustmentPending===true,pending,id+" only a valid last12-month date permits a potential add-back");
    equal(o.issues.some(i=>i.id==="beyond_weight_window"),windowReview,id+" old dates require interview reconciliation");
    equal(o.healthClass,null,id+" date boundary never confirms a class");
    if(!pending)equal(o.domains.build.possibleWeight,undefined,id+" no stale/invalid weight adjustment");
    if(id==="banner_flex")equal(o.status,"manual_review","Date errors cannot cause an adjusted-weight decline");
  }
  o=run(id,{heightIn:68,weightLb:185,priorWeightLb:225,weightChange:"loss",weightChangeDate:"2026-09-01",weightCause:"intentional"});
  equal(o.domains.build.weight,185,"D077 printed example retains current185lb");
  equal(o.domains.build.possibleWeight,205,"D077 printed example considers205lb without fixing the rating");
  equal(o.domains.build.ceiling,undefined,"Discretionary rating weight withholds a fixed build ceiling");
  equal(o.status,"manual_review","Printed example is carrier review, not an offer");
  for(const extra of [{weightCause:"illness"},{weightCause:"pregnancy"},{weightCause:"surgery"},{weightCause:"unknown"},{priorWeightLb:350},{priorWeightLb:""},{weightChange:"gain",priorWeightLb:350},{weightLb:""}]) {
    o=run(id,{...loss,...extra});
    ok(!o.domains.build?.adjustmentPending,id+" excludes non-intentional, inconsistent or incomplete loss from optional add-back");
    equal(o.healthClass,null,id+" unconfirmed weight facts never assign a health class");
  }
}
o=run("banner_flex",{...loss,weightLb:390,priorWeightLb:430});
equal(o.status,"decline_screen","Current disclosed BMI above55 retains the published Flex exclusion");
ok(o.issues.some(i=>i.id==="flex_bmi_decline"),"Actual BMI exclusion is preserved");
o=run("banner_flex",{...loss,weightLb:55*70*70/703,priorWeightLb:430});
equal(o.status,"manual_review","Current BMI exactly55 is not >55");
o=run("banner_beyondterm",{weightLb:185,heightIn:68,weightChange:"none"});
equal(o.domains.build.ceiling,"preferred_plus","No-loss BeyondTerm build component remains unchanged");
o=run("banner_opterm",{weightLb:185,heightIn:68,priorWeightLb:225,weightChange:"loss",weightChangeDate:"2026-09-01",weightCause:"intentional"});
equal(o.domains.build.weight,205,"OPTerm's separate weight-loss rule is preserved");
o=run("foresters_yourterm_med",{weightLb:185,heightIn:68,priorWeightLb:225,weightChange:"loss",weightChangeDate:"2026-09-01",weightCause:"intentional",stableSince:"2026-09-01"});
equal(o.domains.build.weight,205,"Foresters' separate stability rule is preserved");
// Release 74: D077's Flex medical screens do not establish BeyondTerm rules.
const flexMedical=(conditions,extra={})=>run("banner_flex",{faceAmount:25000,termYears:10,medicalHistory:"yes",conditions,...extra});
const flexScreen=(conds,flag,extra={})=>{
  const result=flexMedical(conds,extra);
  equal(result.status,"decline_screen",flag+" produces the published product screen");
  equal(result.healthClass,null,flag+" is not a class offer");
  equal(result.benefitTier,null,flag+" is not a benefit offer");
  ok(result.issues.some(i=>i.id===flag && i.status==="decline" && i.source.id==="D077"),flag+" carries its source");
  return result;
};
const noFlexScreen=(conds,flag,extra={})=>{
  const result=flexMedical(conds,extra);
  equal(result.status,"manual_review",flag+" remains review without independent exclusion");
  ok(!result.issues.some(i=>i.id===flag && i.status==="decline"),flag+" not inferred");
  equal(result.healthClass,null,"Partial source still withholds class");
  return result;
};
for(const id of ["coronary_disease","stroke","als","parkinsons","alzheimers","dementia","end_stage_kidney","cirrhosis","hepatitis_b","hepatitis_c","hiv","transplant"]) {
  const c=condition(id,{status:"resolved",treatmentEnd:"2010-01-01",diagnosisDate:"2009-01-01"});
  flexScreen([c],"flex_history_"+id);
  equal(run("banner_beyondterm",{medicalHistory:"yes",conditions:[c]}).status,"manual_review",id+" Flex exclusion not borrowed by BeyondTerm");
}
noFlexScreen([condition("kidney_disease")],"flex_history_end_stage_kidney");
noFlexScreen([condition("heart_failure")],"flex_cardiomyopathy");
flexScreen([condition("heart_failure",{cardiomyopathy:"yes"})],"flex_cardiomyopathy");
for(const [id,months] of [["tia",24],["anxiety",24],["depression",60],["asthma",12],["hypertension",12]]) {
  const key=id==="tia"?"diagnosisDate":"hospitalDate";
  const flag=id==="tia"?"flex_tia_recent":"flex_"+id+"_hospital";
  const common=id==="asthma"?{attacksLastYear:0,missedWorkDays:0,activityRestricted:"no"}:id==="hypertension"?{bpUncontrolled:"no"}:{};
  const boundary=Engine.shift(asOf,-months);
  const next=new Date(boundary+"T00:00:00Z");next.setUTCDate(next.getUTCDate()+1);
  const recent=next.toISOString().slice(0,10);
  flexScreen([condition(id,{...common,hospitalized:id==="tia"?"no":"yes",[key]:recent})],flag);
  for(const d of [boundary,"2027-01-01","2026-02-30",""])noFlexScreen([condition(id,{...common,hospitalized:id==="tia"?"no":"yes",[key]:d})],flag);
}
flexScreen([condition("sleep_apnea")],"flex_apnea_oxygen",{oxygen:"yes"});
noFlexScreen([condition("sleep_apnea")],"flex_apnea_oxygen",{oxygen:"no",pendingCare:"yes",pendingDetails:"Recommended apnea testing"});
o=flexMedical([condition("sleep_apnea")],{pendingCare:"yes",pendingDetails:"Recommended apnea testing"});
ok(o.issues.some(i=>i.id==="flex_pending_scope" && i.source.pages.join(",")==="5,11"),"Pending apnea testing cites the acceptance/exclusion conflict");
const asthma=condition("asthma",{attacksLastYear:12,missedWorkDays:0,activityRestricted:"no"});
noFlexScreen([asthma],"flex_attacksLastYear");
flexScreen([{...asthma,attacksLastYear:13}],"flex_attacksLastYear");
for(const n of ["",null,true,[13],13.5,-1,"NaN","Infinity"])noFlexScreen([{...asthma,attacksLastYear:n}],"flex_attacksLastYear");
flexScreen([{...asthma,activityRestricted:"yes"}],"flex_asthma_activity");
o=noFlexScreen([{...asthma,missedWorkDays:15}],"flex_missedWorkDays");
ok(o.issues.some(i=>i.id==="flex_asthma_work_period"),"Undefined work-day counting period is explicitly reviewed");
const hypertension=condition("hypertension",{bpUncontrolled:"yes"});
noFlexScreen([hypertension],"flex_hypertension_uncontrolled",{bpControl:"no",bpSys:159,bpDia:104});
flexScreen([hypertension],"flex_hypertension_uncontrolled",{bpControl:"no",bpSys:160,bpDia:104});
flexScreen([hypertension],"flex_hypertension_uncontrolled",{bpControl:"no",bpSys:159,bpDia:105});
for(const extra of [{bpControl:"yes",bpSys:180},{bpControl:"no",bpSys:180,bpDate:"2027-01-01"},{bpControl:"no",bpSys:300},{bpControl:"no",bpSys:[180]},{bpControl:"no",bpSys:180,bpDia:""}])noFlexScreen([hypertension],"flex_hypertension_uncontrolled",extra);
noFlexScreen([{...hypertension,bpUncontrolled:"unknown"}],"flex_hypertension_uncontrolled",{bpControl:"no",bpSys:180});
const diabetes=condition("diabetes",{a1c:7,a1cDate:"2026-09-01",insulin:"no",diabetesFollowUp24mo:"yes",diabetesFollowUpDate:"2026-09-01",sugarUncontrolled:"no",kidneyComplications:"no"});
flexScreen([diabetes],"flex_diabetes_age",{dob:"1996-10-08"});
noFlexScreen([diabetes],"flex_diabetes_age",{dob:"1995-10-08"});
o=noFlexScreen([diabetes],"flex_diabetes_age",{dob:"1995-11-01"});
ok(o.issues.some(i=>i.id==="flex_diabetes_age_review"),"Unknown issue-age basis at 30/31 is reviewed");
flexScreen([{...diabetes,diabetesFollowUp24mo:"no",diabetesFollowUpDate:"2023-01-01"}],"flex_diabetes_followup");
noFlexScreen([{...diabetes,diabetesFollowUp24mo:"no"}],"flex_diabetes_followup");
for(const d of ["2024-10-08","2024-10-07","2027-01-01","", "2026-02-30"])noFlexScreen([{...diabetes,diabetesFollowUpDate:d}],"flex_diabetes_followup");
flexScreen([{...diabetes,sugarUncontrolled:"yes"}],"flex_diabetes_sugarUncontrolled");
flexScreen([{...diabetes,kidneyComplications:"yes"}],"flex_diabetes_kidneyComplications");
noFlexScreen([{...diabetes,a1c:11,complications:"yes",kidneyComplications:"no"}],"flex_diabetes_sugarUncontrolled");
noFlexScreen([{...diabetes,insulin:"yes"}],"flex_diabetes_sugarUncontrolled",{medicationHistory:"yes",medications:[rx("Insulin","diabetes")]});
const cancer=condition("cancer",{diagnosisDate:"2010-01-01",status:"resolved",treatmentEnd:"2011-01-01",lastCancerDate:"2011-01-01",cancerType:"breast",metastasis:"no",chemoRadiation:"no"});
noFlexScreen([cancer],"flex_cancer_recent_recurrent");
flexScreen([{...cancer,lastCancerDate:"2026-09-01"}],"flex_cancer_recent_recurrent");
flexScreen([{...cancer,treatmentEnd:"2026-09-01"}],"flex_cancer_recent_recurrent");
flexScreen([{...cancer,recurrence:"yes"}],"flex_cancer_recent_recurrent");
flexScreen([{...cancer,metastasis:"yes"}],"flex_cancer_spread");
for(const type of ["basal_cell","squamous_cell"]) {
  const skin={...cancer,cancerType:type,lastCancerDate:"2026-09-01",recurrence:"yes"};
  noFlexScreen([skin],"flex_cancer_recent_recurrent");
  flexScreen([{...skin,metastasis:"yes"}],"flex_cancer_spread");
  flexScreen([{...skin,chemoRadiation:"yes"}],"flex_skin_treatment");
}
for(const type of ["unknown","","bad_saved_type"])noFlexScreen([{...cancer,cancerType:type,lastCancerDate:"2026-09-01"}],"flex_cancer_recent_recurrent");
for(const date of ["2021-10-08","2027-01-01", "2026-02-30",""])noFlexScreen([{...cancer,lastCancerDate:date}],"flex_cancer_recent_recurrent");
for(const date of ["2016-10-09","2016-10-08","2027-01-01", "2026-02-30",""]) {
  o=run("banner_flex",{faceAmount:25000,termYears:10,substanceHistory:"yes",substanceLastDate:date});
  equal(o.status,date==="2016-10-09"?"decline_screen":"manual_review","D077 substance abuse ten-year dated boundary "+date);
}
o=run("banner_flex",{faceAmount:25000,termYears:10,outstandingRestitution:"yes"});equal(o.status,"decline_screen","Flex criminal fines screen");
for(const changes of [{outstandingRestitution:"yes"},{probationCurrent:"yes"},{criminalHistory:"yes",criminal:[criminal({convictionDate:"2024-01-01"})]}])equal(run("banner_beyondterm",changes).status,"manual_review","Flex criminal exclusions not borrowed by BeyondTerm");
for(const id of ["banner_beyondterm","banner_flex"]) {
  const extra={faceAmount:100000,termYears:10};
  for(const date of ["2026-10-08","2025-10-08","2024-10-08","2020-01-01"]) {
    o=run(id,{...extra,nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product:"cigarette",lastDate:date,current:date===asOf?"yes":"no"}]});
    equal(o.tobaccoBasis,"unknown",id+" does not invent a tobacco cutoff");
    equal(o.domains.nicotine.ceiling,null,id+" does not assign unsupported preferred ceilings");
    equal(o.healthClass,null,id+" remains a partial review route");
  }
  o=run(id,{...extra,medicalHistory:"yes",conditions:[condition("atrial_fibrillation",{diagnosisDate:"2026-01-01",dailyAnticoagulant:"yes"})],dob:"1976-10-08"});
  equal(o.status,"manual_review","AF acceptance/exclusion source conflict requires review");
  ok(o.issues.some(i=>i.id==="beyond_af_source_conflict" && i.source.pages.join(",")==="4,7,10"),"AF conflict shows exact competing pages");
}
equal(PRODUCT_RULES.banner_flex.status,"partial","Adding selected screens does not certify full Flex criteria");
equal(PRODUCT_RULES.banner_beyondterm.status,"partial","BeyondTerm still awaits full product application and classes");

// Release 75: Eagle Select source scope, dates, nicotine and chart ranges.
const amDefaults={dob:"1966-10-08",faceAmount:25000,termYears:"",policyPurpose:"final_expense",americoAdlHistory:"no",americoHospiceHistory:"no",americoOxygenHistory:"no",americoMobilityHistory:"no"};
const amRun=(changes={})=>run("americo",{...amDefaults,...changes});
const amMed=(id,extra={})=>({medicalHistory:"yes",conditions:[condition(id,extra)]});
const amScreen=(changes,flag)=>{const x=amRun(changes);equal(x.status,"decline_screen",flag+" screens the product");equal(x.healthClass,null,flag+" withholds class");equal(x.benefitTier,null,flag+" withholds benefit");ok(x.issues.some(i=>i.id===flag&&i.source.id==="AM-ES-GUIDE"&&i.source.pages.join(",")==="11"),flag+" cites its exact page");return x;};
for(const id of ["transplant","tissue_transplant","multiple_sclerosis","als","alzheimers","dementia","huntington","brain_tumor","parkinsons","liver_disease","cirrhosis"]){
  amScreen(amMed(id),"americo_knockout_"+id);
  const other=run("banner_beyondterm",{faceAmount:100000,termYears:10,...amMed(id)});equal(other.status,"manual_review",id+" does not borrow Eagle Select rules");
}
amScreen(amMed("lupus",{lupusType:"systemic"}),"americo_knockout_lupus");
for(const t of ["discoid","unknown",""]){o=amRun(amMed("lupus",{lupusType:t}));equal(o.status,"manual_review","Non-systemic/unknown lupus is not a listed knockout");}
amScreen(amMed("amputation",{dueToDisease:"yes"}),"americo_knockout_amputation");
for(const cause of ["no","unknown",""])equal(amRun(amMed("amputation",{dueToDisease:cause})).status,"manual_review","An injury or unknown amputation cause is not inferred as disease");
amScreen(amMed("cancer",{cancerType:"leukemia"}),"americo_knockout_cancer");
for(const type of ["basal_cell","breast","other","unknown",""])equal(amRun(amMed("cancer",{cancerType:type})).status,"manual_review","Other cancer types are not generalized to leukemia");
for(const id of ["hepatitis_b","hepatitis_c"]){amScreen(amMed(id,{liverDisease:"yes"}),"americo_knockout_"+id);equal(amRun(amMed(id,{liverDisease:"unknown"})).status,"manual_review","Confirm actual liver-disease diagnosis");}
for(const dt of ["2027-01-01","2026-02-30"])equal(amRun(amMed("als",{diagnosisDate:dt})).status,"manual_review","Contradictory diagnosis date requires review");
for(const key of ["Adl","Hospice","Oxygen","Mobility"]){
 const flag="americo"+key+"History",last="americo"+key+"LastDate";
 amScreen({[flag]:"yes",[last]:"2025-10-09"},"americo_recent_"+key);
 for(const dt of ["2025-10-08","2025-10-07","2027-01-01","2026-02-30",""]){o=amRun({[flag]:"yes",[last]:dt});equal(o.status,"manual_review","Old/boundary/invalid "+key+" date is reviewed");equal(o.healthClass,null,"No unsupported class");}
 o=amRun({[flag]:"yes",[last]:"2025-10-08"});ok(o.issues.some(i=>i.id==="americo_care_boundary_"+key),"Exact 12-month boundary is explicit");
 equal(amRun({[flag]:"no",[last]:"2026-01-01"}).status,"manual_review","No-care/date contradiction is reviewed");
 equal(amRun({[flag]:"unknown"}).status,"manual_review","Unknown care stays review");
 const other=run("banner_beyondterm",{faceAmount:100000,termYears:10,[flag]:"yes",[last]:asOf});equal(other.status,"manual_review","Americo dated screens do not affect another product");
 const migrated=InterviewState.migrate({...base,productId:"americo",[flag]:"yes",[last]:"2026-01-01"});equal(migrated[flag],"yes","New care answer survives restore");equal(migrated[last],"2026-01-01","New care date survives restore");
}
o=amRun({oxygen:"yes",americoOxygenHistory:"yes",americoOxygenLastDate:"2026-09-01"});equal(o.status,"manual_review","Current oxygen/date conflict is not silently declined");ok(o.issues.some(i=>i.id==="americo_care_conflict_Oxygen"),"Oxygen conflict is explained");
amScreen({oxygen:"yes",americoOxygenHistory:"yes",americoOxygenLastDate:asOf},"americo_recent_Oxygen");
o=amRun({pendingCare:"yes",pendingDetails:"HIV test pending"});equal(o.status,"manual_review","HIV-related generic pending care does not bypass exception");ok(o.issues.some(i=>i.id==="americo_pending_scope"),"Pending care cites scoped review");
for(const id of ["diabetes","stroke","tia","coronary_disease","asthma","copd"]){equal(amRun({...amMed(id),...smoke()}).status,"manual_review",id+" plus nicotine affects tier review, not a family knockout");}
for(const product of ["cigarette","cigar","pipe","chew","nicotine","vape"]){
 for(const [dt,basis] of [[asOf,"tobacco"],["2025-10-08","tobacco"],["2024-10-09","tobacco"],["2024-10-08","non_tobacco"],["2024-10-07","non_tobacco"]]){
  o=amRun({nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product,current:dt===asOf?"yes":"no",lastDate:dt}]});equal(o.tobaccoBasis,basis,"Eagle Select 24 months: "+product+" "+dt);equal(o.domains.nicotine.ceiling,null,"No final-expense Preferred Plus ceiling");equal(o.healthClass,null,"Nicotine basis is not a health offer");equal(o.benefitTier,null,"Nicotine basis is not a tier");equal(o.domains.nicotine.source.pages.join(","),"6","Nicotine definition cites guide physical p6");
 }
}
for(const changes of [{nicotineComplete:"no"},{nicotine:[{product:"cigarette",current:"yes",lastDate:"2024-01-01"}]},{nicotine:[{product:"cigarette",current:"no",lastDate:"2027-01-01"}]},{nicotine:[{product:"cigarette",current:"no",lastDate:"2026-02-30"}]},{nicotine:[{product:"cigarette",current:"unknown",lastDate:"2020-01-01"}]},{nicotine:[{product:"cessation",current:"no",lastDate:"2020-01-01"}]},{nicotine:[{product:"vape_no_nicotine",current:"no",lastDate:"2020-01-01"}]},{nicotine:[]},{nicotineHistory:"never",nicotine:[{product:"cigar",current:"no",lastDate:"2020-01-01"}]},{cotinineResult:"positive"},{nicotine:[true]}]){o=amRun({...smoke(),...changes});equal(o.tobaccoBasis,"unknown","Malformed/ambiguous nicotine evidence does not establish basis");equal(o.domains.nicotine.ceiling,null,"Unknown basis does not create class");}
o=amRun(smoke());ok(o.issues.some(i=>i.id==="americo_qsa_scope"&&i.source.pages.join(",")==="6,7"),"QSA is separate post-issue explanation");equal(o.tobaccoBasis,"tobacco","QSA does not classify nicotine policy as non-nicotine");
o=amRun();equal(o.tobaccoBasis,"non_tobacco","Explicit never use has preliminary non-nicotine basis");equal(o.domains.nicotine.ceiling,null,"Never use still has no health-class ceiling");
const amSourceBuild=[[79,198],[81,205],[84,212],[87,220],[90,227],[93,235],[96,243],[99,251],[102,259],[106,267],[109,275],[112,284],[116,292],[119,301],[122,310],[126,319],[130,328],[133,337],[137,346],[141,356],[144,365],[148,375],[152,385],[156,395]];
equal(Object.keys(BUILD_CHARTS.americo).length,24,"The source contains 24 whole-inch rows");
for(const [i,r] of amSourceBuild.entries()){
 const h=56+i;equal(BUILD_CHARTS.americo[h][0],r[0],"Source minimum transcribed correctly");equal(BUILD_CHARTS.americo[h][1],r[1],"Source maximum transcribed correctly");
 for(const w of [r[0],r[1]]){o=amRun({heightIn:Number(h),weightLb:w});equal(o.domains.build.minWeight,r[0],"Recorded chart minimum "+h);equal(o.domains.build.maxWeight,r[1],"Recorded chart maximum "+h);ok(!o.issues.some(i=>i.id==="americo_build_range"),"Exact chart edges match "+h);equal(o.healthClass,null,"Chart does not create class");equal(o.benefitTier,null,"Chart does not create tier");}
 for(const w of [r[0]-0.1,r[1]+0.1]){o=amRun({heightIn:Number(h),weightLb:w});ok(o.issues.some(i=>i.id==="americo_build_range"),"Outside chart requires review "+h);equal(o.status,"manual_review","Chart alone is not an automatic carrier declination");}
}
for(const h of [55,80,70.5]){o=amRun({heightIn:h});equal(o.status,"manual_review","Unpublished height/rounding remains review");ok(o.issues.some(i=>["americo_build_height","height_rounding"].includes(i.id)),"Unpublished height is explained");}
equal(PRODUCT_RULES.americo.status,"partial","Selected screens do not certify complete Americo application/tier criteria");

// Release 76: QSFP permanent coverage identity and product-family boundaries.
equal(PRODUCT_RULES.amam_qsfp.kind,"final_expense","QSFP is final-expense whole life, not term");
ok(PRODUCT_RULES.amam_qsfp.route.includes("whole life"),"QSFP route names permanent coverage explicitly");
equal(PRODUCT_RULES.amam_qsfp.status,"partial","Product identity does not complete underwriting criteria");
const qsfp=(changes={})=>run("amam_qsfp",{dob:"1966-10-08",faceAmount:25000,policyPurpose:"final_expense",...changes});
for(const termYears of ["",10,20,30,40,"unknown"]){
 o=qsfp({termYears});equal(o.kind,"final_expense","Restored term does not change permanent product identity");
 ok(!o.issues.some(i=>i.id==="missing_termYears"||i.id==="term_unavailable"||i.id==="term_age"),"QSFP never requires or validates a term");
 equal(o.status,"manual_review","Partial QSFP remains review regardless of stale term");
 equal(o.healthClass,null,"QSFP class remains unassigned");equal(o.benefitTier,null,"Whole-life identity does not assign level benefits");
}
const qsfpComparison=Engine.compare({...clone(base),dob:"1966-10-08",faceAmount:25000,policyPurpose:"final_expense",productId:"amam_qsfp"},{asOf});
ok(qsfpComparison.length>0,"Selected whole-life route remains represented");
ok(qsfpComparison.every(r=>r.kind==="final_expense"&&r.route.includes("whole life")),"QSFP comparison never mixes term or other routes");
for(const productId of ["moo_tle","sbli_easytrak","banner_opterm"]){
 const peers=Engine.compare({...clone(base),productId},{asOf});
 ok(!peers.some(r=>r.productId==="amam_qsfp"),"Term comparisons exclude QSFP in both directions");
 ok(peers.every(r=>r.kind==="term"),"Term route still compares term coverage only");
}
for(const [dob,expected] of [["1978-10-08","unavailable"],["1976-10-09","manual_review"],["1976-10-08","manual_review"],["1941-10-08","manual_review"],["1940-11-08","manual_review"],["1940-10-08","unavailable"]]){
 o=qsfp({dob});equal(o.status,expected,"QSFP issue-age boundary with unconfirmed age basis: "+dob);
 equal(o.healthClass,null,"Age eligibility is not a rating");equal(o.benefitTier,null,"Age eligibility is not a benefit offer");
 if(expected==="unavailable")ok(o.issues.some(i=>i.id==="age_limit"&&i.source.id==="AM-QSFP-INFO"&&i.source.pages.join(",")==="1"),"Issue-age screen cites product page");
 else ok(o.issues.some(i=>i.id==="age_basis"),"Ambiguous age basis remains explicit carrier review");
}
for(const [faceAmount,expected,flag] of [[2499,"unavailable","qsfp_face_minimum"],[2500,"manual_review","qsfp_minimum_conflict"],[4999,"manual_review","qsfp_minimum_conflict"],[5000,"manual_review",null],[50000,"manual_review",null],[50001,"manual_review","qsfp_class_amount"],[75000,"manual_review","qsfp_class_amount"],[75001,"manual_review","qsfp_class_amount"],[100000,"manual_review","qsfp_class_amount"],[100001,"unavailable","face_limit"]]){
 o=qsfp({faceAmount});equal(o.status,expected,"QSFP requested face boundary: "+faceAmount);
 if(flag)ok(o.issues.some(i=>i.id===flag),"Face boundary explains its source or conflict");
 else ok(!o.issues.some(i=>["qsfp_face_minimum","qsfp_minimum_conflict","qsfp_class_amount","face_limit"].includes(i.id)),"Common published face range does not fabricate a restriction");
 equal(o.healthClass,null,"Face request does not infer Preferred class");equal(o.benefitTier,null,"Face request does not infer level tier");
}
o=qsfp({faceAmount:2500});ok(o.issues.some(i=>i.id==="qsfp_minimum_conflict"&&i.source.id==="AM-QSFP-FAQ"&&i.source.pages.join(",")==="2"),"Conflicting minimum cites FAQ physical page 2");
equal(qsfp({state:"NY"}).status,"unavailable","QSFP excludes New York");
ok(qsfp({state:"NY"}).issues.some(i=>i.id==="state_limit"&&i.source.id==="AM-QSFP-INFO"),"NY screen uses product information");
equal(qsfp({medicalHistory:"yes",conditions:[condition("stroke")],medicationHistory:"yes",medications:[rx("warfarin","stroke")]}).status,"decline_screen","Corrected product family preserves scoped drug/indication exclusion");

// Release 77: EasyTrak product limits and financial ambiguity.
const easytrak=(changes={})=>run("sbli_easytrak",{sbliIncome:120000,...changes});
const dobForAge=age=>(2026-age)+"-10-08";
for(const [age,cap] of [[18,1000000],[40,1000000],[41,1000000],[50,1000000],[51,500000],[55,500000],[56,150000],[60,150000]]) {
 for(const [faceAmount,exceeded] of [[cap,false],[cap+1000,true]]) {
  o=easytrak({dob:dobForAge(age),faceAmount});equal(o.age,age,"SBLI uses nearest age at birthday");
  equal(o.issues.some(i=>i.id==="face_limit"),exceeded,"SBLI age "+age+" face "+faceAmount);
  equal(o.status,exceeded?"unavailable":"manual_review","SBLI cap boundary status");
  equal(o.healthClass,null,"A valid amount never creates a final SBLI class");
  if(exceeded)ok(o.issues.some(i=>i.id==="face_limit"&&i.source.id==="SB-ET-SPECS"&&i.source.pages.join(",")==="1"),"Age/face cap cites spec page 1");
 }
}
for(const [faceAmount,flag] of [[99000,"face_limit"],[100000,null],[100001,"sbli_face_increment"],[101000,null]]) {
 o=easytrak({faceAmount});equal(o.issues.some(i=>i.id==="sbli_face_increment"),flag==="sbli_face_increment","SBLI does not round unsupported face amounts");
 equal(o.status,flag?"unavailable":"manual_review","SBLI minimum / increment status");
}
for(const [age,term,available] of [[18,10,true],[50,30,true],[51,30,false],[60,20,true],[60,15,true],[61,10,false],[35,25,false],[35,35,false],[35,40,false],[35,0,false],[35,20,true]]) {
 o=easytrak({dob:dobForAge(age),faceAmount:100000,termYears:term,nicotineHistory:""});equal(o.status,available?"manual_review":"unavailable","SBLI selected term "+age+"/"+term+" independent of unanswered nicotine");
 equal(o.healthClass,null,"Term screen never fabricates class");
}
for(const [age,factor] of [[18,20],[40,20],[41,15],[50,15],[51,10],[55,10],[56,10],[60,10]]) {
 for(const income of [10000,9999]) {
  o=easytrak({dob:dobForAge(age),faceAmount:10000*factor,sbliIncome:income,policyPurpose:"family"});
  equal(o.issues.some(i=>i.id==="sbli_income_limit"),income===9999,"Income multiple applies at age "+age+" for family purpose");
  equal(o.status,age>=56&&factor*10000>150000?"unavailable":"manual_review","Financial screen remains review");
  if(income===9999)ok(o.issues.some(i=>i.id==="sbli_income_limit"&&i.source.id==="SB-ET-SPECS"&&i.status==="review"),"Income excess cites published spec without final rejection");
 }
}
for(const income of ["",null,"unknown","NaN",-1,1000000001]) {
 o=easytrak({sbliIncome:income});ok(o.issues.some(i=>i.id==="invalid_sbliIncome"),"Invalid EasyTrak income is unanswered: "+income);equal(o.healthClass,null,"Missing financial input withholds class");
}
for(const [employment,age,face] of [["spouse",35,100000],["student",25,100000],["seeking",35,100000],["retired",55,250000],["retired",60,150000]]) {
 o=easytrak({employment,dob:dobForAge(age),faceAmount:face,sbliIncome:0});equal(o.status,"manual_review","Permitted nonworking status not rejected for zero earned income");
 ok(o.issues.some(i=>i.id==="sbli_income_basis"),"Nonworking income basis needs carrier review");ok(!o.issues.some(i=>i.id==="sbli_income_limit"),"No invented nonworking income multiple");
}
for(const changes of [{employment:"student",dob:dobForAge(26),faceAmount:100000},{employment:"seeking",faceAmount:101000},{employment:"retired",dob:dobForAge(48),faceAmount:100000},{employment:"retired",dob:dobForAge(55),faceAmount:251000},{employment:"retired",dob:dobForAge(60),faceAmount:151000}])equal(easytrak(changes).status,"unavailable","Employment and global face caps intersect");
for(const [mortgageAmount,flag] of [[100000,false],[99999,true]]) {
 o=easytrak({policyPurpose:"mortgage",faceAmount:150000,sbliMortgageOnly:"yes",sbliMortgageAmount:mortgageAmount});equal(o.issues.some(i=>i.id==="sbli_mortgage_limit"),flag,"Mortgage-only 1.5x exact/over boundary");
 if(flag)ok(o.issues.some(i=>i.id==="sbli_mortgage_limit"&&i.status==="review"&&i.source.pages.join(",")==="2"),"Mortgage quote limit cites footnote on physical page 2");
}
for(const amount of ["",null,-1,"invalid"])ok(easytrak({policyPurpose:"mortgage",sbliMortgageOnly:"yes",sbliMortgageAmount:amount}).issues.some(i=>i.id==="invalid_sbliMortgageAmount"),"Missing or invalid mortgage amount is not treated as zero");
for(const sbliMortgageOnly of ["","unknown"])ok(easytrak({policyPurpose:"mortgage",sbliMortgageOnly}).issues.some(i=>i.id==="missing_sbliMortgageOnly"),"Old mortgage/debt selection does not imply mortgage-only");
for(const changes of [{policyPurpose:"mortgage",sbliMortgageOnly:"no",sbliMortgageAmount:0},{policyPurpose:"family",sbliMortgageOnly:"yes",sbliMortgageAmount:0}])ok(!easytrak(changes).issues.some(i=>i.id==="sbli_mortgage_limit"),"Unrelated debt/purpose ignores stale mortgage limit");
o=easytrak({replacement:"yes"});equal(o.status,"manual_review","Conflicting replacement editions no longer force unavailability");ok(o.issues.some(i=>i.id==="sbli_replacement_conflict"&&i.source.id==="SB-ET-GUIDE"),"Replacement difference is explicit source conflict");
equal(easytrak({state:"NY"}).status,"unavailable","SBLI NY excluded");ok(easytrak({state:"NY"}).issues.some(i=>i.id==="state_limit"&&i.source.id==="SB-ET-FAQ"&&i.source.pages.length===0),"Web FAQ citation has no invented PDF page");
// A six-month birthday boundary must use age nearest rather than attained age.
o=easytrak({dob:"1971-04-01",faceAmount:151000});equal(o.age,56,"Nearest birthday feeds EasyTrak caps");equal(o.status,"unavailable","Nearest-age cap screens request");
const oldEasyDraft=InterviewState.migrate({schemaVersion:2,productId:"sbli_easytrak",policyPurpose:"mortgage",income:45000,faceAmount:150000});
for(const k of ["sbliIncome","sbliMortgageOnly","sbliMortgageAmount"])equal(oldEasyDraft[k],"","New financial answer remains unanswered in old v2 draft: "+k);
const restoredEasy=InterviewState.migrate({...oldEasyDraft,sbliIncome:50000,sbliMortgageOnly:"yes",sbliMortgageAmount:100000});
equal(restoredEasy.sbliIncome,50000,"New explicit income survives reload");equal(restoredEasy.sbliMortgageOnly,"yes","New explicit mortgage purpose survives reload");equal(restoredEasy.sbliMortgageAmount,100000,"New explicit mortgage amount survives reload");
for(const id of ["banner_opterm","amam_qsfp"])ok(!run(id,{sbliIncome:0,sbliMortgageOnly:"yes",sbliMortgageAmount:0}).issues.some(i=>i.id.startsWith("sbli_")),"EasyTrak financial data cannot affect "+id);
equal(run("fg_quantum",{replacement:"yes"}).status,"unavailable","Quantum replacement exclusion preserved");

o=easytrak();equal(o.domains.nicotine.ceiling,null,"EasyTrak never-use answer does not infer Preferred Plus from differing class editions");equal(o.tobaccoBasis,"non_tobacco","Consistent never use keeps disclosed basis");
o=easytrak({nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product:"cigarette",lastDate:"2020-01-01",current:"no"}]});equal(o.tobaccoBasis,"unknown","No generic twelve-month SBLI lookback");equal(o.domains.nicotine.ceiling,null,"Old nicotine use does not infer a favorable ceiling");ok(o.issues.some(i=>i.id==="sbli_nicotine_scope"),"Past nicotine use requires current application");
o=easytrak({nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[{product:"vape",lastDate:asOf,current:"yes"}]});equal(o.tobaccoBasis,"tobacco","Current vaping aligns with FAQ nicotine definition");equal(o.domains.nicotine.ceiling,null,"Current nicotine basis is not a class offer");

// Release 78: source-derived product limits. Passing an outer screen never
// promotes these partial profiles or supplies a carrier class/benefit tier.
const birthday78=age=>`${2026-age}-10-08`;
const has78=(result,flag)=>result.flags.includes(flag);
for(const sex of ["male","female"]) for(const tobacco of [false,true]) {
  const limits=tobacco ? {10:80,15:70,20:60,25:sex==="male"?50:55,30:sex==="male"?45:50} : {10:80,15:70,20:65,25:55,30:50};
  for(const [term,cap] of Object.entries(limits)) {
    const answers={dob:birthday78(cap),sex,termYears:Number(term),faceAmount:50000,...(tobacco?smoke():{})};
    let at=run("foresters_strong",answers),over=run("foresters_strong",{...answers,dob:birthday78(cap+1)});
    equal(has78(at,"term_age"),false,`Strong Foundation ${sex}/${tobacco?"T":"NT"}/${term} at cap`);
    equal(has78(over,"term_age"),true,`Strong Foundation ${sex}/${tobacco?"T":"NT"}/${term} over cap`);
    equal(at.healthClass,null,"Strong Foundation at cap still withholds a final class");
  }
}
o=run("foresters_strong",{faceAmount:49999});equal(has78(o,"face_limit"),true,"Strong Foundation below $50k");
equal(o.issues.find(i=>i.id==="face_limit").source.id,"F-SF-SPECS","Strong minimum cites product guide");
equal(JSON.stringify(o.issues.find(i=>i.id==="face_limit").source.pages),'[3]',"Strong minimum cites physical page 3");
equal(has78(run("foresters_strong",{faceAmount:50000}),"face_limit"),false,"Strong $50k minimum included");
equal(has78(run("foresters_strong",{dob:birthday78(55),termYears:10,faceAmount:500000}),"face_limit"),false,"April 2026 age-55 upper band resolves older table overlap");
o=run("foresters_strong",{dob:birthday78(56),termYears:10,faceAmount:250001});
equal(has78(o,"face_limit"),true,"Strong lower coverage band starts at 56");equal(o.issues.find(i=>i.id==="face_limit").source.id,"D152","Strong maximum cites newer underwriting guide");
equal(has78(run("foresters_strong",{termYears:35,faceAmount:50000}),"term_unavailable"),true,"Strong unsupported 35-year term");
o=run("foresters_strong",smoke({dob:birthday78(46),sex:"unknown",termYears:30,faceAmount:50000}));
equal(has78(o,"term_sex_basis"),true,"Unknown sex crossing male/female term limit requires review");equal(has78(o,"term_age"),false,"Unknown sex does not invent male tobacco exclusion");
for(const id of ["foresters_strong","foresters_yourterm_nonmed"]) {
  for(const value of [-1,"bad",null,Infinity]) {
    o=run(id,{faceAmount:100000,existingCarrierCoverage:value});
    equal(has78(o,"invalid_existingCarrierCoverage"),true,`${id} rejects invalid existing carrier total`);
    equal(o.healthClass,null,`${id} never estimates from invalid total`);
  }
  o=run(id,{faceAmount:100000,existingCarrierCoverage:400000});equal(has78(o,"face_total"),id==="foresters_yourterm_nonmed",`${id} applies its own total limit`);
}
equal(has78(run("foresters_strong",{faceAmount:300001,existingCarrierCoverage:0}),"foresters_substandard_amount"),true,"Strong amount above substandard band needs carrier class confirmation");
equal(has78(run("foresters_strong",{faceAmount:300000,existingCarrierCoverage:0}),"foresters_substandard_amount"),false,"Strong substandard upper band inclusive");
for(const [age,minimum] of [[18,100000],[70,100000],[71,50000],[75,50000],[76,25000],[85,25000]]) {
  o=run("foresters_smart_med",{dob:birthday78(age),faceAmount:minimum});
  equal(has78(o,"face_limit"),false,`SMART medical age ${age} minimum included`);
  equal(has78(run("foresters_smart_med",{dob:birthday78(age),faceAmount:minimum-1}),"face_limit"),true,`SMART medical age ${age} below minimum`);
  equal(o.healthClass,null,"SMART profile remains partial despite known product minimum");
}
equal(has78(run("foresters_smart_med",{dob:birthday78(86),faceAmount:100000}),"age_limit"),true,"SMART above medical issue age 85");
for(const id of ["moo_tle","moo_iule"]) {
  equal(has78(run(id,{faceAmount:24999}),"face_limit"),true,id+" below $25k");
  for(const [age,maximum] of [[50,550000],[51,450000],[60,450000],[61,350000],[75,350000]]) {
    o=run(id,{dob:birthday78(age),faceAmount:maximum,termYears:10});
    equal(has78(o,"face_limit"),false,id+` age ${age} at face maximum`);
    equal(has78(run(id,{dob:birthday78(age),faceAmount:maximum+1,termYears:10}),"face_limit"),true,id+` age ${age} above face maximum`);
  }
}
for(const term of [10,15,20,30]) equal(has78(run("moo_tle",{faceAmount:25000,termYears:term}),"term_unavailable"),false,"TLE published duration "+term);
for(const term of [25,35,40]) equal(has78(run("moo_tle",{faceAmount:25000,termYears:term}),"term_unavailable"),true,"TLE unsupported duration "+term);
equal(has78(run("fg_pathsetter",{faceAmount:49999}),"face_limit"),true,"Pathsetter minimum face $50k");
equal(has78(run("fg_pathsetter",{faceAmount:500001}),"face_limit"),false,"Pathsetter $500k premium cap is never used as face maximum");
equal(has78(run("fg_pathsetter",{dob:birthday78(81)}),"age_limit"),true,"Pathsetter outside both possible age bases");
o=run("fg_pathsetter",{dob:"1946-04-01"});equal(has78(o,"age_basis"),true,"Pathsetter crossing nearest-birthday boundary retains review");equal(has78(o,"age_limit"),false,"Unknown Pathsetter age basis does not fabricate age-81 exclusion");
equal(has78(run("fg_pathsetter",{state:"NY"}),"state_limit"),true,"Pathsetter issuing-company NY exclusion");
for(const [age,face,flag] of [[19,25000,"age_limit"],[61,25000,"age_limit"],[35,24999,"face_limit"],[35,50001,"face_limit"]]) equal(has78(run("uhl_simple20",{dob:birthday78(age),faceAmount:face}),flag),true,"DLX source boundary "+age+"/"+face);
for(const age of [20,60]) for(const face of [25000,50000]) {
  o=run("uhl_simple20",{dob:birthday78(age),faceAmount:face,termYears:20});
  equal(has78(o,"age_limit")||has78(o,"face_limit")||has78(o,"term_age"),false,"DLX inclusive valid bounds");equal(o.ageBasis,"last","DLX uses verified last birthday");equal(o.healthClass,null,"DLX does not convert built-in rating to applicant class");
}
equal(has78(run("uhl_simple20",{dob:"1966-04-01",faceAmount:25000}),"age_limit"),false,"DLX age last 60 remains in age band despite age nearest 61");
equal(has78(run("uhl_simple20",{termYears:30}),"term_unavailable"),true,"DLX only offers 20-year term");
for(const [plan,term,min,maxNT,maxT] of [["simple20",20,20,60,60],["simple30",30,20,55,50],["simple20rop",20,25,60,45]]) {
  for(const tobacco of [false,true]) {
    const max=tobacco?maxT:maxNT;
    for(const [age,expected] of [[min-1,true],[min,false],[max,false],[max+1,true]]) {
      o=run("uhl_otherterm",{uhlTermPlan:plan,termYears:term,dob:birthday78(age),faceAmount:25000,...(tobacco?smoke():{})});
      equal(has78(o,"uhl_plan_age"),expected,`UHL ${plan}/${tobacco?"T":"NT"} age ${age}`);
      equal(o.healthClass,null,"UHL selected plan still withholds class");
    }
  }
  equal(has78(run("uhl_otherterm",{uhlTermPlan:plan,termYears:term===20?30:20,faceAmount:25000}),"uhl_plan_term"),true,"UHL plan/duration mismatch "+plan);
}
o=run("uhl_otherterm",{uhlTermPlan:"simple30",termYears:30,dob:birthday78(53),faceAmount:25000,nicotineHistory:"unknown"});
equal(has78(o,"uhl_plan_tobacco"),true,"Unknown UHL tobacco basis at conditional age requires review");equal(has78(o,"uhl_plan_age"),false,"Unknown tobacco does not invent a tobacco exclusion");
equal(has78(run("uhl_otherterm",{uhlTermPlan:"",faceAmount:25000}),"missing_uhlTermPlan"),true,"Unspecified UHL plan is not inferred from duration");
equal(has78(run("uhl_otherterm",{uhlTermPlan:"unsupported",faceAmount:25000}),"missing_uhlTermPlan"),true,"Unsupported UHL plan requires confirmation");
for(const id of ["uhl_simple20","uhl_otherterm"]) {
  o=run(id,{state:"WA",dob:birthday78(19),faceAmount:500001,termYears:40,uhlTermPlan:"simple30"});
  equal(has78(o,"state_limit"),true,"UHL non-Texas application requires review");
  equal(o.issues.find(i=>i.id==="state_limit").status,"review","UHL state variation is never a blanket exclusion");
  equal(has78(o,"age_limit")||has78(o,"face_limit")||has78(o,"term_unavailable")||has78(o,"uhl_plan_age"),false,"Texas limits are not applied to another state");
}
const old78=clone(base);delete old78.uhlTermPlan;
equal(InterviewState.migrate(old78).uhlTermPlan,"","Old draft starts with no UHL plan choice");
equal(InterviewState.migrate({...old78,uhlTermPlan:"simple20rop"}).uhlTermPlan,"simple20rop","Explicit UHL choice survives saved-draft migration");
for(const profile of Object.values(PRODUCT_RULES).filter(p=>p.status!=="criteria")) {
  o=run(profile.id,{uhlTermPlan:"simple20",faceAmount:profile.id==="uhl_simple20"?25000:100000});
  equal(o.healthClass,null,profile.id+" incomplete profile never supplies health class");
  equal(o.benefitTier,null,profile.id+" incomplete profile never supplies benefit tier");
}

// Express guide 618352_0426, physical page 7: convictions and state application periods.
for(const id of ["moo_tle","moo_iule"]) {
  for(const state of ["TX","CA","NJ",""])for(const eventDate of ["2021-10-09","2024-01-01","2026-10-08"]) {
    const result=run(id,{state,faceAmount:100000,drivingHistory:"yes",driving:[{type:"dui",date:eventDate}]});
    const guard=result.issues.find(i=>i.id==="moo_driving_application");
    equal(result.status,"manual_review","MOO Express DUI event requires application review: "+id+state+eventDate);
    equal(result.healthClass,null,"MOO driving review withholds class");
    equal(result.benefitTier,null,"MOO driving review withholds benefit tier");
    equal(guard?.status,"review","MOO event is not an application-confirmed exclusion");
    equal(guard?.source?.id,"M-SI-2026","MOO driving review cites current guide");
    equal(guard?.source?.pages[0],7,"MOO driving review cites physical page 7");
    ok(/conviction.*application.*state/.test(guard?.text||""),"MOO review identifies unconfirmed conviction and state application");
    ok(!result.issues.some(i=>i.id==="simplified_dui"&&i.status==="decline"),"MOO does not inherit SBLI's exclusion");
  }
  for(const eventDate of ["2021-10-08","2021-10-07","2027-01-01","2026-02-30",""]) {
    const result=run(id,{faceAmount:100000,drivingHistory:"yes",driving:[{type:"dui",date:eventDate}]});
    equal(result.issues.some(i=>i.id==="moo_driving_application"),false,"MOO five-year trigger preserves date boundaries: "+eventDate);
    equal(result.healthClass,null,"MOO old/invalid date cannot promote a partial profile");
  }
  for(const faceAmount of [24999,550001]) {
    const result=run(id,{faceAmount,drivingHistory:"yes",driving:[{type:"dui",date:"2024-01-01"}]});
    equal(result.status,"unavailable","Independent MOO amount exclusion still governs");
    ok(result.issues.some(i=>i.id==="moo_driving_application"),"MOO application uncertainty remains explicit beside known exclusion");
  }
  equal(run(id,{faceAmount:100000,drivingHistory:"no"}).issues.some(i=>i.id==="moo_driving_application"),false,"MOO no-DUI case does not receive new warning");
  equal(PRODUCT_RULES[id].status,"partial","MOO source update does not certify complete class criteria");
  ok(PRODUCT_RULES[id].sources.includes("M-SI-2026"),"MOO active source list includes current guide");
}
const sbliDuiControl=run("sbli_easytrak",{faceAmount:100000,drivingHistory:"yes",driving:[{type:"dui",date:"2024-01-01"}]});
equal(sbliDuiControl.status,"decline_screen","SBLI separate five-year screen is preserved");
equal(sbliDuiControl.issues.find(i=>i.id==="simplified_dui")?.source?.id,"D347","SBLI retains its own source");
equal(sbliDuiControl.issues.some(i=>i.id==="moo_driving_application"),false,"MOO review does not leak to SBLI");

// Incomplete/contradictory nicotine evidence cannot establish a basis or ceiling.
const nicotineEvidenceRow={product:"cigarette",current:"no",lastDate:"2020-01-01"};
const nicotineEvidenceHistory={nicotineHistory:"yes",nicotineComplete:"yes",nicotine:[nicotineEvidenceRow]};
const nicotineEvidenceInvalid=[
  {nicotineHistory:""}, {nicotineHistory:"unknown"}, {nicotineHistory:"invalid"},
  {nicotineComplete:""}, {nicotineComplete:"no"}, {nicotineComplete:"unknown"},
  {nicotine:[]}, {nicotine:null}, {nicotine:{}}, {nicotine:[null]}, {nicotine:[true]},
  {nicotine:[nicotineEvidenceRow,null]}, {nicotineHistory:"never"},
  {nicotine:[{...nicotineEvidenceRow,product:"unknown"}]},
  {nicotine:[{...nicotineEvidenceRow,lastDate:""}]},
  {nicotine:[{...nicotineEvidenceRow,lastDate:"2026-02-30"}]},
  {nicotine:[{...nicotineEvidenceRow,lastDate:"2027-01-01"}]},
  {nicotine:[{...nicotineEvidenceRow,current:""}]},
  {nicotine:[{...nicotineEvidenceRow,current:"unknown"}]},
  {nicotine:[{...nicotineEvidenceRow,current:"yes"}]},
  {cotinineResult:"positive"},
  {nicotine:[nicotineEvidenceRow,{...nicotineEvidenceRow,lastDate:"2027-01-01"}]},
  {nicotineHistory:"never",nicotine:[],cotinineResult:"positive"},
  {nicotineHistory:"never",nicotine:[null]},
];
for(const id of Object.keys(PRODUCT_RULES))for(const [index,changes] of nicotineEvidenceInvalid.entries()){
  const result=run(id,{...nicotineEvidenceHistory,...changes});
  equal(result.tobaccoBasis,"unknown",id+" invalid nicotine case "+index+" withholds basis");
  equal(result.domains.nicotine.ceiling,null,id+" invalid nicotine case "+index+" withholds component ceiling");
  equal(result.healthClass,null,id+" invalid nicotine case "+index+" withholds final class");
  ok(result.issues.some(i=>i.id==="nicotine_evidence"&&i.status==="review"),id+" requests evidence reconciliation");
}
for(const id of ["banner_opterm","moo_full","transamerica_super","foresters_yourterm_med","foresters_strong","moo_tle","moo_iule"]){
  const result=run(id,{nicotineHistory:"never",nicotine:[],nicotineComplete:""});
  equal(result.tobaccoBasis,"non_tobacco",id+" consistent never use remains valid without unused completeness answer");
  equal(result.issues.some(i=>i.id==="nicotine_evidence"),false,id+" consistent never use adds no uncertainty");
}
const nicotineExclusion=run("moo_tle",{faceAmount:10000000,...nicotineEvidenceHistory,nicotine:[{...nicotineEvidenceRow,lastDate:"2027-01-01"}]});
equal(nicotineExclusion.status,"unavailable","Independent amount exclusion still governs invalid nicotine evidence");
equal(nicotineExclusion.tobaccoBasis,"unknown","Independent exclusion cannot fabricate tobacco basis");
const nicotineDui=run("sbli_easytrak",{faceAmount:100000,...nicotineEvidenceHistory,nicotineComplete:"",drivingHistory:"yes",driving:[{type:"dui",date:"2024-01-01"}]});
equal(nicotineDui.status,"decline_screen","Independent SBLI DUI screen still governs incomplete nicotine evidence");
equal(nicotineDui.tobaccoBasis,"unknown","Decline screen cannot fabricate tobacco basis");

// Vitals require complete, consistent, current evidence before a component limit.
const vitalProfiles=Object.values(PRODUCT_RULES).filter(p=>p.status==="criteria"&&p.kind!=="final_expense").map(p=>p.id);
const vitalInvalid=[
 {bpDate:""},{bpDate:"2026-02-30"},{bpDate:"2027-01-01"},{bpDate:"2024-01-01"},{bpDate:"2025-10-08"},
 {cholDate:""},{cholDate:"2026-02-30"},{cholDate:"2027-01-01"},{cholDate:"2024-01-01"},{cholDate:"2025-10-08"},
 {bpSys:""},{bpSys:"invalid"},{bpSys:59},{bpSys:261},{bpDia:29},{bpDia:161},
 {cholTotal:39},{cholTotal:701},{cholHdl:4},{cholHdl:201},
 {bpBasis:""},{bpBasis:"unknown"},{cholBasis:""},{cholBasis:"unknown"},
 {bpTreatment:""},{bpTreatment:"unknown"},{bpControl:""},{bpControl:"unknown"},{bpControl:"no"},
 {cholTreatment:""},{cholTreatment:"unknown"},{bpSys:70,bpDia:80},{cholTotal:120,cholHdl:160},
 {bpTreatment:"yes"},{cholTreatment:"yes"},
 {bpTreatment:"yes",medicalHistory:"yes",conditions:[condition("hypertension")]},
 {cholTreatment:"yes",medicalHistory:"yes",conditions:[condition("cholesterol")]},
];
for(const id of vitalProfiles)for(const [index,changes] of vitalInvalid.entries()){
 const result=run(id,changes);
 equal(result.domains.vitals.ceiling,null,id+" invalid vital evidence "+index+" has no ceiling");
 equal(result.healthClass,null,id+" invalid vital evidence "+index+" has no final class");
 ok(result.issues.some(i=>i.id==="vital_evidence"),id+" explains vital reconciliation "+index);
 equal(result.domains.classes?.supported?.length||0,0,id+" invalid vitals do not support joint classes");
}
for(const id of ["banner_opterm","fg_quantum"])for(const changes of [{bpBasis:"current"},...(id==="fg_quantum"?[{cholBasis:"current"},{cholBasis:"average_12mo"}]:[])]){
 const result=run(id,changes);equal(result.domains.vitals.ceiling,null,id+" required average must be confirmed");ok(result.issues.some(i=>i.id==="vital_average"),id+" retains average source reason");
}
for(const id of vitalProfiles){
 const result=run(id,{bpDate:"2025-10-09",cholDate:"2025-10-09"});
 equal(result.issues.some(i=>i.id==="vital_evidence"),false,id+" last valid freshness day retained");
 ok(result.domains.vitals.ceiling,id+" valid readings retain a component limit");
}
for(const id of ["foresters_yourterm_med","foresters_advantage_med"]){
 const result=run(id,{nicotineHistory:"unknown"});
 equal(result.domains.vitals.ceiling,null,id+" unknown tobacco basis cannot select tobacco-specific vital rules");
 equal(result.healthClass,null,id+" unknown tobacco-specific basis remains review");
}
const vitalIndependentAmount=run("banner_opterm",{faceAmount:1,bpDate:"2027-01-01"});
equal(vitalIndependentAmount.status,"unavailable","Independent amount exclusion still governs vital uncertainty");
equal(vitalIndependentAmount.domains.vitals.ceiling,null,"Amount exclusion cannot create a vital limit");
const vitalIndependentDui=run("transamerica_super",{bpDate:"",drivingHistory:"yes",driving:[{type:"dui",date:"2026-01-01"}]});
equal(vitalIndependentDui.status,"decline_screen","Independent Transamerica DUI exclusion still governs vital uncertainty");
equal(vitalIndependentDui.domains.vitals.ceiling,null,"DUI exclusion cannot create a vital limit");

// Histories must be explicit, complete and consistent before class limits.
const historyProfiles=Object.values(PRODUCT_RULES).filter(p=>p.status==="criteria"&&p.kind!=="final_expense").map(p=>p.id);
const historyRelative={member:"mother",relation:"parent",diagnosisAge:60,death:"yes",deathAge:65,disease:"cardiovascular",sex:"female"};
const historyFamily={familyHistory:"yes",familyComplete:"yes",family:[historyRelative]};
const familyInvalid=[
 {familyHistory:""},{familyHistory:"unknown"},{familyHistory:"no"},
 {familyComplete:""},{familyComplete:"no"},{familyComplete:"unknown"},
 {family:[]},{family:null},{family:{}},{family:[null]},{family:[historyRelative,null]},
 {family:[{...historyRelative,member:""}]},{family:[{...historyRelative,member:"   "}]},{family:[{...historyRelative,member:{}}]},
 {family:[{...historyRelative,relation:"unknown"}]},{family:[{...historyRelative,disease:"unknown"}]},
 {family:[{...historyRelative,diagnosisAge:""}]},{family:[{...historyRelative,diagnosisAge:-1}]},{family:[{...historyRelative,diagnosisAge:121}]},
 {family:[{...historyRelative,death:"unknown"}]},{family:[{...historyRelative,deathAge:""}]},{family:[{...historyRelative,deathAge:-1}]},{family:[{...historyRelative,deathAge:121}]},
 {family:[{...historyRelative,diagnosisAge:70}]},{family:[{...historyRelative,disease:"huntington"}]},
 {family:[{...historyRelative,disease:"cancer",sex:"unknown",cancerType:"colon"}]},
 {family:[{...historyRelative,disease:"cancer",cancerType:"unknown"}]},
 {family:[historyRelative,{...historyRelative,relation:"sibling"}]},
 {family:[historyRelative,{...historyRelative,deathAge:66}]},
 {family:[historyRelative,{...historyRelative,member:"Mother"}]},
 {family:[{...historyRelative,disease:"cancer",cancerType:"colon"},{...historyRelative,disease:"cancer",cancerType:"melanoma",sex:"male"}]},
];
const historyEvent={type:"minor",date:"2020-01-01"};
const historyDriving={drivingHistory:"yes",drivingComplete:"yes",driving:[historyEvent]};
const drivingInvalid=[
 {drivingHistory:""},{drivingHistory:"unknown"},{drivingHistory:"no"},
 {drivingComplete:""},{drivingComplete:"no"},{drivingComplete:"unknown"},
 {driving:[]},{driving:null},{driving:{}},{driving:[null]},{driving:[historyEvent,null]},
 {driving:[{...historyEvent,type:"unknown"}]},{driving:[{...historyEvent,date:""}]},
 {driving:[{...historyEvent,date:"2026-02-30"}]},{driving:[{...historyEvent,date:"2027-01-01"}]},{driving:[{...historyEvent,date:"1980-01-01"}]},
 {licenseStatus:""},{licenseStatus:"unknown"},
 {driving:[{type:"speeding",date:"2020-01-01",speed:"",mphOver:10}]},
 {driving:[{type:"speeding",date:"2020-01-01",speed:40,mphOver:""}]},
 {driving:[{type:"speeding",date:"2020-01-01",speed:40,mphOver:50}]},
 {driving:[{type:"speeding",date:"2020-01-01",speed:0,mphOver:10}]},
 {driving:[{type:"speeding",date:"2020-01-01",speed:40,mphOver:0}]},
];
for(const [domain,history,cases] of [["family",historyFamily,familyInvalid],["driving",historyDriving,drivingInvalid]])
 for(const id of historyProfiles)for(const [index,changes] of cases.entries()){
  const result=run(id,{...history,...changes});
  equal(result.domains[domain].ceiling,null,id+" invalid "+domain+" case "+index+" has no limit");
  equal(result.healthClass,null,id+" invalid "+domain+" case "+index+" has no class");
  equal(result.domains.classes?.supported?.length||0,0,id+" invalid history supports no joint classes");
  ok(result.issues.some(i=>i.id===domain+"_evidence"),id+" asks to reconcile "+domain+" evidence");
 }
for(const id of Object.keys(PRODUCT_RULES))for(const [changes,flag] of [
 [{...historyFamily,family:[{...historyRelative,diagnosisAge:70}]},"family_age_order"],
 [{...historyDriving,driving:[{...historyEvent,date:"1980-01-01"}]},"drive_birth"],
 [{...historyDriving,driving:[{type:"speeding",date:"2020-01-01",speed:40,mphOver:50}]},"speed_conflict"],
 [{...historyFamily,family:[historyRelative,{...historyRelative,deathAge:66}]},"family_person_conflict"],
 [{...historyFamily,family:[historyRelative,{...historyRelative,member:"Mother"}]},"family_member_labels"],
 ]){
  const result=run(id,changes);ok(result.issues.some(i=>i.id===flag),id+" validates "+flag);
  equal(result.healthClass,null,id+" impossible evidence withholds class");
  equal(result.benefitTier,null,id+" impossible evidence withholds benefit tier");
 }
for(const id of historyProfiles){
 const samePerson=run(id,{...historyFamily,family:[historyRelative,{...historyRelative,disease:"cancer",cancerType:"colon",diagnosisAge:65}]});
 equal(samePerson.issues.some(i=>i.id==="family_person_conflict"||i.id==="family_age_order"||i.id==="family_evidence"),false,id+" consistent multi-condition relative remains supported");
}
const historyAmount=run("banner_opterm",{faceAmount:1,familyHistory:"unknown",drivingHistory:"unknown"});
equal(historyAmount.status,"unavailable","Independent amount exclusion governs uncertain histories");
const historyDui=run("transamerica_super",{drivingHistory:"yes",drivingComplete:"",driving:[{type:"dui",date:"2026-01-01"}],familyHistory:"unknown"});
equal(historyDui.status,"decline_screen","Known Transamerica DUI exclusion survives incomplete histories");
equal(historyDui.domains.driving.ceiling,null,"Independent DUI exclusion does not infer a driving class limit");

// A current measurement is not a confirmed rating weight without history.
const buildEvidenceProfiles=Object.values(PRODUCT_RULES).filter(p=>p.build).map(p=>p.id);
const buildLoss={weightChange:"loss",priorWeightLb:205,weightChangeDate:"2026-09-01",weightCause:"intentional",stableSince:"2026-09-01"};
const buildInvalid=[
 {weightChange:""},{weightChange:"unknown"},{weightChange:{}},
 {...buildLoss,priorWeightLb:""},{...buildLoss,priorWeightLb:29},{...buildLoss,priorWeightLb:1001},
 {...buildLoss,weightChangeDate:""},{...buildLoss,weightChangeDate:"2026-02-30"},{...buildLoss,weightChangeDate:"2027-01-01"},
 {...buildLoss,weightChangeDate:"2025-10-07"},{...buildLoss,weightChangeDate:"1980-01-01"},
 {...buildLoss,weightCause:""},{...buildLoss,weightCause:"unknown"},{...buildLoss,weightCause:"illness"},{...buildLoss,weightCause:"pregnancy"},{...buildLoss,weightCause:"surgery"},
 {...buildLoss,priorWeightLb:165},{...buildLoss,priorWeightLb:150},
 {...buildLoss,weightChange:"gain",priorWeightLb:190},{...buildLoss,weightChange:"gain",priorWeightLb:165},
 {heightIn:""},{heightIn:35},{heightIn:101},{heightIn:{}},{weightLb:""},{weightLb:29},{weightLb:1001},
];
for(const id of buildEvidenceProfiles)for(const [index,changes] of buildInvalid.entries()){
 const r=run(id,changes);
 equal(r.domains.build.ceiling,null,id+" invalid build case "+index+" has no class limit");
 equal(r.tableRating,null,id+" invalid build case "+index+" has no build table");
 equal(r.domains.build.level,undefined,id+" invalid build case "+index+" has no build level");
 equal(r.healthClass,null,id+" invalid build evidence withholds final class");
 equal(r.domains.classes?.supported?.length||0,0,id+" invalid build evidence supports no joint classes");
 ok(r.issues.some(i=>i.id==="build_evidence"),id+" requests build evidence reconciliation");
}
for(const id of buildEvidenceProfiles)for(const [changes,flag] of [
 [{...buildLoss,weightChangeDate:"1980-01-01"},"weight_birth"],
 [{...buildLoss,weightChangeDate:"2025-10-07"},"weight_window"],
 [{...buildLoss,priorWeightLb:150},"weight_conflict"],
]){const r=run(id,changes);ok(r.issues.some(i=>i.id===flag),id+" validates "+flag);}
for(const id of buildEvidenceProfiles.filter(id=>PRODUCT_RULES[id].build==="foresters"))for(const stableSince of ["","2026-02-30","2027-01-01","2026-01-01","1980-01-01"]){
 const r=run(id,{...buildLoss,stableSince});equal(r.domains.build.ceiling,null,id+" invalid stability withholds build");equal(r.status,"manual_review",id+" invalid stability cannot produce estimate");
 ok(r.issues.some(i=>i.id==="build_evidence"),id+" stability requires reconciliation");
}
const buildValidBanner=run("banner_opterm",buildLoss);
equal(buildValidBanner.domains.build.weight,185,"Valid OPTerm half-loss rule remains unchanged");
equal(buildValidBanner.issues.some(i=>i.id==="build_evidence"),false,"Valid Banner evidence is supported");
const buildValidForesters=run("foresters_yourterm_med",buildLoss);
equal(buildValidForesters.domains.build.weight,185,"Valid Foresters half-loss rule remains unchanged");
equal(buildValidForesters.issues.some(i=>i.id==="weight_stability_order"||i.id==="build_evidence"),false,"Valid stability is supported");
for(const id of ["banner_beyondterm","banner_flex"]){const r=run(id,buildLoss);equal(r.domains.build.possibleWeight,185,id+" discretionary weight remains possible");equal(r.issues.some(i=>i.id==="build_evidence"),false,id+" complete discretionary evidence is preserved");}
const buildAmount=run("banner_opterm",{weightChange:"",faceAmount:1});equal(buildAmount.status,"unavailable","Independent amount exclusion survives uncertain build");
const buildDui=run("transamerica_super",{weightChange:"",drivingHistory:"yes",driving:[{type:"dui",date:"2026-01-01"}]});equal(buildDui.status,"decline_screen","Independent DUI exclusion survives uncertain build");
for(const [id,bmi] of [["banner_flex",56],["transamerica_super",47]]){const r=run(id,{weightChange:"",weightLb:bmi*70*70/703});equal(r.status,"decline_screen",id+" recorded upper-BMI exclusion survives uncertain history");equal(r.domains.build.ceiling,null,id+" independent exclusion does not imply a class");}
const buildCore=run("corebridge_legacy",{...buildLoss,faceAmount:25000,weightCause:"unknown"});ok(buildCore.domains.medical.detail.includes("Unexplained weight loss"),"Corebridge independent unexplained-loss screen is preserved");equal(buildCore.domains.build.ceiling,null,"Corebridge unknown cause does not establish a build benefit design");

// Sentence flags, active dates and case chronology govern timing screens.
const criminalEvidenceEvent={type:"felony",offense:"Fictional theft",date:"2010-01-01",convictionDate:"2010-02-01",disposition:"convicted",jail:"no",probation:"no",parole:"no"};
const criminalEvidenceRun=(id,row,extra={})=>run(id,{faceAmount:id==="sbli_easytrak"?250000:id==="corebridge_legacy"?25000:500000,criminalHistory:"yes",criminal:[row],...extra});
const releaseProfiles=[...Object.values(PRODUCT_RULES).filter(p=>p.id.startsWith("foresters_")).map(p=>p.id),"fg_quantum","transamerica_super"];
for(const id of releaseProfiles)for(const key of ["jail","probation","parole"])for(const answer of ["no","","unknown"])for(const end of ["2026-01-01","2027-01-01","1980-01-01"]){
 const row={...criminalEvidenceEvent,[key]:answer,[key+"End"]:end},r=criminalEvidenceRun(id,row);
 equal(r.flags.some(f=>["fg_release","foresters_release","ta_release"].includes(f)),false,id+" inactive "+key+" date cannot cause a release exclusion");
 equal(r.flags.includes("sentence_dates_"+key)||r.flags.includes("sentence_birth_"+key),false,id+" inactive date cannot create a chronology conflict");
}
for(const id of Object.keys(PRODUCT_RULES))for(const [row,flag] of [
 [{...criminalEvidenceEvent,date:"2026-01-01",convictionDate:"2025-01-01"},"criminal_case_dates"],
 [{...criminalEvidenceEvent,date:"1980-01-01",convictionDate:"2025-01-01"},"criminal_birth"],
 [{...criminalEvidenceEvent,convictionDate:"1980-01-01"},"criminal_birth"],
 ]){const r=criminalEvidenceRun(id,row);ok(r.flags.includes(flag),id+" case chronology requests reconciliation");equal(r.flags.some(f=>["felony_10","moo_felony","core_felony","uhl_felony","fg_release","foresters_release","ta_release"].includes(f)),false,id+" conflicting case dates establish no timing exclusion");}
for(const id of releaseProfiles)for(const key of ["jail","probation","parole"])for(const [row,flag] of [
 [{...criminalEvidenceEvent,convictionDate:"2026-04-01",[key]:"yes",[key+"End"]:"2026-01-01"},"sentence_dates_"+key],
 [{...criminalEvidenceEvent,[key]:"yes",[key+"End"]:"1980-01-01"},"sentence_birth_"+key],
 [{...criminalEvidenceEvent,[key]:"yes",[key+"End"]:""},"date_"+key+" completion or release"],
 [{...criminalEvidenceEvent,[key]:"yes",[key+"End"]:"2026-02-30"},"date_"+key+" completion or release"],
 [{...criminalEvidenceEvent,[key]:"yes",[key+"End"]:"2027-01-01"},"date_"+key+" completion or release"],
 ]){const r=criminalEvidenceRun(id,row);ok(r.flags.includes(flag),id+" invalid active "+key+" date requests reconciliation");equal(r.flags.some(f=>["fg_release","foresters_release","ta_release"].includes(f)),false,id+" invalid release date establishes no waiting-period exclusion");}
for(const id of releaseProfiles)for(const convictionDate of ["","2026-02-30","2027-01-01"]){const r=criminalEvidenceRun(id,{...criminalEvidenceEvent,convictionDate,probation:"yes",probationEnd:"2026-01-01"});equal(r.flags.some(f=>["fg_release","foresters_release","ta_release"].includes(f)),false,id+" missing/invalid conviction basis withholds release screen");}
for(const [id,key,flag] of [["fg_quantum","jail","fg_release"],["fg_quantum","probation","fg_release"],["fg_quantum","parole","fg_release"],["foresters_yourterm_med","probation","foresters_release"],["transamerica_super","probation","ta_release"],["transamerica_super","parole","ta_release"]]){const r=criminalEvidenceRun(id,{...criminalEvidenceEvent,[key]:"yes",[key+"End"]:"2026-01-01"});ok(r.flags.includes(flag),id+" confirmed "+key+" release exclusion remains supported");equal(r.status,"decline_screen",id+" known release still governs");}
const criminalRecent=criminalEvidenceRun("sbli_easytrak",{...criminalEvidenceEvent,date:"2026-01-01",convictionDate:"2026-02-01",probation:"yes",probationEnd:"2025-01-01"});ok(criminalRecent.flags.includes("felony_10"),"Independent known conviction exclusion survives a conflicting sentence date");equal(criminalRecent.status,"decline_screen","Known recent felony remains a decline screen");
const criminalActive=criminalEvidenceRun("transamerica_super",{...criminalEvidenceEvent,date:"1980-01-01"},{incarcerated:"yes"});equal(criminalActive.status,"decline_screen","Independent current incarceration exclusion survives case uncertainty");
const criminalAmount=criminalEvidenceRun("sbli_easytrak",{...criminalEvidenceEvent,date:"1980-01-01"},{faceAmount:1});equal(criminalAmount.status,"unavailable","Independent amount exclusion governs uncertain case dates");

// Missing evidence must never be read as a numeric zero. An unentered date of birth
// cannot satisfy "age under 49" and cannot select the strictest published amount
// limit — the same rule the Quantum missing-DOB cap already follows.
for(const [id,changes,flag] of [
 ["sbli_easytrak",{employment:"retired",faceAmount:250000},"sbli_retired"],
 ["corebridge_legacy",{faceAmount:30000,policyPurpose:"final_expense"},"core_amount"],
]){
 const r=run(id,{dob:"",...changes});
 equal(r.flags.includes(flag),false,id+" unknown age cannot assert the published exclusion");
 equal(r.status,"manual_review",id+" unknown age withholds a determination");
 ok(r.issues.some(i=>i.status==="missing"),id+" unknown age reports the missing fact");
}
ok(run("sbli_easytrak",{dob:"",employment:"retired",faceAmount:250000}).flags.includes("sbli_retired_age"),"EasyTrak retired screen asks for the missing age");
ok(run("corebridge_legacy",{dob:"",faceAmount:30000,policyPurpose:"final_expense"}).flags.includes("core_amount_age"),"SimpliNow Legacy amount screen asks for the missing age");
equal(run("sbli_easytrak",{dob:"",employment:"retired",faceAmount:250001}).status,"unavailable","EasyTrak retired cap above $250,000 still excludes without an age");
equal(run("corebridge_legacy",{dob:"",faceAmount:35001,policyPurpose:"final_expense"}).status,"unavailable","Amount above every published maximum still excludes without an age");
equal(run("sbli_easytrak",{dob:dobForAge(48),employment:"retired",faceAmount:250000}).status,"unavailable","EasyTrak retired under age 49 still excludes");
for(const [age,face,excluded] of [[55,25000,false],[55,25001,true],[65,30000,false],[65,30001,true],[72,35000,false],[72,35001,true]]){
 const r=run("corebridge_legacy",{dob:dobForAge(age),faceAmount:face,policyPurpose:"final_expense"});
 equal(r.flags.includes("core_amount"),excluded,"SimpliNow Legacy Level maximum at age "+age+" for $"+face);
 equal(r.flags.includes("core_amount_age"),false,"Known age at "+age+" never defers the amount screen");
}

// Two April 2026 Term Life Express editions disagree at 51-75. The difference is a
// review range inside the higher envelope: never a silent limit swap, and never a
// replacement for the published exclusion above both editions.
const tleAt=(age,face)=>run("moo_tle",{dob:String(2026-age).padStart(4,"0")+"-01-01",faceAmount:face});
const tleConflict=out=>out.issues.find(i=>i.id==="moo_tle_amount_conflict");
for(const [age,face] of [[51,250001],[55,300000],[60,250001],[61,150001],[70,200000],[75,150001]]){
  const r=tleAt(age,face),issue=tleConflict(r);
  ok(issue,"TLE highlight-sheet conflict is screened at age "+age);
  equal(issue.status,"review","TLE conflict is a review screen, not a determination");
  equal(issue.source.id,"M-TLE-HIGHLIGHT","TLE conflict cites the highlight sheet");
  equal(issue.source.pages[0],1,"TLE conflict cites the highlight sheet's physical page 1");
  equal(r.healthClass,null,"TLE conflict withholds a class at age "+age);
  equal(r.status,"manual_review","TLE conflict cannot resolve as unavailable at age "+age);
}
for(const [age,face] of [[51,250000],[55,250000],[60,250000],[61,150000],[70,150000],[75,150000],[50,300000],[50,550000]]){
  equal(!!tleConflict(tleAt(age,face)),false,"TLE amount inside the agreed envelope is not a conflict at age "+age);
}
const tleAboveBoth=tleAt(60,500000);
equal(!!tleConflict(tleAboveBoth),false,"Above both editions is an exclusion, not a conflict");
equal(tleAboveBoth.status,"unavailable","Amount above both editions keeps the published exclusion");
ok(PRODUCT_RULES.moo_tle.sources.includes("M-TLE-HIGHLIGHT"),"TLE entry lists the highlight sheet");
ok(!!RULE_SOURCES["M-TLE-HIGHLIGHT"]&&RULE_SOURCES["M-TLE-HIGHLIGHT"].sha256,"Highlight-sheet record is versioned with its digest");
ok(PRODUCT_RULES.moo_tle.scopeNote.includes("highlight sheet"),"TLE scope note documents the unreconciled difference");
// HCE-008: Flex build-level BMI bands are contiguous in [43,55], so no BMI in the
// printed range falls into a gap and reads as no level.
const flexLevelCase=(bmi)=>run("banner_flex",{heightIn:70,weightLb:bmi*70*70/703}).domains.build.level;
for(const [bmi,expected] of [[43,1],[45.99,1],[45.995,1],[46,2],[48,2],[48.05,2],[48.5,3],[54,3]])equal(flexLevelCase(bmi),expected,"Flex BMI "+bmi+" maps to a level, with no gap in [43,55]");
// HCE-009: Transamerica BMI edges use a symmetric 1e-4 window, so a value that lands
// within epsilon of a band edge is reviewed rather than flipping class.
for(const bmi of [16.9999,17,17.0001,28,28.00005])review("transamerica_super",{weightLb:bmi*70*70/703},"BMI near a printed edge is reviewed, never a silent class flip");
equal(run("transamerica_super",{weightLb:17.0002*70*70/703}).domains.build.ceiling,"preferred_plus","A BMI just past the epsilon window is classified normally");
// HCE-026: a null face amount is not coerced to zero, so existing coverage alone
// cannot trip Quantum's total-line exclusion, and the Banner Flex age screens guard
// a missing age.
equal(run("fg_quantum",{dob:"",faceAmount:"",existingCoverage:2000000}).flags.includes("total_line"),false,"Quantum missing face does not fire total_line from existing coverage alone");
equal(run("banner_flex",{dob:"",termYears:25}).flags.includes("flex_level_limits"),false,"Banner Flex missing age does not fire level-limit reviews");
// HCE-017: the hospitalization "minor" indicator is collected and distinguishes the
// UHL two-in-12-months screen from a routine observation stay.
{
  const uhlHosp = (hospitals) => run("uhl_otherterm", { uhlTermPlan: "simple20", termYears: 20, faceAmount: 25000, hospitalHistory: "yes", hospitals }).flags;
  ok(uhlHosp([
    { date: "2026-01-01", reason: "admission one", minor: "no" },
    { date: "2026-02-01", reason: "admission two", minor: "no" },
  ]).includes("uhl_hospitals"), "two non-minor hospitalizations in 12 months fail the UHL screen");
  ok(!uhlHosp([
    { date: "2026-01-01", reason: "observation only", minor: "yes" },
    { date: "2026-02-01", reason: "admission", minor: "no" },
  ]).includes("uhl_hospitals"), "a minor observation stay does not count toward the UHL screen");
}
console.log(`Passed ${checks} source-derived underwriting assertions.`);
