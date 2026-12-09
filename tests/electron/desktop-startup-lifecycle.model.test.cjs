"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");

// Bounded protocol specification. This deliberately has no Electron, socket,
// timer, child-process, or production application dependencies.
function initial(owner) {
  return { owner, began: false, closed: false, active: 0, retry: 0, attempts: [],
    creating: 0, ready: 0, shown: 0, windows: [], initialReady: false, recovery: 0 };
}

function actions(s) {
  const all = [["boot"], ["cancel"], ["retry"], ["poll"], ["fail"], ["create"], ["handoff"]];
  for (let i=0;i<s.attempts.length;i++) {
    all.push(["retire", i+1]);
    for(let j=1;j<=s.attempts[i].issued;j++) all.push(["proof",i+1,j],["wrong",i+1,j]);
  }
  for(let i=0;i<s.windows.length;i++) all.push(["painted",i+1],["close",i+1],["fatal-load",i+1]);
  return all;
}

function step(state, action, mutant) {
  const s=JSON.parse(JSON.stringify(state)), [name,id=0,seq=0]=action;
  const current = () => s.attempts[s.active-1];
  const begin = () => {
    if ((!s.owner && mutant!=="unowned") || (s.closed && mutant!=="retry-after-cancel") || s.active || s.attempts.length===2) return;
    s.attempts.push({ issued:0, inFlight:[], proof:0, cleanup:0 });
    s.active=s.attempts.length;
  };
  const abandonWindow=()=>{s.creating=0;s.ready=0;s.shown=0;s.recovery=0;};
  const retire=(who)=>{
    const a=s.attempts[who-1];
    if(!a || (a.cleanup && mutant!=="repeat-cleanup")) return;
    a.cleanup++;
    a.inFlight=[];
    if(s.active===who){s.active=0;abandonWindow();}
  };
  if(name==="boot"&&!s.began&&!s.closed){s.began=true;begin();}
  else if(name==="cancel"&&!s.closed){s.closed=true;retire(s.active);}
  else if(name==="retry"&&s.retry&&!s.active&&(!s.closed||mutant==="retry-after-cancel")) {
    s.retry=0;begin();
  }else if(name==="poll"){
    const a=current();
    if(a&&!s.closed&&!a.proof&&a.issued<2&&(!a.inFlight.length||mutant==="duplicate-probe")) a.inFlight.push(++a.issued);
  }else if(name==="fail"&&s.active&&!s.closed){
    if(!current().proof&&s.attempts.length<2)s.retry=s.active;
    retire(s.active);
  }else if(name==="retire" && s.attempts[id-1]?.cleanup){
    // Delivery of a duplicate shutdown, exit, or error callback.
    retire(id);
  }else if(name==="proof"||name==="wrong"){
    const a=current();
    if(a&&!s.closed&&!a.proof&&(id===s.active||mutant==="stale-attempt")&&
      (a.inFlight.includes(seq)||mutant==="stale-probe")) {
      a.inFlight=a.inFlight.filter(n=>n!==seq);
      if(name==="proof") {a.proof=id; a.accepted=seq;}
    }
  }else if(name==="create" &&!s.closed&&current()?.proof&&!s.creating&&!s.ready&&
    (!s.initialReady||s.recovery)){
    s.windows.push({renderer:s.active});s.creating=s.windows.length;
  }else if(name==="handoff"&&!s.closed){
    if(s.creating && mutant==="early-show")s.shown=s.creating;
    if(s.initialReady&&current()?.proof&&!s.creating&&!s.ready&&(!s.recovery||mutant==="duplicate-recovery"))s.recovery++;
  }else if(name==="painted"&&!s.closed&&current()?.proof&&s.creating&&(s.creating===id||mutant==="stale-window")){
    s.ready=s.creating;s.shown=s.creating;s.windows[s.creating-1].readyBy=id;s.creating=0;s.initialReady=true;s.recovery=0;
  }else if((name==="close"||name==="fatal-load") && (s.creating===id||s.ready===id)){
    abandonWindow();
    if(name==="fatal-load"){s.closed=true;retire(s.active);}
  }
  return s;
}

function reason(s, prior) {
  if(!s.owner&&s.attempts.length)return "secondary started a child";
  if(s.closed&&(s.active||s.creating||s.ready||s.shown))return "cancelled lifecycle acquired fresh resources";
  if(s.recovery>1)return "duplicate singleton recovery";
  for(let i=0;i<s.attempts.length;i++){
    const a=s.attempts[i];
    if(a.cleanup>1)return "duplicate attempt cleanup";
    if(a.inFlight.length>1)return "more than one probe in flight";
    if(a.proof&&a.proof!==i+1)return "accepted a prior attempt proof";
    if(a.proof&&!prior.attempts[i]?.proof&&!prior.attempts[i]?.inFlight.includes(a.accepted))return "accepted a retired probe";
  }
  if(s.shown&&(!s.ready||s.shown!==s.ready))return "window shown before usable renderer";
  if(s.ready&&(s.windows[s.ready-1].readyBy!==s.ready||s.windows[s.ready-1].renderer!==s.active))return "accepted a prior window readiness";
  return null;
}

function model(mutant, horizon=10) {
  const pending=[{s:initial(true),trace:[]},{s:initial(false),trace:[]}];
  const seen=new Set(pending.map(({s})=>JSON.stringify(s)));
  let checked=0;
  for(let i=0;i<pending.length;i++){
    const {s,trace}=pending[i];
    if(trace.length>=horizon)continue;
    for(const a of actions(s)){
      const n=step(s,a,mutant);
      checked++;
      const failure=reason(n,s);
      const nextTrace=[...trace,a];
      if(failure)return {checked,states:seen.size,failure,trace:nextTrace};
      const key=JSON.stringify(n);
      if(seen.has(key))continue;
      seen.add(key);pending.push({s:n,trace:nextTrace});
    }
  }
  return {checked,states:seen.size};
}

test("bounded launch protocol is safe with owner, attempt, probe and window identity guards", () => {
  assert.deepEqual(model(undefined), { checked: 1970, states: 183 });
});

const expected = [
  ["unowned", "secondary started a child", 1],
  ["retry-after-cancel", "cancelled lifecycle acquired fresh resources", 4],
  ["duplicate-probe", "more than one probe in flight", 3],
  ["stale-attempt", "accepted a prior attempt proof", 6],
  ["stale-probe", "accepted a retired probe", 4],
  ["early-show", "window shown before usable renderer", 5],
  ["duplicate-recovery", "duplicate singleton recovery", 8],
  ["stale-window", "accepted a prior window readiness", 7],
  ["repeat-cleanup", "duplicate attempt cleanup", 3],
];
for (const [guard, failure, steps] of expected) {
  test(`a counterexample exists without the ${guard} guard`, () => {
    const result = model(guard);
    assert.equal(result.failure, failure);
    assert.equal(result.trace.length, steps);
  });
}
