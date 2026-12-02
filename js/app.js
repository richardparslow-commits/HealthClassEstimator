/* Accessible, product-neutral intake; results come from Engine.profile. */
"use strict";
const App = (() => {
  const STORAGE_KEY="hce_state_v2", LEGACY_KEY="hce_state_v1", QUARANTINE_KEY="hce_state_v2_unreadable";
  const $=sel=>document.querySelector(sel);
  let state=InterviewState.empty(), step=0, results=false, migrationNotice=false, unreadableNotice=false, focusStepHeading=false;
  // True while another tab holds answers this one has not adopted: every keystroke here
  // saves, so the next answer typed would replace them. The two tabs cannot be merged.
  let staleAnswers=false;
  // A draft this build cannot read is copied here before anything overwrites it, so an
  // unreadable save costs a session of answers instead of all of them.
  let unpreserved=null, preserveWarned=false, keptDraftExpanded=false;
  // The reset asks before it deletes, and the question stays on screen until it is
  // answered: deleting every draft (including the unreadable ones kept aside) cannot be
  // undone, so a single press must not do it.
  let resetConfirm=false;
  // The deletion marker this tab loaded with (see generation() below), and whether another
  // tab has since deleted the interview this one still holds in memory.
  let sessionGeneration=0, staleDeleted=false;
  // A draft whose own savedAt timestamp is older than a day is cleared rather than re-used,
  // and a partial deletion recovery copy that sits across reloads must be surfaced, not hidden
  // (HCE-015). Two new boolean flags track those two conditions so each renders its own notice.
  let expiredNotice=false, lingeringRecovery=false;
  // Where focus goes when the confirmation closes: the control that opened it, so Cancel
  // and Escape put the keyboard back where it was.
  let resetReturnFocus=null;
  const yesNo=[["yes","Yes"],["no","No"],["unknown","Unsure"]];
  const states="AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP".split(" ").map(s=>[s,s]);
  function node(tag,cls,text) {const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;}
  // ---- The drafts this app owns --------------------------------------------------------
  // hce_state_v2   the current interview
  // hce_state_v1   an older interview, migrated when read
  // hce_state_v2_unreadable  drafts this build could not read, kept aside (a JSON array)
  // hce_draft_generation    a counter with no applicant data: it changes when every draft
  //                 is deleted, so another tab can tell its in-memory copy is obsolete.
  // A deletion first copies every record into sessionStorage (hce_delete_recovery), which
  // is per-tab and disappears when the tab closes, so a failure halfway leaves a complete
  // recoverable copy without leaving a permanent hidden copy of medical data.
  const DRAFT_KEYS=[STORAGE_KEY,LEGACY_KEY,QUARANTINE_KEY];
  const GENERATION_KEY="hce_draft_generation", RECOVERY_KEY="hce_delete_recovery";
  // HCE-015: a draft TTL of one day keeps stale answers from lingering; quarantine is bounded
  const DRAFT_TTL_MS=24*60*60*1000, QUARANTINE_MAX=3, QUARANTINE_TTL_MS=DRAFT_TTL_MS, STAMP_KEY="draftSavedAt";
  // The marker as a number, or 0 when the browser refuses storage. Read through the same
  // storage every tab shares, and never parsed leniently: a value this app did not write
  // is treated as no marker rather than as an authorization to save.
  function generation() {
    try{const value=Number(localStorage.getItem(GENERATION_KEY));return Number.isFinite(value)&&value>0?value:0;}catch{return 0;}
  }
  // Written before anything is deleted, and read back: a marker that could not be
  // established must not be followed by a deletion another tab cannot see.
  function bumpGeneration() {
    try{
      const current=generation();
      const next=current+1;
      localStorage.setItem(GENERATION_KEY,String(next));
      return Number(localStorage.getItem(GENERATION_KEY))===next;
    }catch{return false;}
  }
  // Every owned key's exact stored text, with what this app knows about it. Raw values
  // only: a migrated copy can drop fields this build does not understand, and the backup
  // exists for exactly the data that would otherwise be lost.
  function ownedRecords() {
    const records=[];
    for(const key of DRAFT_KEYS){
      let raw=null;try{raw=localStorage.getItem(key);}catch{records.push({key,raw:null,readable:false,note:"the browser refused to read this item"});continue;}
      if(raw===null)continue;
      records.push({key,raw,bytes:new TextEncoder().encode(raw).length,savedAt:new Date().toISOString(),
        note:key===QUARANTINE_KEY?"kept drafts; the wrapper may not be valid JSON":key===LEGACY_KEY?"older saved interview":"saved interview"});
    }
    return records;
  }
  // What the confirmation says about stored data. A key that exists is disclosed even when
  // its contents cannot be parsed: an unreadable value is still applicant information.
  function ownedSummary(records) {
    const kept=records.filter(r=>r.key===QUARANTINE_KEY);
    let keptCount=null;
    if(kept.length){try{const held=JSON.parse(kept[0].raw);if(Array.isArray(held))keptCount=held.length;}catch{}}
    return {current:records.some(r=>r.key===STORAGE_KEY),legacy:records.some(r=>r.key===LEGACY_KEY),keptCount,keptUnreadable:kept.length>0&&keptCount===null,unreadable:records.filter(r=>r.readable===false).length,records:records.length};
  }
  function quarantine(raw,key) {
    let records=[];
    try{const held=JSON.parse(localStorage.getItem(QUARANTINE_KEY));if(Array.isArray(held))records=held.filter(r=>r&&typeof r.raw==="string");}catch{}
    records.push({key,raw,savedAt:new Date().toISOString()});
    // Bound the kept-aside list (HCE-015): drop records older than a day, then keep the
    // newest QUARANTINE_MAX, so an interrupted save cannot accumulate unbounded copies of
    // medical history. A missing/unknown savedAt is kept (unknown age is not a reason to
    // delete a copy the applicant may still need).
    const now=Date.now();
    records=records.filter(r=>!(typeof r.savedAt==="string"&&Number.isFinite(Date.parse(r.savedAt))&&now-Date.parse(r.savedAt)>QUARANTINE_TTL_MS));
    while(records.length>QUARANTINE_MAX)records.shift();
    try{localStorage.setItem(QUARANTINE_KEY,JSON.stringify(records));return true;}catch{return false;}
  }


  // A value that is not a plain object is as unreadable as text that will not parse.
  // Storage that refuses to be read has nothing to preserve, so it is not a lost draft.
  function loadStored(key) {
    let raw;try{raw=localStorage.getItem(key);}catch{return {};}
    if(!raw)return {};
    let parsed;try{parsed=JSON.parse(raw);}catch{return {unreadable:true,raw,key};}
    if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return {unreadable:true,raw,key};
    try{return {state:InterviewState.migrate(parsed)};}catch{return {unreadable:true,raw,key};}
  }
  // The kept draft is the applicant's own answers. They can read it and take it away here,
  // rather than being told it survived in a place they cannot reach.
  function keptDrafts() {
    try{const held=JSON.parse(localStorage.getItem(QUARANTINE_KEY));return Array.isArray(held)?held.filter(r=>r&&typeof r.raw==="string"):[];}catch{return [];}
  }
  // A data: URL, not a Blob URL: the embedded copy runs under a strict Content-Security-Policy,
  // and taking the draft away must not depend on what that policy lets the page fetch.
  // Returns whether the browser accepted the download, so a caller never reports a copy
  // that was not taken.
  function downloadText(text,filename) {
    try{
      const link=node("a","visually-hidden");
      link.href="data:text/plain;charset=utf-8,"+encodeURIComponent(text);
      link.download=filename;
      document.body.appendChild(link);link.click();link.remove();
      return true;
    }catch(e){toast("Your browser blocked this download.");return false;}
  }
  function downloadKept() {
    const kept=keptDrafts();if(!kept.length)return;
    const text=kept.length===1?kept[0].raw:JSON.stringify(kept.map(r=>({savedAt:r.savedAt,key:r.key,draft:r.raw})),null,2);
    downloadText(text,"health-class-draft-kept-"+new Date().toISOString().slice(0,10)+".txt");
  }
  // Deleting a kept draft is the one action here that cannot be undone, so the list is
  // rewritten without that record and the key is removed once nothing is left: an empty
  // array would still tell a reader something is kept. The copy the applicant downloaded
  // is theirs; this only forgets the one in this browser.
  function deleteKept(index) {
    const kept=keptDrafts();if(index<0||index>=kept.length)return;
    const remaining=kept.filter((_,i)=>i!==index);
    try{
      if(remaining.length)localStorage.setItem(QUARANTINE_KEY,JSON.stringify(remaining));
      else localStorage.removeItem(QUARANTINE_KEY);
    }catch{toast("This browser would not let the kept draft be deleted.");return;}
    if(!remaining.length)unreadableNotice=false;
    toast("Kept draft deleted from this browser.");
    render();
    // The button that asked is gone with the render, so focus lands on what is left: the
    // panel when another draft is still kept, otherwise the heading it was shown above.
    const summary=$("#step-content details.kept-draft summary");
    if(summary){summary.focus();return;}
    const heading=$("#step-content h2");
    if(heading){heading.setAttribute("tabindex","-1");heading.focus();}
  }
  function keptDraftPanel(parent) {
    const kept=keptDrafts();if(!kept.length)return;
    const details=node("details","kept-draft");details.open=keptDraftExpanded;
    // A deletion re-renders this panel, so how far it was opened is carried across rather
    // than snapping shut on the draft that is still there.
    details.addEventListener("toggle",()=>{keptDraftExpanded=details.open;});
    details.appendChild(node("summary",null,"View or download the saved draft this build could not read"));
    kept.forEach((record,index)=>{
      details.appendChild(node("p","hint","Kept "+record.savedAt+" from "+record.key+"."));
      const id="kept-draft-"+index,label=node("label",null,"Draft text "+(index+1));label.htmlFor=id;
      const area=node("textarea","kept-draft-text");area.id=id;area.readOnly=true;area.rows=6;area.value=record.raw;
      details.append(label,area);
      // A single press must not cost the applicant their only copy, so the delete asks in
      // place. Until it is answered the text is still on screen, beside the download.
      const actions=node("div","kept-draft-actions"),ask=button("Delete this kept draft",()=>{
        const yes=button("Delete permanently",()=>deleteKept(index),"btn btn-primary");
        const no=button("Keep it",()=>{actions.replaceChildren(ask);ask.focus();});
        actions.replaceChildren(node("p","hint","This removes the kept copy from this browser and cannot be undone. Download it first if you may need it."),yes,no);
        yes.focus();
      });
      actions.appendChild(ask);details.appendChild(actions);
    });
    details.appendChild(button("Download the kept draft",downloadKept));
    parent.appendChild(details);
  }
  function keepUnreadable(found) {
    // If the copy cannot be made and the draft is the one save() would overwrite, saving
    // waits: overwriting here is the one thing that cannot be undone from this page.
    if(!quarantine(found.raw,found.key)&&found.key===STORAGE_KEY)unpreserved={raw:found.raw,key:found.key};
    unreadableNotice=true;
  }
  function loadDraft() {
    const now=new Date();
    const loadedCurrent=loadStored(STORAGE_KEY);
    if(loadedCurrent.unreadable){keepUnreadable(loadedCurrent);const legacy=loadStored(LEGACY_KEY);if(legacy.unreadable)keepUnreadable(legacy);return legacy.state||null;}
    if(loadedCurrent.state){
      // HCE-015: a draft's own stamp is written beside it on every save, and a day of
      // inactivity is its useful life. The medical history a browser holds must not
      // outlive the session that made it by days, so a draft past its stamp is cleared
      // here — before it is ever shown — and the clearance is announced. A draft with no
      // stamp at all is treated as fresh: age that cannot be established is not a reason
      // to delete the one thing a purge cannot restore.
      const savedStamp=localStorage.getItem(STAMP_KEY);
      if(savedStamp&&now-new Date(savedStamp)>DRAFT_TTL_MS){
        try{localStorage.removeItem(STORAGE_KEY);localStorage.removeItem(STAMP_KEY);}catch{}
        expiredNotice=true;
        return null;
      }
      expiredNotice=false;
      return loadedCurrent.state;
    }
    const legacy=loadStored(LEGACY_KEY);
    if(legacy.unreadable){keepUnreadable(legacy);return null;}
    if(legacy.state){
      const legacyStamp=localStorage.getItem(STAMP_KEY);
      if(legacyStamp&&now-new Date(legacyStamp)>DRAFT_TTL_MS){
        try{localStorage.removeItem(LEGACY_KEY);localStorage.removeItem(STAMP_KEY);}catch{}
        expiredNotice=true;
        return null;
      }
    }
    return legacy.state||null;
  }
  function save() {
    // A tab whose interview was deleted elsewhere must not write it back. Checked here,
    // synchronously, before every write: the storage event is delayed and can be missed,
    // while this read is the state at the moment of saving. Returns what happened, so a
    // caller shows "saved" only for a write that really happened:
    //   "saved"   written and read back
    //   "stale"   another tab deleted this interview; nothing was written
    //   "blocked" an unreadable draft could not be copied aside; nothing was overwritten
    //   "failed"  the browser refused the write
    if(generation()>sessionGeneration){
      staleDeleted=true;staleAnswers=false;
      if(!resetConfirm){resetConfirm=true;results=false;render();}
      return "stale";
    }
    if(unpreserved&&quarantine(unpreserved.raw,unpreserved.key))unpreserved=null;
    if(unpreserved){if(!preserveWarned){preserveWarned=true;toast("A saved draft could not be copied aside, so it was not overwritten. Copy what you need from this browser's storage before saving again.");}return "blocked";}
    try{
      const text=JSON.stringify(state);
      localStorage.setItem(STAMP_KEY,new Date().toISOString());
      localStorage.setItem(STORAGE_KEY,text);
      // Read back: a storage that silently drops the write must not be reported as saved.
      if(localStorage.getItem(STORAGE_KEY)!==text){toast("This browser did not keep the draft. Nothing was saved.");return "failed";}
      if(staleAnswers){staleAnswers=false;drawDraftNotice();}
      return "saved";
    }catch{toast("This browser could not save the draft.");return "failed";}
  }
  // Two open tabs hold two interviews, and nothing here can merge them. So a tab that is
  // behind says so and offers the saved draft, instead of reloading answers underneath the
  // person typing them or leaving two tabs that silently disagree. The region is in the
  // markup from the start and is emptied rather than hidden, so a reader announces it when
  // it fills; `:empty` keeps it out of the layout until there is something to say.
  function sameAnswers(a,b) {
    // Normalised, because the stored copy and this tab's copy can differ in keys that are
    // not answers (`migrated`, a schema field) and warning about those would be noise.
    try{return JSON.stringify(InterviewState.migrate(a))===JSON.stringify(InterviewState.migrate(b));}catch{return false;}
  }
  function drawDraftNotice() {
    const host=$("#draft-notice");if(!host)return;
    if(!staleAnswers){host.replaceChildren();return;}
    const actions=node("div","draft-notice-actions");
    actions.append(
      button("Use the answers saved in the other tab",adoptSaved,"btn btn-primary"),
      button("Keep this tab's answers",()=>{staleAnswers=false;drawDraftNotice();})
    );
    host.replaceChildren(
      node("p",null,"Another tab saved different answers to this draft. Nothing here can merge the two, so this tab still shows its own answers, and the next answer typed here will replace the other tab's."),
      actions
    );
  }
  function adoptSaved() {
    const saved=loadDraft();
    staleAnswers=false;
    if(!saved){drawDraftNotice();toast("The answers saved in the other tab are no longer there. This tab's answers are unchanged.");return;}
    state=saved;migrationNotice=!!state.migrated;focusStepHeading=!results;
    drawDraftNotice();render();
  }
  function toast(text) {const t=$("#toast");t.textContent=text;t.classList.remove("hidden");setTimeout(()=>t.classList.add("hidden"),3500);}
  function field(parent,label,key,options=null,opts={}) {
    const obj=opts.obj||state, id=opts.id||key;
    const wrap=node("div","field"), lab=node("label",null,label);lab.htmlFor=id;
    const control=node(options?"select":opts.type === "textarea" ? "textarea" : "input");
    control.id=id;control.dataset.field=id;
    if(options){control.appendChild(new Option("Choose an answer",""));options.forEach(([value,text])=>control.appendChild(new Option(text,value)));}
    else {if(control.tagName === "INPUT")control.type=opts.type||"text";if(opts.min!=null)control.min=opts.min;if(opts.max!=null)control.max=opts.max;if(opts.step)control.step=opts.step;if(opts.type === "textarea")control.rows=3;}
    control.value=obj[key]??"";
    const change=()=>{obj[key]=control.value; if(opts.onChange)opts.onChange(control.value);save();if(opts.render)render();};
    control.addEventListener(options?"change":"input",change);
    wrap.append(lab,control);if(opts.hint)wrap.appendChild(node("p","hint",opts.hint));parent.appendChild(wrap);return control;
  }
  function paragraph(parent,text,cls="card-sub") {parent.appendChild(node("p",cls,text));}
  function button(label,fn,cls="btn btn-ghost") {const b=node("button",cls,label);b.type="button";b.addEventListener("click",fn);return b;}
  // A medicine's related-condition link is only meaningful while that diagnosis is listed.
  // Once no condition carries the id, the link is cleared so the select and the stored answer
  // agree, and the engine asks for the link to be made again.
  function unlinkMedications(conditionId) {
    if(!conditionId||state.conditions.some(c=>c.id===conditionId))return;
    state.medications.forEach(m=>{if(m.conditionId===conditionId)m.conditionId="";});
  }
  function listEditor(parent,key,label,renderRow) {
    state[key].forEach((entry,i)=>{
      const card=node("fieldset","history-entry"),legend=node("legend",null,label+" "+(i+1));card.appendChild(legend);
      const f=(title,k,options=null,opts={})=>field(card,title,k,options,{obj:entry,id:key+"-"+i+"-"+k,...opts});
      renderRow(card,entry,f,i);
      card.appendChild(button("Remove this entry",()=>{const [removed]=state[key].splice(i,1);if(key==="conditions")unlinkMedications(removed?.id);save();render();}));parent.appendChild(card);
    });
    parent.appendChild(button("Add "+label.toLowerCase(),()=>{state[key].push({});save();render();}));
  }
  // The current, unified 11-section interview is declarative so each prompt
  // and its answer key appear in exactly one section. Older screen functions
  // above are intentionally not part of the applicant-facing flow.
  const validWhen=(when,record)=>{
    if(!when)return true;
    if(when.any)return when.any.some(test=>validWhen(test,record));
    if(when.all)return when.all.every(test=>validWhen(test,record));
    return Array.isArray(when.in)&&when.in.includes(record?.[when.key]);
  };
  function intakeControl(target,q,obj=null,idx=null){
    const subject=obj||state;
    if(q.type==="repeat"){
      const rows=state[q.id];
      if(!validWhen(q.when,state)&&!(Array.isArray(rows)&&rows.length))return;
      listEditor(target,q.id,q.label,(card,entry,f)=>{
        for(const item of q.fields){
          if(!validWhen(item.when,entry))continue;
          const options=item.type==="yn"?yesNo:
            item.type==="confirm"?[["yes","Yes, confirmed"],["no","Not yet"],["unknown","Unsure"]]:
            item.type==="choice"?item.options:
            item.type==="conditions"?IntakeQuestions.conditions:
            item.type==="conditionLinks"?state.conditions.map(c=>[c.id,c.name||c.id]).concat([["other","Other / not listed"]]):
            item.type==="states"?states:null;
          const type=["text","textarea","number","date","month","email","tel"].includes(item.type)?item.type:"text";
          const opts={type,render:!!options,min:item.min,max:item.max,step:item.step};
          if(q.id==="conditions"&&item.id==="id"){
            const previous=entry.id;
            opts.onChange=value=>{
              entry.name=IntakeQuestions.conditions.find(c=>c[0]===value)?.[1]||"";
              if(previous!==value)unlinkMedications(previous);
            };
          }
          f(item.label,item.id,options,opts);
        }
      });
      return;
    }
    if(!validWhen(q.when,subject))return;
    const options=q.type==="yn"?yesNo:
      q.type==="confirm"?[["yes","Yes, confirmed"],["no","Not yet"],["unknown","Unsure"]]:
      q.type==="choice"?q.options:q.type==="states"?states:
      q.type==="conditions"?IntakeQuestions.conditions:null;
    const type=["text","textarea","number","date","month","email","tel"].includes(q.type)?q.type:"text";
    field(target,q.label,q.id,options,{type,render:!!options,min:q.min,max:q.max,step:q.step});
    if(q.id==="mentalRiskNow"&&state.mentalRiskNow==="yes"){
      paragraph(target,"If you may act on these thoughts, call 911 or go to an emergency department now. In the U.S., call or text 988 for immediate crisis support. This form does not notify emergency services.","migration-notice");
    }
  }
  function intakeSection(c,section,index){
    for(const group of section.groups){
      const heading=node("h3",null,group.title);c.appendChild(heading);
      for(const q of group.questions)intakeControl(c,q);
      if(group.note)paragraph(c,group.note,"hint");
    }
    if(index===IntakeQuestions.sections.length-1){
      const details=node("div");details.id="review-details";details.setAttribute("aria-live","polite");
      const out=Engine.profile(state);
      if(out.missing.length){
        details.appendChild(node("h3",null,"Details still needed for the profile"));
        const list=node("ul");
        out.missing.forEach(msg=>list.appendChild(node("li",null,msg)));
        details.appendChild(list);
      }
      c.appendChild(details);
    }
  }
  const steps=IntakeQuestions.sections.map((section,i)=>[section.title,card=>intakeSection(card,section,i)]);
  function showResults() {
    const target=$("#results-content");target.replaceChildren();target.classList.remove("hidden");$("#step-content").classList.add("hidden");
    const out=Engine.profile(state),hero=node("section","result-hero");
    hero.appendChild(node("div","hero-label","Product-neutral health history screening"));
    const heading=out.status === "needs_details" ? "Additional information needed" :
      out.status === "review" ? "Disclosed history needs individual underwriting review" :
      "Reported health profile collected";
    const resultHeading=node("h2",null,heading);
    resultHeading.id="result-heading";resultHeading.setAttribute("tabindex","-1");hero.appendChild(resultHeading);
    paragraph(hero,"No insurer, product, or route was selected. No carrier-specific health class, approval, rating, price, benefit tier or exclusion is inferred.","hero-meaning");
    paragraph(hero,"Assessment date "+out.assessed+(out.age == null?" · Age unconfirmed":" · Age "+out.age)+" · "+out.completeness,"hero-meaning");
    target.appendChild(hero);

    const overview=node("section","card");overview.appendChild(node("h3",null,"Recorded health measurements"));
    const ul=node("ul","decision-list");
    for(const item of out.measurements)ul.appendChild(node("li",null,item));
    if(!out.measurements.length)ul.appendChild(node("li",null,"No measurements were entered."));
    overview.appendChild(ul);target.appendChild(overview);

    const details=node("section","card");details.appendChild(node("h3",null,"Health history requiring attention"));
    if(!out.concerns.length)paragraph(details,"No specified health-history flags have been reported in the completed answers. This is not a finding of good health or a predicted health class.");
    const flags=node("ul","decision-list");out.concerns.forEach(item=>flags.appendChild(node("li",null,item)));details.appendChild(flags);target.appendChild(details);
    if(out.missing.length){
      const missing=node("section","card");missing.appendChild(node("h3",null,"Information still needed"));
      const list=node("ul","decision-list");out.missing.forEach(item=>list.appendChild(node("li",null,item)));missing.appendChild(list);target.appendChild(missing);
    }
    if(out.otherReview.length){
      const other=node("section","card");other.appendChild(node("h3",null,"Nonmedical disclosures to review"));
      const list=node("ul","decision-list");out.otherReview.forEach(item=>list.appendChild(node("li",null,item)));other.appendChild(list);target.appendChild(other);
    }
    const disclaimer=node("section","card");disclaimer.appendChild(node("h3",null,"How to use this summary"));
    paragraph(disclaimer,"This is a general, self-reported pre-underwriting profile, not a validated health-class prediction. Underwriting class and eligibility can only be evaluated for a specific current insurance application by the insurer.");
    paragraph(disclaimer,"An insurer may obtain additional medical and nonmedical evidence and can reach a different result. Do not use this summary to promise an underwriting outcome.");target.appendChild(disclaimer);
    const actions=node("section","card");actions.append(button("Print this summary",()=>window.print()),button("Delete saved answers and start over",reset));target.appendChild(actions);
    $("#btn-next").classList.add("hidden");$("#btn-back").textContent="← Edit answers";$("#btn-back").disabled=false;resultHeading.focus();
  }
  function render() {
    // A question that changes the step rebuilds the step, and the control that had focus with it.
    // Its id survives the rebuild, so the keyboard user is put back on that field rather than on
    // the document (the step heading is focused on purpose when returning from results, so skip then).
    const host=$("#step-content"),active=document.activeElement,keepFocus=!focusStepHeading&&active&&active.id&&host.contains(active)?active.id:"";
    const nav=$("#steps-nav");nav.replaceChildren();steps.forEach(([label],i)=>{const b=button((i+1)+". "+label,()=>{step=i;results=false;render();},"step-pill"+(i===step&&!results?" active":""));if(i===step&&!results)b.setAttribute("aria-current","step");nav.appendChild(b);});
    if(results){showResults();return;}
    $("#results-content").classList.add("hidden");$("#step-content").classList.remove("hidden");const target=$("#step-content");target.replaceChildren();
    if(resetConfirm){resetPanel(target);return;}

    if(unreadableNotice){paragraph(target,"A saved draft on this device could not be read. It has been kept in this browser's storage, and this interview has started fresh.","migration-notice");keptDraftPanel(target);}
    if(expiredNotice){paragraph(target,"The previous interview in this browser is more than 24 hours old and has been cleared from storage. This report shows only answers you entered today.","migration-notice");expiredNotice=false;}
    if(lingeringRecovery){paragraph(target,"A partial deletion recovery copy remains. It cannot overwrite your current answers, but it can be deleted from this browser or restored when you choose.","migration-notice");}
    if(migrationNotice)paragraph(target,"Your previous draft was imported. Reconfirm the histories; former carrier and product choices are ignored, and earlier unchecked boxes and defaults are not treated as answers.","migration-notice");
    const card=node("section","card"),cardHeading=node("h2",null,steps[step][0]);card.appendChild(cardHeading);steps[step][1](card);target.appendChild(card);
    if(focusStepHeading){focusStepHeading=false;cardHeading.setAttribute("tabindex","-1");cardHeading.focus();}
    $("#btn-back").disabled=step===0;$("#btn-back").textContent="← Back";$("#btn-next").classList.remove("hidden");$("#btn-next").textContent=step===steps.length-1?"View profile summary →":"Next →";
    if(keepFocus){const again=document.getElementById(keepFocus);if(again)again.focus({preventScroll:true});}
  }
  // ---- Deleting every saved draft ------------------------------------------------------
  // The export is lossless: every owned key's raw stored text, including a quarantine
  // value whose wrapper is not valid JSON, and nothing from any other origin or site.
  function downloadSavedDraft() {
    const records=ownedRecords();
    if(!records.length)return false;
    const payload={exportedAt:new Date().toISOString(),note:"Personal medical information. Store this file securely; it is a copy of answers saved in one browser.",records};
    return downloadText(JSON.stringify(payload,null,2),"health-class-saved-draft-"+new Date().toISOString().slice(0,10)+".json");
  }
  // The recovery copy is the whole of what a deletion will remove, with its exact values,
  // written to this tab's sessionStorage and read back before anything is deleted. If it
  // cannot be written and verified, the deletion does not start.
  function stageRecovery(records) {
    try{
      sessionStorage.setItem(RECOVERY_KEY,JSON.stringify({stagedAt:new Date().toISOString(),records}));
      const back=JSON.parse(sessionStorage.getItem(RECOVERY_KEY)||"null");
      const same=back&&Array.isArray(back.records)&&back.records.length===records.length&&back.records.every((r,i)=>r.key===records[i].key&&r.raw===records[i].raw);
      return same?{ok:true}:{ok:false,reason:"the recovery copy could not be read back exactly"};
    }catch(error){return {ok:false,reason:"this tab's storage refused the recovery copy ("+(error?.name||"error")+")"};}
  }
  // A recovery key is NOT absent merely because its contents cannot be parsed.
  // Never reread storage from an exception handler: access itself may be denied.
  function recoveryStatus() {
    let raw;
    try{raw=sessionStorage.getItem(RECOVERY_KEY);}
    catch{return {status:"unreadable",reason:"browser refused to read recovery storage"};}
    if(raw===null)return {status:"absent"};
    let held;
    try{held=JSON.parse(raw);}
    catch{return {status:"malformed",reason:"invalid recovery JSON"};}
    if(!held||typeof held!=="object"||Array.isArray(held)||
       !Array.isArray(held.records)||held.records.length<1||
       held.records.length>DRAFT_KEYS.length){
      return {status:"malformed",reason:"invalid recovery records structure"};
    }
    const seen=new Set();
    for(const record of held.records){
      if(!record||typeof record!=="object"||Array.isArray(record)||
         !DRAFT_KEYS.includes(record.key)||typeof record.raw!=="string"||
         seen.has(record.key)){
        return {status:"malformed",reason:"invalid or duplicate recovery record"};
      }
      seen.add(record.key);
    }
    return {status:"valid",records:held.records};
  }
  function recoveryRecords() {
    const recovery=recoveryStatus();
    return recovery.status==="valid"?recovery.records:null;
  }
  function dropRecovery() {
    try{sessionStorage.removeItem(RECOVERY_KEY);return sessionStorage.getItem(RECOVERY_KEY)===null;}catch{return false;}
  }
  // Restores the recovery copy to the draft keys. Used by the retry and by the applicant's
  // own recovery action; reports each key it could not restore rather than claiming all.
  function restoreRecovery() {
    const records=recoveryRecords();if(!records)return {restored:0,failed:["no recovery copy is held"]};
    // Preflight: check for conflicts between existing drafts and recovery snapshot.
    // If any existing draft has a different raw value than the recovery snapshot,
    // abort the restore to prevent data loss.
    for(const record of records){
      const currentRaw=localStorage.getItem(record.key);
      if(currentRaw!==null && currentRaw!==record.raw){
        return {restored:0,failed:[],conflict:true,reason:"existing draft for "+record.key+" differs from recovery snapshot; restore aborted to prevent data loss"};
      }
    }
    let restored=0;const failed=[];
    for(const record of records){
      try{localStorage.setItem(record.key,record.raw);if(localStorage.getItem(record.key)===record.raw)restored++;else failed.push(record.key);}
      catch{failed.push(record.key);}
    }
    return {restored,failed,conflict:false};
  }
  // Deletes every owned record, never claiming more than it verified:
  //  1. a marker is written and read back, so other tabs can see the deletion;
  //  2. the exact records are copied to this tab's recovery storage and verified;
  //  3. each key is removed and re-read;
  //  4. the recovery copy is dropped, and its removal verified;
  //  5. only then is success declared. A failure at any step reports what actually remains,
  //     keeps the recovery copy when one exists, and offers a retry.
  function deleteAllDrafts() {
    const records=ownedRecords();
    if(records.some(r=>r.readable===false))return {ok:false,stage:"read",reason:"the browser refused to read a saved item, so it cannot be copied before deleting",records};
    // Check for malformed or unreadable recovery before touching any keys
    const recovery=recoveryStatus();
    if(recovery.status==="malformed"||recovery.status==="unreadable"){
      return {ok:false,stage:"recovery-validation",reason:"existing recovery data cannot be verified: "+recovery.reason,records};
    }
    // Stage recovery BEFORE publishing the deletion marker, so a failed stage
    // leaves no trace that could mislead another tab into thinking deletion occurred.
    if(records.length){
      // Don't overwrite an existing recovery snapshot: retries must preserve the complete
      // original snapshot until deletion is conclusively successful. Only stage if recovery is absent.
      if(recovery.status==="absent"){
        const staged=stageRecovery(records);
        if(!staged.ok)return {ok:false,stage:"snapshot",reason:staged.reason,records};
      } else if(recovery.status==="valid"){
        // Verify snapshot matches current stored drafts by both key and raw value.
        // A mismatch means the snapshot is stale and should not be relied upon for recovery.
        const snapshotByKey=new Map(recovery.records.map(r=>[r.key,r.raw]));
        const uncoveredOrChanged=records.filter(r=>
          !snapshotByKey.has(r.key)||snapshotByKey.get(r.key)!==r.raw
        ).map(r=>r.key);
        if(uncoveredOrChanged.length){
          return {ok:false,stage:"snapshot",reason:"existing recovery does not match stored drafts: "+uncoveredOrChanged.join(", "),records};
        }
      }
    }
    // Now publish the deletion marker only after recovery is safely staged
    if(records.length&&!bumpGeneration())return {ok:false,stage:"marker",reason:"this browser refused the marker that tells other tabs the answers were deleted",records};
    const failed=[];
    for(const key of DRAFT_KEYS){
      try{localStorage.removeItem(key);if(localStorage.getItem(key)!==null)failed.push(key);}
      catch{failed.push(key);}
    }
    const remaining=ownedRecords();
    if(failed.length||remaining.length)return {ok:false,stage:"remove",reason:"this browser refused to remove some saved items",failed,remaining:remaining.map(r=>r.key),records};
    // Verify recovery cleanup on every success path: recovery must be removed.
    const finalRecovery=recoveryStatus();
    if(finalRecovery.status==="valid"){
      if(!dropRecovery())return {ok:false,stage:"recovery-removal",reason:"the answers were deleted, but this tab's recovery copy could not be removed",records};
    }
    // Success requires independently confirmed absence.
    if(recoveryStatus().status!=="absent")return {ok:false,stage:"recovery-removal",reason:"recovery storage is not confirmed empty",records};
    return {ok:true,records};
  }
  function resetPanel(parent) {
    const records=ownedRecords(), summary=ownedSummary(records);
    const box=node("section","card reset-confirm");
    box.setAttribute("role","region");box.setAttribute("aria-labelledby","reset-confirm-title");box.setAttribute("aria-describedby","reset-confirm-desc reset-confirm-list");
    const title=node("h2",null,staleDeleted?"These answers were deleted in another tab":"Delete all saved answers?");title.id="reset-confirm-title";box.appendChild(title);
    const desc=node("p","card-sub",staleDeleted?
      "Another tab permanently deleted the saved answers. This tab still holds an old copy in memory, and it can no longer save it: writing it back would restore information you deleted."
      :"This permanently deletes the saved answers in this browser. It cannot be undone. A file you downloaded is not affected.");
    desc.id="reset-confirm-desc";box.appendChild(desc);
    // What is actually stored, named item by item, including a kept-drafts value this
    // build cannot parse. The list is the honest answer to "what am I losing?".
    const list=node("ul");list.id="reset-confirm-list";
    if(summary.current)list.appendChild(node("li",null,"Your current saved interview."));
    if(summary.legacy)list.appendChild(node("li",null,"An older saved interview (migrated when opened)."));
    if(summary.keptCount!==null)list.appendChild(node("li",null,summary.keptCount+" unreadable saved draft"+(summary.keptCount===1?"":"s")+" kept aside; they cannot be shown on screen."));
    else if(summary.keptUnreadable)list.appendChild(node("li",null,"A kept-drafts item this build cannot read. It is still deleted, and it is included in the download."));
    for(let i=0;i<summary.unreadable;i++)list.appendChild(node("li",null,"An item the browser would not read."));
    if(!list.children.length)list.appendChild(node("li",null,"No saved answers remain in this browser."));
    box.appendChild(list);
    if(!staleDeleted)paragraph(box,"Downloading first is recommended: the file contains personal medical information, so store it securely.");
    const actions=node("div","reset-confirm-actions");
    if(records.length)actions.appendChild(button("Download saved draft",()=>{downloadSavedDraft();}, "btn btn-ghost"));
    const cancel=button("Cancel",closeReset,"btn btn-ghost");
    actions.appendChild(cancel);
    if(!staleDeleted){
      const del=button("Permanently delete all saved answers",()=>{
        const outcome=deleteAllDrafts();
        if(!outcome.ok){
          // Truthful, and nothing more: some records may be gone, a recovery copy is kept
          // when one exists, and a retry is offered. No applicant values are shown.
          box.querySelectorAll(".reset-error,.reset-recovery-actions").forEach(n=>n.remove());
          const recoveryNow=recoveryStatus();
          const recoveryNotice=recoveryNow.status==="valid"
            ?"A complete recovery copy is kept in this tab."
            :recoveryNow.status==="malformed"
              ?"An existing recovery copy is malformed and was preserved without alteration."
              :recoveryNow.status==="unreadable"
                ?"This browser would not let the app verify its recovery storage."
                :"No recovery copy is held in this tab.";
          const message=node("p","reset-error","The saved answers were not fully deleted. "+(outcome.remaining&&outcome.remaining.length?"Still stored: "+outcome.remaining.join(", ")+". ":"")+recoveryNotice+" Reason: "+outcome.reason+".");
          message.setAttribute("role","alert");message.tabIndex=-1;
          box.appendChild(message);message.focus();
          if(recoveryNow.status==="valid"){
            const actions2=node("div","reset-confirm-actions reset-recovery-actions");
            actions2.append(button("Retry deletion",()=>del.click(),"btn btn-primary"),
              button("Restore saved answers",()=>{
                const r=restoreRecovery();
                if(r.conflict){
                  toast("Cannot restore: newer saved answers would be lost. Use Download recovery copy instead.");
                  return;
                }
                toast(r.failed.length?"Some saved answers could not be restored.":"Saved answers restored in this tab.");
                closeReset();
              },"btn btn-ghost"),
              button("Download recovery copy",()=>{const held=recoveryRecords();if(held)downloadText(JSON.stringify({exportedAt:new Date().toISOString(),note:"Personal medical information. Store securely.",records:held},null,2),"health-class-recovery-"+new Date().toISOString().slice(0,10)+".json");},"btn btn-ghost"));
            box.appendChild(actions2);
          }
          return;
        }
        finishDeletion();
      },"btn btn-primary");
      actions.appendChild(del);
    } else {
      actions.appendChild(button("Start a new blank interview",()=>{
        state=InterviewState.empty();
        sessionGeneration=generation();
        staleDeleted=false;
        migrationNotice=false;
        unreadableNotice=false;
        staleAnswers=false;
        unpreserved=null;

        resetConfirm=false;
        results=false;
        step=0;
        focusStepHeading=true;

        const outcome=save();
        if(outcome!=="stale")render();

        if(outcome==="saved"){
          toast("A new blank interview was started and saved.");
        }
      },"btn btn-primary"));
      actions.appendChild(button("Keep this old copy open (it cannot be saved)",closeReset,"btn btn-ghost"));
    }
    box.appendChild(actions);parent.appendChild(box);
    box.addEventListener("keydown",event=>{if(event.key==="Escape"){event.preventDefault();closeReset();}});
    // Focus the safe control, not the irreversible one; a stale tab has nothing destructive.
    (staleDeleted?box.querySelector(".btn-primary"):cancel)?.focus({preventScroll:true});
  }
  function finishDeletion() {
    state=InterviewState.empty();step=0;results=false;migrationNotice=false;unreadableNotice=false;staleAnswers=false;unpreserved=null;staleDeleted=false;resetConfirm=false;expiredNotice=false;lingeringRecovery=false;
    sessionGeneration=generation();
    drawDraftNotice();render();
    toast("Saved answers deleted from this browser.");
  }
  function closeReset() {
    resetConfirm=false;results=true;render();
    const back=resetReturnFocus&&document.getElementById(resetReturnFocus);
    if(back)back.focus({preventScroll:true});else $("#result-heading")?.focus?.({preventScroll:true});
  }
  // The reset control asks; it does not delete. resetPanel() above does, once answered.
  // `results=false` because the question is drawn in the interview area: rendering with it
  // still true would re-draw the results page and the question would never appear.
  function requestReset() { resetConfirm=true; results=false; resetReturnFocus=document.activeElement?.id||null; render(); }
  function reset() { requestReset(); }
  function ack() {
    const gate=$("#ack-gate"),check=$("#ack-check"),accept=$("#ack-accept");let acknowledged=false;try{acknowledged=sessionStorage.getItem("hce_ack_v2")==="yes";}catch{}
    const surfaces=[$(".app-header"),$("#steps-nav"),$(".app-main"),$(".app-footer")];
    const set=open=>{gate.classList.toggle("hidden",!open);surfaces.forEach(s=>{s.inert=open;});};set(!acknowledged);
    // aria-modal promises managed focus: announce and enter the dialog, keep Tab
    // inside it, and hand focus to the first question once it is accepted.
    const focusables=()=>[...gate.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]),select,textarea")].filter(n=>n.offsetParent!==null);
    gate.addEventListener("keydown",event=>{
      if(event.key!=="Tab")return;
      const items=focusables();if(!items.length)return;
      const first=items[0],last=items[items.length-1],active=document.activeElement;
      if(event.shiftKey&&(active===first||!gate.contains(active))){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&(active===last||!gate.contains(active))){event.preventDefault();first.focus();}
    });
    // Streamlit embeds this document in a cross-origin frame whose Permissions Policy
    // forbids focus-without-user-activation. The modal remains keyboard reachable;
    // focus the heading only when the estimator is an actual top-level page.
    // After the visitor accepts, the click is user-initiated and #dob receives focus.
    if(!acknowledged && window.self === window.top)$("#ack-title").focus();
    check.addEventListener("change",()=>accept.disabled=!check.checked);
    accept.addEventListener("click",()=>{if(!check.checked)return;try{sessionStorage.setItem("hce_ack_v2","yes");sessionStorage.setItem("hce_ack_time_v2",new Date().toISOString());}catch{}set(false);$("#dob")?.focus();});
  }
  function printAck() {
    const popup=window.open("","_blank");if(!popup){toast("Allow the print window to open in this browser.");return;}
    popup.document.title="HealthClassEstimator acknowledgment";let accepted="Not recorded";try{const raw=sessionStorage.getItem("hce_ack_time_v2");if(raw)accepted=raw;}catch{}
    popup.document.body.appendChild(node("h1",null,"Acknowledgment record"));popup.document.body.appendChild(node("p",null,"App version "+window.HCE_VERSION+" · Local acceptance (device date/time): "+accepted));
    const card=$(".ack-card").cloneNode(true);card.querySelectorAll("button,input,.ack-actions,.ack-contact-row,.ack-hint").forEach(n=>n.remove());popup.document.body.appendChild(card);popup.focus();popup.print();
  }
  function init() {
    sessionGeneration=generation();
    // HCE-015: a partial-deletion recovery copy that survived a reload is not harmless; the applicant must choose to purge it.
    try{
      const held=sessionStorage.getItem(RECOVERY_KEY);
      if(held){const heldObj=JSON.parse(held);if(heldObj&&Array.isArray(heldObj.records)&&heldObj.stagedAt&&new Date()-new Date(heldObj.stagedAt)<DRAFT_TTL_MS){lingeringRecovery=true;}}
    }catch{}
    const remembered=loadDraft();
    if(remembered){state=remembered;migrationNotice=!!state.migrated;}
    // `storage` fires only in the other documents, so it is the only news a page gets of a
    // draft written elsewhere. Two keys are followed, for two different reasons. The
    // quarantine key: a panel on screen would otherwise keep offering a draft that was
    // deleted in another tab, and only a tab already showing the notice re-renders, so an
    // unrelated page is not rebuilt by somebody else's cleanup. The saved-draft key: a
    // draft saved in another tab is newer than the answers here, and this tab says so
    // rather than adopting or discarding it silently. A removal is not newer answers, so
    // it only takes down a warning about a draft that is no longer there, and an unreadable
    // value cannot be merged with anything, so it is not judged here.
    window.addEventListener("storage",event=>{
      // The deletion marker changed: another tab deleted the saved answers (or started a
      // new interview). This tab's copy is obsolete, and save() refuses to write it back.
      if(event.key===GENERATION_KEY){
        const value=Number(event.newValue);
        if(Number.isFinite(value)&&value>sessionGeneration){
          staleDeleted=true;staleAnswers=false;
          if(!resetConfirm){resetConfirm=true;results=false;render();}
        }
        return;
      }
      if(event.key===STORAGE_KEY){
        if(event.newValue==null){
          if(staleAnswers){staleAnswers=false;drawDraftNotice();}
          return;
        }
        let saved;try{saved=JSON.parse(event.newValue);}catch{return;}
        if(!saved||typeof saved!=="object"||Array.isArray(saved))return;
        if(sameAnswers(saved,state))return;
        staleAnswers=true;drawDraftNotice();return;
      }
      if(event.key!==QUARANTINE_KEY&&event.key!==null)return;
      if(!unreadableNotice)return;
      if(!keptDrafts().length)unreadableNotice=false;
      render();
    });
    // The frame is not the window: an embedder can make this document's viewport far
    // taller than the window it is shown in (Streamlit's `st.iframe(..., height=2400)`
    // does), and a footer positioned against the viewport then lands at the bottom of a
    // document the visitor cannot see the whole of — measured on the deployed app on
    // 2026-10-17, the interview's Next button sat 1,361px below the fold. So the app
    // takes the height of the window it is actually shown in — the embedding window
    // where the frame can read it, a plausible 800px where it cannot — and scrolls
    // inside itself; the stylesheet turns that into the window-shaped panel the embedder
    // should have made. A 746px website frame, a phone or a browser tab never matches.
    const root=document.documentElement;
    const fitToWindow=()=>{
      if(window.self===window.top||window.innerHeight<=1400){root.classList.remove("oversized-frame");return;}
      let band=Math.min(window.innerHeight,800);
      try {
        const space=window.parent.innerHeight-window.frameElement.getBoundingClientRect().top-8;
        if(isFinite(space))band=space;
      } catch {}
      root.style.setProperty("--window-band",Math.max(240,Math.min(window.innerHeight,band))+"px");
      root.classList.add("oversized-frame");
    };
    // A step change returns to the top of the tool, so the way forward is never left
    // where the previous question's answers were: the panel's own scroll position when
    // the app is a panel, the window's when it is a document of its own.
    const backToTop=()=>{if(root.classList.contains("oversized-frame"))document.body.scrollTop=0;else window.scrollTo(0,0);};
    $("#btn-next").addEventListener("click",()=>{if(step===steps.length-1)results=true;else step++;render();backToTop();});
    $("#btn-back").addEventListener("click",()=>{if(results){results=false;focusStepHeading=true;}else if(step>0)step--;render();backToTop();});
    $("#btn-save").addEventListener("click",()=>{const outcome=save();if(outcome==="saved")toast("Draft saved on this device.");});$("#btn-print-ack").addEventListener("click",printAck);
    // Reserve the actual fixed footer height, including wrapped mobile links.
    const footer=$(".app-footer"),fitFooter=()=>document.documentElement.style.setProperty("--footer-h",footer.getBoundingClientRect().height+"px");
    if(typeof ResizeObserver === "function")new ResizeObserver(fitFooter).observe(footer);
    window.addEventListener("resize",fitFooter);window.addEventListener("resize",fitToWindow);
    fitToWindow();render();fitFooter();ack();
  }
  init();return {reset};
})();
