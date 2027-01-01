"use strict";
const Store = {
  mem:{},
  async get(k){ try{ if(window.storage){ const r=await window.storage.get(k); return r?r.value:null; } }catch(e){} try{ if(window.localStorage) return localStorage.getItem(k); }catch(e){} return this.mem[k]??null; },
  async set(k,v){ try{ if(window.storage){ await window.storage.set(k,v); return; } }catch(e){} try{ if(window.localStorage){ localStorage.setItem(k,v); return; } }catch(e){} this.mem[k]=v; }
};

const DEFAULT_STATE = {
  setupDone:false, agreed:false, commander:"", currency:"SGD",
  fortresses:[], transactions:[], campaigns:[], missions:[], invasions:[],
  nextId:1, lastProcessed:null,
};
let S = JSON.parse(JSON.stringify(DEFAULT_STATE));
let view = "dashboard";
let modal = null;
let revealMoney = false;

const TYPES = {
  tactical: {label:"Tactical deploy", dot:"#b78d52", income:false},
  ambush:   {label:"Ambush loss",     dot:"#c25a4a", income:false},
  recruit:  {label:"New recruits",    dot:"#5aa978", income:true},
  redeploy: {label:"Redeploy",        dot:"#7d7468", income:false},
  campaign: {label:"Campaign",        dot:"#7d7468", income:false},
};

const ic = (id,cls="ico") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="#${id}"/></svg>`;
const $id = s => document.getElementById(s);
const esc = s => String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
// Local calendar date, not UTC: in Singapore UTC is still "yesterday" until 8 am.
const todayISO = () => { const d=new Date(), z=n=>String(n).padStart(2,"0"); return `${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())}`; };
const fmtDate = iso => { const d=new Date(iso+"T00:00:00"); return d.toLocaleDateString("en-SG",{day:"numeric",month:"short"}); };
const daysUntil = iso => { const a=new Date(todayISO()+"T00:00:00"), b=new Date(iso+"T00:00:00"); return Math.round((b-a)/86400000); };
const uid = () => S.nextId++;

function troops(cents){ return Math.floor(Math.abs(cents)/100); }
function showAmt(cents, opts={}){
  const neg = cents<0;
  const sign = neg ? "−" : (opts.plus?"+":"");
  if(revealMoney){ return sign + S.currency + " " + (Math.abs(cents)/100).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2}); }
  return sign + troops(cents).toLocaleString();
}
function unitWord(){ return revealMoney ? "" : "troops"; }

const STORE_KEY = "warchest_v12";
async function save(){ await Store.set(STORE_KEY, JSON.stringify(S)); }
async function load(){
  const raw = await Store.get(STORE_KEY);
  if(raw){ try{ S = Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATE)), JSON.parse(raw)); }catch(e){} }
  linkOldMovements(S);
}

// Movements saved before v1.4 don't record which campaign or receiving fortress they belong to.
// Link the ones that can be matched with certainty; the rest stay as they are.
function linkOldMovements(st){
  const linked=(c,leg)=>st.transactions.some(t=>t.campId===c.id && t.leg===leg);
  st.transactions.forEach(t=>{
    if(t.type==="redeploy" && t.toId==null){
      const m=st.fortresses.filter(f=>f.id!==t.fortId && t.desc.endsWith(` → ${f.name})`));
      if(m.length===1) t.toId=m[0].id;
    } else if(t.type==="tactical" && t.desc.startsWith("Campaign launched: ")){
      const c=st.campaigns.find(c=>t.desc==="Campaign launched: "+c.name && c.deployed===-t.amount && !linked(c,"launch"));
      if(c) Object.assign(t,{type:"campaign",campId:c.id,leg:"launch"});
    } else if((t.type==="recruit"||t.type==="ambush") && t.desc.startsWith("Campaign concluded: ")){
      const c=st.campaigns.find(c=>c.closed && t.desc==="Campaign concluded: "+c.name && c.deployed+campPL(c)===t.amount && !linked(c,"recall"));
      if(c) Object.assign(t,{type:"campaign",campId:c.id,leg:"recall",pl:campPL(c)});
    }
  });
}

const isBurning = f => f.cents < 0;
function totalCents(){ return S.fortresses.reduce((a,f)=>a+f.cents,0); }
function sumType(t){ return S.transactions.filter(x=>x.type===t).reduce((a,x)=>a+x.amount,0); }
const campPL = c => Math.round(c.deployed*c.returnPct/100);
// Campaign troops are still yours: only the profit or loss on recall counts as income or losses.
function campaignResult(sign){ return S.transactions.filter(x=>x.leg==="recall" && x.pl*sign>0).reduce((a,x)=>a+x.pl,0); }
function totalIncome(){ return sumType("recruit")+campaignResult(1); }
function totalLosses(){ return S.transactions.filter(x=>x.amount<0 && x.type!=="redeploy" && x.type!=="campaign").reduce((a,x)=>a+x.amount,0)+campaignResult(-1); }
function onCampaign(){ return S.campaigns.filter(c=>!c.closed).reduce((a,c)=>a+c.deployed,0); }
function trainingPct(){ return Math.abs(totalCents())%100; }
function anyBurning(){ return S.fortresses.some(isBurning); }

// Process invasions whose date has arrived (one-time only)
function processInvasions(){
  let struck=[];
  S.invasions.filter(i=>!i.resolved).forEach(i=>{
    if(daysUntil(i.date) <= 0){
      const fort=S.fortresses.find(f=>f.id===i.fortId);
      if(fort){
        fort.cents -= i.amount;
        S.transactions.push({id:uid(),desc:`Invasion: ${i.name}`,type:"tactical",amount:-i.amount,fortId:fort.id,date:fmtDate(i.date),iso:i.date});
        i.resolved=true; i.breached = fort.cents<0;
        struck.push({name:i.name, breached:i.breached, fort:fort.name});
      } else {
        i.resolved=true; i.breached=false;
      }
    }
  });
  return struck;
}

function toast(msg, kind="", undo=false){
  document.querySelectorAll(".toast").forEach(t=>t.remove());
  const t=document.createElement("div"); t.className="toast"+(kind?" "+kind:""); t.textContent=msg;
  if(undo){ const b=document.createElement("button"); b.textContent="Undo"; b.onclick=undoLast; t.appendChild(b); }
  document.body.appendChild(t); setTimeout(()=>t.remove(),undo?8000:3500);
}
// Undo restores the state from just before the last reversal or import, unless something changed since.
let undoPoint=null;
async function undoLast(){
  if(!undoPoint || JSON.stringify(S)!==undoPoint.after){ toast("Too late to undo — something else has changed","err"); return; }
  S=JSON.parse(undoPoint.before); undoPoint=null;
  await save(); render(); toast("Undone");
}

function strikeMsg(struck){
  const b=struck.filter(s=>s.breached);
  if(struck.length===1) return b.length?`${struck[0].name} struck — ${struck[0].fort} breached!`:`${struck[0].name} struck and was paid from ${struck[0].fort}`;
  return `${struck.length} invasions struck`+(b.length?` — ${[...new Set(b.map(s=>s.fort))].join(", ")} breached!`:"");
}
const strikeKind = struck => struck.some(s=>s.breached)?"fire-toast":"bronze-toast";
// Re-check bills while the app stays open, not only when the page loads.
async function checkDay(){
  if(!S.setupDone) return;
  const newDay=S.lastProcessed!==todayISO();
  const struck=processInvasions();
  if(!newDay && !struck.length) return;
  S.lastProcessed=todayISO();
  await save();
  if(!modal) render();   // an open form would lose its text; closing it renders anyway
  if(struck.length) toast(strikeMsg(struck),strikeKind(struck));
}

function render(){
  const root=$id("root");
  if(!S.agreed){ root.innerHTML=renderGate(); return; }
  if(!S.setupDone){ root.innerHTML=renderOnboarding(); return; }
  const pendingInv = S.invasions.filter(i=>!i.resolved).length;
  const burning = anyBurning();
  root.innerHTML=`
  <div class="app">
    <div class="topbar">
      <div class="logo">${ic("i-fortress")} WARCHEST <span class="sub">Personal Finance Command</span></div>
      <div class="top-right">
        <button class="eye-btn" data-act="toggleEye">${ic(revealMoney?"i-eye-off":"i-eye")} <span class="eye-label">${revealMoney?"Hide amounts":"Show amounts"}</span></button>
        <button class="mobile-menu-btn" data-act="openModal:menu" aria-label="Menu">${ic("i-menu")}</button>
        <span class="topdate">${new Date().toLocaleDateString("en-SG",{weekday:"short",day:"numeric",month:"short"})}</span>
      </div>
    </div>
    <div class="briefing${burning?" alarm":""}">${briefingText()}</div>
    <div class="layout">
      <nav class="sidebar">
        ${navBtn("dashboard","i-map","War Room")}
        ${navBtn("deploy","i-swords","Deploy")}
        ${navBtn("fortresses","i-fortress","Fortresses", burning?"!":0, burning)}
        ${navBtn("invasions","i-shield-bolt","Invasions",pendingInv)}
        ${navBtn("campaigns","i-boat","Campaigns")}
        ${navBtn("missions","i-target","Missions")}
        <div class="sidebar-footer">
          <div class="cmd">Commander ${esc(S.commander||"")} <button data-act="openModal:rename" aria-label="Rename commander">${ic("i-edit")}</button></div>
          <div class="links"><button data-act="sendFeedback">Feedback</button> · <button data-act="openModal:disclaimer">About</button><br><button data-act="exportData">Export</button> · <button data-act="importData">Import</button> · <button data-act="confirmReset">Reset</button></div>
        </div>
      </nav>
      <main class="main" id="main">${renderView()}</main>
    </div>
    <div class="test-banner" data-act="openModal:disclaimer">${ic("i-warn")} Test version — for trial purposes only. Data is stored on your device and not collected. Tap to read more.</div>
  </div>
  ${modal?renderModal():""}`;
}

function navBtn(v,icid,label,count,danger){
  return `<button class="nav-item${view===v?" on":""}" data-act="go:${v}">
    <span class="nav-ico">${ic(icid)}</span><span class="nav-label">${label}</span>
    ${count?`<span class="badge-count${danger?" danger":""}">${count}</span>`:""}</button>`;
}
function go(v){ view=v; modal=null; render(); }
function toggleEye(){ revealMoney=!revealMoney; render(); }

function briefingText(){
  const burning=S.fortresses.filter(isBurning);
  if(burning.length){
    return `<b>${ic("i-fire")} Fortress under siege —</b> <b>${esc(burning[0].name)}</b> has been breached and is on fire (${showAmt(burning[0].cents)}). Reconquer it by sending in recruits (income) or redeploying troops until it returns to zero. It cannot fund anything until liberated.`;
  }
  const tt=totalCents();
  const ambush=Math.abs(sumType("ambush"));
  let parts=[`<b>Commander's briefing —</b> Your army stands at <b>${showAmt(tt)} ${unitWord()}</b>.`];
  const next = S.invasions.filter(i=>!i.resolved).sort((a,b)=>daysUntil(a.date)-daysUntil(b.date))[0];
  if(next){ const d=daysUntil(next.date); parts.push(`Incoming: <b>${esc(next.name)}</b> ${d<=0?"due now":"in <b>"+d+" day"+(d===1?"":"s")+"</b>"}.`); }
  if(ambush>0){ const worst=S.transactions.filter(t=>t.type==="ambush").sort((a,b)=>a.amount-b.amount)[0]; parts.push(`Ambush losses to date: <b>${showAmt(ambush)}</b>${worst?` — biggest hit: ${esc(worst.desc)}`:""}.`); }
  return parts.join(" ");
}

// ---------- CONSENT GATE ----------
function gatePointsHTML(){
  return `
    <div class="gate-point"><b>No account required.</b> You do not need to sign up, create an account, or log in to use Warchest.</div>
    <div class="gate-point"><b>Your data stays on your device.</b> Information entered into Warchest is stored locally within your browser on this device. It is not transmitted to our servers, stored online, or accessible to the creators of Warchest.</div>
    <div class="gate-point"><b>Please avoid entering highly sensitive information.</b> While Warchest is designed to operate entirely within your browser, this test version has not undergone formal security or financial-software certification. We recommend using rounded, approximate, or sample figures during testing.</div>
    <div class="gate-point"><b>Data may be lost.</b> Because information is stored only on your device, clearing your browser data, using private browsing mode, or switching devices may permanently erase your records.</div>
    <div class="gate-point"><b>Not a substitute for official records.</b> Warchest is an experimental budgeting tool and should not be relied upon as your sole financial record.</div>`;
}
function renderGate(){
  return `
  <div class="gate"><div class="gate-card">
    <h1>${ic("i-swords")} Before You Enter the Warchest</h1>
    <div class="gate-intro">Warchest is an early test version provided for evaluation and feedback purposes. It is a prototype and should not be considered a final product.</div>
    <div class="gate-points">${gatePointsHTML()}</div>
    <div class="gate-ack">By continuing, you acknowledge that you understand the above and are participating in the testing of an early-stage prototype.</div>
    <button class="btn" style="width:100%;justify-content:center" data-act="acceptGate">I Understand — Enter the Warchest ${ic("i-swords")}</button>
  </div></div>`;
}
async function acceptGate(){ S.agreed=true; await save(); render(); }

// ---------- ONBOARDING ----------
let obForts=[{name:"",balance:""}];
let obName="";
const OB_CAP=3, FORT_CAP=8;
function renderOnboarding(){
  const atCap=obForts.length>=OB_CAP;
  return `
  <div class="onboard"><div class="onboard-card">
    <h1>${ic("i-fortress")} WARCHEST</h1>
    <div class="tag">Every dollar is a soldier. You're the general.<br>Muster your forces and build your warchest.</div>
    <div class="onboard-step">
      <div class="field" style="margin-bottom:14px">
        <label class="field-l">Commander name</label>
        <input class="inp" id="ob-name" placeholder="e.g. Nat" value="${esc(obName)}">
      </div>
      <label class="field-l" style="display:block;margin-bottom:8px">Your fortresses (bank accounts &amp; wallets)</label>
      <div id="ob-forts">${obForts.map((f,i)=>obFortRow(f,i)).join("")}</div>
      <button class="btn-ghost" style="width:100%;margin-top:4px" data-act="obAddFort" ${atCap?"disabled":""}>+ Add another fortress</button>
      ${atCap?`<div class="hint">You can add more fortresses later from the Fortress Manager.</div>`:""}
    </div>
    <button class="btn" style="width:100%;justify-content:center" data-act="finishSetup">Assume command ${ic("i-swords")}</button>
    <button class="btn-ghost" style="width:100%;margin-top:8px" data-act="importData">Restore from a backup file</button>
  </div></div>`;
}
function obFortRow(f,i){
  return `<div class="fort-row">
    <div class="field"><label class="field-l">Name</label><input class="inp" id="obf-n-${i}" placeholder="e.g. DBS Savings" value="${esc(f.name)}"></div>
    <div class="field"><label class="field-l">Balance</label><input class="inp" id="obf-b-${i}" type="number" min="0" step="0.01" placeholder="0" value="${esc(f.balance)}"></div>
    <button class="x-btn" style="margin-bottom:9px" data-act="obRmFort:${i}" ${obForts.length<=1?'disabled style="opacity:0.3"':''}>${ic("i-x")}</button>
  </div>`;
}
function obSync(){ obForts=obForts.map((f,i)=>({name:$id(`obf-n-${i}`)?.value??f.name, balance:$id(`obf-b-${i}`)?.value??f.balance})); const n=$id("ob-name"); if(n) obName=n.value; }
function obAddFort(){ obSync(); if(obForts.length<OB_CAP) obForts.push({name:"",balance:""}); render(); }
function obRmFort(i){ obSync(); if(obForts.length>1) obForts.splice(i,1); render(); }
async function finishSetup(){
  obSync();
  const forts=obForts.map(f=>({name:f.name.trim(), cents:Math.round((parseFloat(f.balance)||0)*100)})).filter(f=>f.name);
  if(!forts.length){ toast("Add at least one fortress","err"); return; }
  S.commander=(obName||"").trim()||"Commander";
  S.fortresses=forts.map(f=>({id:uid(), name:f.name, cents:f.cents}));
  S.setupDone=true; S.lastProcessed=todayISO();
  await save(); render();
  toast(`Welcome, Commander ${S.commander}. Your army awaits.`);
}

// ---------- VIEWS ----------
function renderView(){ return ({dashboard:vDashboard,deploy:vDeploy,fortresses:vFortresses,invasions:vInvasions,campaigns:vCampaigns,missions:vMissions}[view]||(()=>""))(); }

function vDashboard(){
  const tt=totalCents(), inc=totalIncome(), loss=totalLosses(), oc=onCampaign();
  const trainC=trainingPct();
  return `
  <div>
    <div class="lbl">Army overview</div>
    <div class="stat-grid">
      <div class="stat">
        <div class="stat-l">Total troops</div>
        <div class="stat-v ${tt<0?'fire':'bronze'}">${showAmt(tt)}<span class="stat-unit">${unitWord()}${revealMoney?"":" · "+S.currency}</span></div>
        ${!revealMoney&&tt>=0?`<div class="train-wrap"><div class="train-bar-bg"><div class="train-bar" style="width:${trainC}%"></div></div><div class="train-lbl">${trainC}¢ in training → next soldier</div></div>`:`<div class="stat-s">across ${S.fortresses.length} fortresses</div>`}
      </div>
      <div class="stat"><div class="stat-l">Recruits (income)</div><div class="stat-v">${showAmt(inc)}<span class="stat-unit">${unitWord()}</span></div><div class="stat-s">all time logged</div></div>
      <div class="stat"><div class="stat-l">Battlefield losses</div><div class="stat-v neg">${showAmt(loss)}<span class="stat-unit">${unitWord()}</span></div><div class="stat-s">${inc!==0?Math.round(Math.abs(loss)/Math.abs(inc)*100)+"% of recruits":"–"}</div></div>
      <div class="stat"><div class="stat-l">On campaign</div><div class="stat-v tan">${showAmt(oc)}<span class="stat-unit">${unitWord()}</span></div><div class="stat-s">${S.campaigns.filter(c=>!c.closed).length} active</div></div>
    </div>
  </div>
  <div class="two-col">
    <div class="panel">
      <div class="panel-t"><span class="left">${ic("i-fortress")} Fortresses</span><button class="mini-btn" data-act="go:fortresses">Manage</button></div>
      ${S.fortresses.map(fortRow).join("")||'<div class="empty">No fortresses yet</div>'}
    </div>
    <div class="panel">
      <div class="panel-t"><span class="left">${ic("i-exchange")} Recent movements</span><button class="mini-btn" data-act="go:deploy">Deploy</button></div>
      ${S.transactions.slice(-6).reverse().map(txRow).join("")||'<div class="empty">No movements yet. Deploy your first troops.</div>'}
    </div>
  </div>
  <div class="two-col-even">
    <div class="panel">
      <div class="panel-t"><span class="left">${ic("i-shield-bolt")} Incoming invasions</span><button class="mini-btn" data-act="go:invasions">Manage</button></div>
      ${S.invasions.filter(i=>!i.resolved).sort((a,b)=>daysUntil(a.date)-daysUntil(b.date)).slice(0,3).map(invRow).join("")||'<div class="empty">No invasions on the horizon.</div>'}
    </div>
    <div class="panel">
      <div class="panel-t"><span class="left">${ic("i-target")} Active missions</span><button class="mini-btn" data-act="go:missions">Manage</button></div>
      ${S.missions.filter(m=>!m.done).map(missionRow).join("")||'<div class="empty">No missions set. Give your army an objective.</div>'}
    </div>
  </div>`;
}

function fortRow(f){
  const burning=isBurning(f);
  return `<div class="fort${burning?" burning":""}">
    <div class="fort-ico${burning?" burning":""}">${ic(burning?"i-fire":"i-fortress")}</div>
    <div class="fort-info">
      <div class="fort-n">${esc(f.name)}${burning?' <span class="badge b-fire">On fire</span>':''}</div>
      <div class="fort-sub${burning?" burning":""}">${burning?"Breached — reconquer to ≥ 0":S.currency}</div>
    </div>
    <div class="fort-amt${burning?" burning":""}">${showAmt(f.cents)}</div>
  </div>`;
}

function txRow(t){
  const cfg=TYPES[t.type]||{label:t.type,dot:"#888"};
  let amt;
  if(t.type==="redeploy"){ amt=`<span class="tx-amt tan">${showAmt(Math.abs(t.amount))}</span>`; }
  else if(t.type==="campaign"){ amt=`<span class="tx-amt tan">${showAmt(t.amount,{plus:true})}</span>`; }
  else if(t.amount>0){ amt=`<span class="tx-amt pos">${showAmt(t.amount,{plus:true})}</span>`; }
  else { amt=`<span class="tx-amt" style="color:${t.type==='ambush'?'var(--red)':'var(--tan)'}">${showAmt(t.amount)}</span>`; }
  return `<div class="tx">
    <div class="tx-dot" style="background:${cfg.dot}"></div>
    <div class="tx-mid"><div class="tx-desc">${esc(t.desc)}</div><div class="tx-cat">${cfg.label} · ${esc(t.date)}</div></div>
    ${amt}
    <button class="x-btn" data-act="delTx:${t.id}" aria-label="Reverse movement">${ic("i-x")}</button>
  </div>`;
}

function invRow(i){
  const d=daysUntil(i.date);
  const col=d<=2?"var(--red)":"var(--bronze)";
  const badge=d<=0?'<span class="badge b-bad">Due now</span>':d<=2?'<span class="badge b-bad">Imminent</span>':`<span class="badge b-warn">${d}d</span>`;
  const fort=S.fortresses.find(f=>f.id===i.fortId);
  return `<div class="inv-row">
    <div class="inv-top"><div class="inv-n">${esc(i.name)}</div>${badge}</div>
    <div class="inv-meta"><span>${showAmt(i.amount)} · from ${esc(fort?fort.name:"—")}</span><span style="color:${col}">${fmtDate(i.date)}</span></div>
  </div>`;
}

function missionRow(m){
  const p=Math.min(100,Math.round(m.current/m.target*100));
  const col=p>=100?"var(--green)":p>66?"var(--green)":p>33?"var(--bronze)":"var(--tan)";
  return `<div class="mission"><div class="mission-ico">${ic("i-flag")}</div><div style="flex:1">
    <div class="mission-n">${esc(m.name)}</div>
    <div class="bar-w"><div class="bar" style="width:${p}%;background:${col}"></div></div>
    <div class="mission-meta"><span>${showAmt(m.current)} / ${showAmt(m.target)}</span><span style="color:${col};font-weight:600">${p}%</span></div>
  </div></div>`;
}

// ---------- DEPLOY ----------
let deployType="tactical";
// What's typed in the deploy form, kept across re-renders.
let draft={};
document.addEventListener("input",e=>{ const k=e.target.dataset.draft; if(k) draft[k]=e.target.value; });
const sel=(k,id)=>String(draft[k])===String(id)?" selected":"";
function vDeploy(){
  const isRe = deployType==="redeploy";
  const liveForts = S.fortresses.filter(f=>!isBurning(f));
  return `
  <div class="panel">
    <div class="panel-t"><span class="left">${ic("i-swords")} Deploy troops — log a movement</span></div>
    <div class="form-grid">
      <div class="field"><label class="field-l">Movement type</label>
        <select class="inp" id="d-type" data-change="onDeployTypeChange">
          <option value="tactical"${deployType==="tactical"?" selected":""}>Tactical deployment — planned spending</option>
          <option value="ambush"${deployType==="ambush"?" selected":""}>Ambush loss — impulse spending</option>
          <option value="recruit"${deployType==="recruit"?" selected":""}>New recruits — income</option>
          <option value="redeploy"${deployType==="redeploy"?" selected":""}>Redeploy — move between fortresses</option>
        </select>
      </div>
      <div class="field"><label class="field-l">Description</label><input class="inp" id="d-desc" placeholder="${isRe?'e.g. Top up spending wallet':'e.g. Salary, lunch, Grab ride'}" value="${esc(draft.desc||"")}" data-draft="desc"></div>
      <div class="field"><label class="field-l">Amount (${S.currency})</label><input class="inp" id="d-amt" type="number" min="0" step="0.01" placeholder="0.00" value="${esc(draft.amt||"")}" data-draft="amt"></div>
      ${isRe
        ? `<div class="field"><label class="field-l">From fortress</label><select class="inp" id="d-from" data-draft="from">${liveForts.map(f=>`<option value="${f.id}"${sel("from",f.id)}>${esc(f.name)} — ${showAmt(f.cents)}</option>`).join("")}</select></div>
           <div class="field"><label class="field-l">To fortress</label><select class="inp" id="d-to" data-draft="to">${S.fortresses.map(f=>`<option value="${f.id}"${sel("to",f.id)}>${esc(f.name)}${isBurning(f)?" (on fire)":""}</option>`).join("")}</select></div>`
        : `<div class="field"><label class="field-l">Fortress</label><select class="inp" id="d-fort" data-draft="fort">${(deployType==="recruit"?S.fortresses:liveForts).map(f=>`<option value="${f.id}"${sel("fort",f.id)}>${esc(f.name)}${isBurning(f)?" (on fire)":""}</option>`).join("")}</select></div>`
      }
    </div>
    ${liveForts.length===0&&deployType!=="recruit"?'<div class="hint" style="text-align:left;margin:0 0 10px">All fortresses are on fire. Log income as New recruits to reconquer one before deploying.</div>':''}
    <button class="btn" data-act="deploy">${ic("i-swords")} ${isRe?"Redeploy":"Deploy"}</button>
  </div>
  <div class="panel">
    <div class="panel-t"><span class="left">${ic("i-exchange")} All movements (${S.transactions.length})</span></div>
    ${S.transactions.slice().reverse().map(txRow).join("")||'<div class="empty">No movements logged yet.</div>'}
  </div>`;
}
function onDeployTypeChange(v){ deployType=v; render(); }

async function deploy(){
  const desc=$id("d-desc").value.trim();
  const dollars=parseFloat($id("d-amt").value);
  if(!desc||!dollars||dollars<=0){ toast("Enter a description and a positive amount","err"); return; }
  const cents=Math.round(dollars*100);

  if(deployType==="redeploy"){
    const fromId=parseInt($id("d-from").value), toId=parseInt($id("d-to").value);
    if(fromId===toId){ toast("Choose two different fortresses","err"); return; }
    const from=S.fortresses.find(f=>f.id===fromId), to=S.fortresses.find(f=>f.id===toId);
    if(!from||!to){ toast("Choose fortresses","err"); return; }
    if(isBurning(from)){ toast("Can't redeploy out of a burning fortress","err"); return; }
    if(from.cents<cents){ toast(`${from.name} only has ${showAmt(from.cents)}`,"err"); return; }
    from.cents-=cents; to.cents+=cents;
    S.transactions.push({id:uid(),desc:`${desc} (${from.name} → ${to.name})`,type:"redeploy",amount:-cents,fortId:fromId,toId,date:fmtDate(todayISO()),iso:todayISO()});
    const reconquered = to.cents>=0 && (to.cents-cents)<0;
    draft={};
    await save(); render();
    toast(reconquered?`${to.name} reconquered! The fire is out.`:`Redeployed ${troops(cents)} troops: ${from.name} → ${to.name}`, reconquered?"bronze-toast":"");
    return;
  }

  const fortId=parseInt($id("d-fort").value);
  const fort=S.fortresses.find(f=>f.id===fortId);
  if(!fort){ toast("Choose a fortress","err"); return; }
  const income=TYPES[deployType].income;
  if(isBurning(fort) && !income){ toast("That fortress is on fire — reconquer it first","err"); return; }
  if(!income && cents>fort.cents && !confirm(`${fort.name} only holds ${showAmt(fort.cents)}. Spending ${showAmt(cents)} will breach it and set it on fire. Deploy anyway?`)) return;
  const tx={id:uid(),desc,type:deployType,amount:income?cents:-cents,fortId,date:fmtDate(todayISO()),iso:todayISO()};
  const wasNeg=fort.cents<0;
  fort.cents=fort.cents+tx.amount;
  S.transactions.push(tx);
  const reconquered = wasNeg && fort.cents>=0;
  draft={};
  await save(); render();
  if(isBurning(fort) && !income) toast(`${fort.name} has been breached and is on fire!`,"fire-toast");
  else if(reconquered) toast(`${fort.name} reconquered! The fire is out.`,"bronze-toast");
  else toast(income?`+${troops(cents)} recruits arrived at ${fort.name}`:`${troops(cents)} troops deployed — ${TYPES[deployType].label}`);
}
async function delTx(id){
  const tx=S.transactions.find(t=>t.id===id); if(!tx) return;
  const fort=S.fortresses.find(f=>f.id===tx.fortId);
  const before=JSON.stringify(S);
  let hit=fort;   // the fortress that may lose troops
  if(tx.type==="redeploy"){
    const to=S.fortresses.find(f=>f.id===tx.toId);
    if(!fort||!to){ toast("Can't reverse this — one of its fortresses is unknown or abandoned","err"); return; }
    fort.cents+=Math.abs(tx.amount); to.cents-=Math.abs(tx.amount); hit=to;
  } else if(tx.type==="campaign"){
    const c=S.campaigns.find(x=>x.id===tx.campId);
    if(!fort||!c){ toast("Can't reverse this — its fortress was abandoned","err"); return; }
    if(tx.leg==="launch"){
      if(c.closed){ toast("Reverse the campaign's recall first","err"); return; }
      S.campaigns=S.campaigns.filter(x=>x!==c);
    } else c.closed=false;
    fort.cents-=tx.amount;
  } else if(fort) fort.cents-=tx.amount;
  S.transactions=S.transactions.filter(t=>t.id!==id);
  undoPoint={before,after:JSON.stringify(S)};
  await save(); render();
  const wasBurning=hit && JSON.parse(before).fortresses.find(f=>f.id===hit.id).cents<0;
  const breached=hit && isBurning(hit) && !wasBurning;
  toast(breached?`Movement reversed — ${hit.name} is now on fire`:"Movement reversed", breached?"fire-toast":"", true);
}

// ---------- FORTRESSES ----------
function vFortresses(){
  const atCap=S.fortresses.length>=FORT_CAP;
  return `
  <div class="panel">
    <div class="panel-t"><span class="left">${ic("i-fortress")} Fortresses (${S.fortresses.length}/${FORT_CAP})</span>
      <button class="mini-btn" data-act="openModal:fort" ${atCap?"disabled":""}>+ New fortress</button></div>
    ${atCap?`<div class="hint" style="text-align:left;margin:0 0 10px">Maximum of ${FORT_CAP} fortresses reached.</div>`:""}
    ${S.fortresses.map(f=>{
      const burning=isBurning(f);
      return `<div class="detail-card${burning?" burning":""}">
        <div class="detail-top">
          <div class="name-edit"><div style="font-size:14px;font-weight:600">${esc(f.name)}</div>
          <button class="icon-btn" data-act="openModal:renameFort:${f.id}" aria-label="Rename fortress">${ic("i-edit")}</button>
          ${burning?'<span class="badge b-fire">'+ic("i-fire")+' On fire</span>':''}</div>
          <div style="font-size:19px;font-weight:600;color:${burning?'var(--fire)':'var(--bronze)'}">${showAmt(f.cents)}</div>
        </div>
        ${burning?`<div style="font-size:11px;color:var(--fire);margin-bottom:8px">Breached and occupied. Send in recruits (income) or redeploy troops until it reaches zero to reconquer it. It cannot fund movements while burning.</div>`:""}
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button class="btn-danger" data-act="delFort:${f.id}">Abandon</button>
        </div>
      </div>`;
    }).join("")||'<div class="empty">No fortresses.</div>'}
  </div>`;
}
async function delFort(id){
  if(S.fortresses.length<=1){ toast("You need at least one fortress","err"); return; }
  const f=S.fortresses.find(x=>x.id===id);
  if(S.invasions.some(i=>!i.resolved && i.fortId===id)){ toast("An invasion targets this fortress. Clear it first.","err"); return; }
  if(!confirm("Abandon this fortress? Its balance is removed from your army.")) return;
  S.fortresses=S.fortresses.filter(x=>x.id!==id);
  await save(); render(); toast("Fortress abandoned");
}

// ---------- INVASIONS ----------
function vInvasions(){
  const open=S.invasions.filter(i=>!i.resolved).sort((a,b)=>daysUntil(a.date)-daysUntil(b.date));
  const done=S.invasions.filter(i=>i.resolved);
  return `
  <div class="panel">
    <div class="panel-t"><span class="left">${ic("i-shield-bolt")} Incoming invasions</span>
      <button class="mini-btn" data-act="openModal:inv">+ Declare invasion</button></div>
    <div class="hint" style="text-align:left;margin:0 0 12px">Bills you can see coming. On the due date, the invasion strikes automatically and deducts from the defending fortress. If the fortress is short, it falls — breached and on fire until reconquered.</div>
    ${open.map(i=>{
      const d=daysUntil(i.date);
      const fort=S.fortresses.find(f=>f.id===i.fortId);
      const enough = fort && fort.cents>=i.amount;
      const col=d<=2?"var(--red)":"var(--bronze)";
      const badge=d<=0?'<span class="badge b-bad">Due now</span>':d<=2?'<span class="badge b-bad">Imminent</span>':`<span class="badge b-warn">${d} days out</span>`;
      return `<div class="detail-card">
        <div class="detail-top">
          <div><div style="font-size:14px;font-weight:600">${esc(i.name)}</div>
          <div style="font-size:10px;color:var(--tan);margin-top:3px">Strikes ${esc(fort?fort.name:"—")} on ${fmtDate(i.date)}</div></div>
          ${badge}
        </div>
        <div class="detail-grid">
          <div><div class="k">Cost</div><div class="v">${showAmt(i.amount)}</div></div>
          <div><div class="k">Fortress holds</div><div class="v" style="color:${enough?'var(--green)':'var(--red)'}">${showAmt(fort?fort.cents:0)}</div></div>
          <div><div class="k">Outlook</div><div class="v" style="color:${enough?'var(--green)':'var(--fire)'}">${enough?'Will hold':'Breach risk'}</div></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:11px">
          <button class="btn-ghost" style="font-size:11px;padding:5px 12px" data-act="allClear:${i.id}">All clear</button>
        </div>
      </div>`;
    }).join("")||'<div class="empty">No invasions declared. Add a bill to see it coming.</div>'}
    ${done.length?`<div class="lbl" style="margin-top:14px">Concluded</div>${done.slice().reverse().map(i=>
      `<div class="inv-row"><div class="inv-top"><div class="inv-n">${esc(i.name)}</div><span class="badge ${i.breached?'b-fire':'b-ok'}">${i.breached?'Breached':'Repelled'}</span></div>
      <div class="inv-meta"><span>${showAmt(i.amount)} · ${fmtDate(i.date)}</span><span>${i.breached?'Fortress fell':'Held the line'}</span></div></div>`).join("")}`:""}
  </div>`;
}
async function allClear(id){
  if(!confirm("Sound the all clear? This removes the incoming invasion — use it if the bill is cancelled or no longer expected.")) return;
  S.invasions=S.invasions.filter(i=>i.id!==id);
  await save(); render(); toast("All clear — invasion removed");
}

// ---------- CAMPAIGNS ----------
function vCampaigns(){
  const open=S.campaigns.filter(c=>!c.closed), closed=S.campaigns.filter(c=>c.closed);
  return `
  <div class="panel">
    <div class="panel-t"><span class="left">${ic("i-boat")} Island campaigns (investments)</span>
      <button class="mini-btn" data-act="openModal:camp">+ Launch campaign</button></div>
    ${open.map(c=>{
      const col=c.returnPct>=0?"var(--green)":"var(--red)";
      const pl=campPL(c);
      return `<div class="detail-card">
        <div class="detail-top">
          <div><div style="font-size:14px;font-weight:600">${esc(c.name)}</div>
          <div style="margin-top:4px">${c.returnPct>=0?'<span class="badge b-ok">Advancing</span>':'<span class="badge b-bad">Under fire</span>'}</div></div>
          <div style="font-size:17px;font-weight:600;color:${col}">${c.returnPct>=0?"+":""}${c.returnPct.toFixed(1)}%</div>
        </div>
        <div class="detail-grid">
          <div><div class="k">Deployed</div><div class="v">${showAmt(c.deployed)}</div></div>
          <div><div class="k">Gains / losses</div><div class="v" style="color:${col}">${pl>=0?"+":"−"}${showAmt(Math.abs(pl))}</div></div>
          <div><div class="k">Current value</div><div class="v">${showAmt(c.deployed+pl)}</div></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:11px">
          <button class="btn-ghost" style="font-size:11px;padding:5px 12px" data-act="openModal:campUpdate:${c.id}">Update return</button>
          <button class="btn-danger" data-act="closeCamp:${c.id}">Recall troops</button>
        </div>
      </div>`;
    }).join("")||'<div class="empty">No active campaigns. Launch one to track an investment.</div>'}
    ${closed.length?`<div class="lbl" style="margin-top:14px">Concluded campaigns</div>${closed.map(c=>{const pl=campPL(c);return `<div class="camp"><div class="camp-top"><div class="camp-n">${esc(c.name)}</div><span class="badge b-neutral">Concluded</span></div><div class="camp-meta"><span>${showAmt(c.deployed)} deployed</span><span style="color:${pl>=0?'var(--green)':'var(--red)'}">${pl>=0?"+":"−"}${showAmt(Math.abs(pl))}</span></div></div>`;}).join("")}`:""}
  </div>`;
}
async function closeCamp(id){
  const c=S.campaigns.find(x=>x.id===id); if(!c)return;
  const pl=campPL(c);
  const target=S.fortresses.find(f=>!isBurning(f))||S.fortresses[0];
  if(!confirm(`Recall troops from ${c.name}? Proceeds settle into ${target?target.name:"your fortress"}.`)) return;
  c.closed=true;
  if(target){ target.cents=target.cents+c.deployed+pl; S.transactions.push({id:uid(),desc:`Campaign concluded: ${c.name}`,type:"campaign",campId:c.id,leg:"recall",pl,amount:c.deployed+pl,fortId:target.id,date:fmtDate(todayISO()),iso:todayISO()}); }
  await save(); render(); toast(`Troops recalled from ${c.name}`);
}

// ---------- MISSIONS ----------
function vMissions(){
  const active=S.missions.filter(m=>!m.done), done=S.missions.filter(m=>m.done);
  return `
  <div class="panel">
    <div class="panel-t"><span class="left">${ic("i-target")} Missions (financial goals)</span>
      <button class="mini-btn" data-act="openModal:mission">+ New mission</button></div>
    ${active.map(m=>{
      const p=Math.min(100,Math.round(m.current/m.target*100));
      const col=p>=100?"var(--green)":p>66?"var(--green)":p>33?"var(--bronze)":"var(--tan)";
      return `<div class="detail-card">
        <div class="detail-top"><div style="font-size:13px;font-weight:600;max-width:65%">${esc(m.name)}</div><div style="font-size:19px;font-weight:600;color:${col}">${p}%</div></div>
        <div class="bar-w" style="height:5px"><div class="bar" style="width:${p}%;background:${col};height:5px"></div></div>
        <div class="detail-grid">
          <div><div class="k">Current</div><div class="v">${showAmt(m.current)}</div></div>
          <div><div class="k">Target</div><div class="v">${showAmt(m.target)}</div></div>
          <div><div class="k">Remaining</div><div class="v" style="color:${col}">${showAmt(Math.max(0,m.target-m.current))}</div></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:11px">
          <button class="btn-ghost" style="font-size:11px;padding:5px 12px" data-act="openModal:missionUpdate:${m.id}">Update progress</button>
          ${p>=100?`<button class="btn" style="font-size:11px;padding:5px 14px" data-act="completeMission:${m.id}">Mission complete</button>`:""}
          <button class="btn-danger" data-act="delMission:${m.id}">Abort</button>
        </div>
      </div>`;
    }).join("")||'<div class="empty">No active missions. Every army needs an objective.</div>'}
    ${done.length?`<div class="lbl" style="margin-top:14px">Completed</div>${done.map(m=>`<div class="camp"><div class="camp-top"><div class="camp-n">${esc(m.name)}</div><span class="badge b-ok">Victory</span></div></div>`).join("")}`:""}
  </div>`;
}
async function completeMission(id){ const m=S.missions.find(x=>x.id===id); if(!m)return; m.done=true; await save(); render(); toast(`Victory! "${m.name}" complete`,"bronze-toast"); }
async function delMission(id){ if(!confirm("Abort this mission?"))return; S.missions=S.missions.filter(m=>m.id!==id); await save(); render(); }

// ---------- MODALS ----------
function openModal(kind,ref){ modal={kind,ref}; render(); const first=document.querySelector(".modal .inp"); if(first) first.focus(); }
function closeModal(){ modal=null; render(); }
function renderModal(){
  const k=modal.kind; let inner="";
  if(k==="menu") inner=`
    <h3>Command menu</h3>
    <div style="display:flex;flex-direction:column;gap:8px">
      <button class="btn-ghost" style="justify-content:flex-start;text-align:left" data-act="closeModal openModal:rename">Rename commander (${esc(S.commander)})</button>
      <button class="btn-ghost" style="justify-content:flex-start;text-align:left" data-act="sendFeedback">Send feedback</button>
      <button class="btn-ghost" style="justify-content:flex-start;text-align:left" data-act="closeModal openModal:disclaimer">About / privacy</button>
      <button class="btn-ghost" style="justify-content:flex-start;text-align:left" data-act="exportData">Export data</button>
      <button class="btn-ghost" style="justify-content:flex-start;text-align:left" data-act="importData">Import data</button>
      <button class="btn-ghost" style="justify-content:flex-start;text-align:left;border-color:#4a2a28;color:var(--red)" data-act="confirmReset">Reset everything</button>
    </div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Close</button></div>`;
  if(k==="disclaimer") inner=`
    <h3>About this test version</h3>
    <div class="gate-intro" style="text-align:left;margin-bottom:12px">Warchest is an early test version provided for evaluation and feedback. It is a prototype, not a final product.</div>
    <div class="gate-points">${gatePointsHTML()}</div>
    <div class="modal-actions"><button class="btn-ghost" data-act="sendFeedback">Send feedback</button><button class="btn" data-act="closeModal">Close</button></div>`;
  if(k==="rename") inner=`
    <h3>Rename commander</h3>
    <div class="field"><label class="field-l">Commander name</label><input class="inp" id="m-1" value="${esc(S.commander)}"></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitRename">Save</button></div>`;
  if(k==="renameFort"){ const f=S.fortresses.find(x=>x.id===modal.ref); inner=`
    <h3>Rename fortress</h3>
    <div class="field"><label class="field-l">Fortress name</label><input class="inp" id="m-1" value="${esc(f?.name||"")}"></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitRenameFort">Save</button></div>`; }
  if(k==="fort") inner=`
    <h3>Build new fortress</h3>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Name</label><input class="inp" id="m-1" placeholder="e.g. OCBC 360"></div>
    <div class="field"><label class="field-l">Starting balance (${S.currency})</label><input class="inp" id="m-2" type="number" min="0" step="0.01" placeholder="0.00"></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitFort">Build</button></div>`;
  if(k==="inv") inner=`
    <h3>Declare an incoming invasion</h3>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Bill name</label><input class="inp" id="m-1" placeholder="e.g. Utilities, Mobile, Income tax"></div>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Cost (${S.currency})</label><input class="inp" id="m-2" type="number" min="0" step="0.01" placeholder="0.00"></div>
    <div class="form-grid" style="margin-bottom:0">
      <div class="field"><label class="field-l">Due date</label><input class="inp" id="m-3" type="date" value="${todayISO()}"></div>
      <div class="field"><label class="field-l">Defend from</label><select class="inp" id="m-4">${S.fortresses.map(f=>`<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></div>
    </div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitInv">Declare</button></div>`;
  if(k==="camp"){ const live=S.fortresses.filter(f=>!isBurning(f)); inner=`
    <h3>Launch island campaign</h3>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Campaign name</label><input class="inp" id="m-1" placeholder="e.g. S&amp;P 500 Colony"></div>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Troops to deploy (${S.currency})</label><input class="inp" id="m-2" type="number" min="0" step="0.01" placeholder="0.00"></div>
    <div class="field"><label class="field-l">Deploy from fortress</label><select class="inp" id="m-3">${live.map(f=>`<option value="${f.id}">${esc(f.name)} — ${showAmt(f.cents)}</option>`).join("")}</select></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitCamp">Launch</button></div>`; }
  if(k==="campUpdate"){ const c=S.campaigns.find(x=>x.id===modal.ref); inner=`
    <h3>Update campaign return</h3>
    <div style="font-size:12px;color:var(--tan);margin-bottom:12px">${esc(c?.name||"")} — currently ${c?.returnPct>=0?"+":""}${c?.returnPct.toFixed(1)}%</div>
    <div class="field"><label class="field-l">Return (%) — minus for losses</label><input class="inp" id="m-1" type="number" step="0.1" value="${c?.returnPct??0}"></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitCampUpdate">Update</button></div>`; }
  if(k==="mission") inner=`
    <h3>Set new mission</h3>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Objective</label><input class="inp" id="m-1" placeholder="e.g. Emergency garrison — 3 months pay"></div>
    <div class="field" style="margin-bottom:10px"><label class="field-l">Target (${S.currency})</label><input class="inp" id="m-2" type="number" min="1" step="0.01" placeholder="0.00"></div>
    <div class="field"><label class="field-l">Current progress (${S.currency})</label><input class="inp" id="m-3" type="number" min="0" step="0.01" placeholder="0" value="0"></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitMission">Set mission</button></div>`;
  if(k==="missionUpdate"){ const m=S.missions.find(x=>x.id===modal.ref); inner=`
    <h3>Update mission progress</h3>
    <div style="font-size:12px;color:var(--tan);margin-bottom:12px">${esc(m?.name||"")}</div>
    <div class="field"><label class="field-l">Current progress (${S.currency})</label><input class="inp" id="m-1" type="number" min="0" step="0.01" value="${m?(m.current/100).toFixed(2):0}"></div>
    <div class="modal-actions"><button class="btn-ghost" data-act="closeModal">Cancel</button><button class="btn" data-act="submitMissionUpdate">Update</button></div>`; }
  return `<div class="modal-bg" data-act="closeModal" data-self><div class="modal">${inner}</div></div>`;
}

async function submitRename(){ const v=$id("m-1").value.trim(); if(!v){ toast("Name can't be empty","err"); return; } S.commander=v; modal=null; await save(); render(); toast("Commander renamed"); }
async function submitRenameFort(){ const f=S.fortresses.find(x=>x.id===modal.ref); if(!f)return; const v=$id("m-1").value.trim(); if(!v){ toast("Name can't be empty","err"); return; } f.name=v; modal=null; await save(); render(); toast("Fortress renamed"); }
async function submitFort(){
  const name=$id("m-1").value.trim(), cents=Math.round((parseFloat($id("m-2").value)||0)*100);
  if(!name){ toast("Name your fortress","err"); return; }
  if(S.fortresses.length>=FORT_CAP){ toast(`Maximum ${FORT_CAP} fortresses`,"err"); return; }
  S.fortresses.push({id:uid(),name,cents}); modal=null; await save(); render(); toast(`${name} built`);
}
async function submitInv(){
  const name=$id("m-1").value.trim();
  const amount=Math.round((parseFloat($id("m-2").value)||0)*100);
  const date=$id("m-3").value;
  const fortId=parseInt($id("m-4").value);
  if(!name||!amount||amount<=0){ toast("Name the bill and set its cost","err"); return; }
  if(!date){ toast("Pick a due date","err"); return; }
  S.invasions.push({id:uid(),name,amount,date,fortId,resolved:false,breached:false});
  modal=null;
  const struck=processInvasions();
  await save(); render();
  if(struck.length) toast(strikeMsg(struck),strikeKind(struck));
  else toast(`Invasion declared: ${name} on ${fmtDate(date)}`,"bronze-toast");
}
async function submitCamp(){
  const name=$id("m-1").value.trim();
  const amt=Math.round((parseFloat($id("m-2").value)||0)*100);
  const fortId=parseInt($id("m-3").value);
  if(!name||!amt||amt<=0){ toast("Name the campaign and set troop count","err"); return; }
  const fort=S.fortresses.find(f=>f.id===fortId);
  if(!fort){ toast("Choose a fortress","err"); return; }
  if(isBurning(fort)){ toast("That fortress is on fire","err"); return; }
  if(fort.cents<amt){ toast(`${fort.name} only has ${showAmt(fort.cents)}`,"err"); return; }
  fort.cents-=amt;
  const campId=uid();
  S.campaigns.push({id:campId,name,deployed:amt,returnPct:0,closed:false});
  S.transactions.push({id:uid(),desc:`Campaign launched: ${name}`,type:"campaign",campId,leg:"launch",amount:-amt,fortId,date:fmtDate(todayISO()),iso:todayISO()});
  modal=null; await save(); render(); toast(`Campaign "${name}" launched`,"bronze-toast");
}
async function submitCampUpdate(){ const c=S.campaigns.find(x=>x.id===modal.ref); if(!c)return; const v=parseFloat($id("m-1").value); if(isNaN(v)){ toast("Enter a return %","err"); return; } c.returnPct=v; modal=null; await save(); render(); toast("Campaign intel updated"); }
async function submitMission(){
  const name=$id("m-1").value.trim();
  const target=Math.round((parseFloat($id("m-2").value)||0)*100);
  const cur=Math.round((parseFloat($id("m-3").value)||0)*100);
  if(!name||!target||target<=0){ toast("Set an objective and target","err"); return; }
  S.missions.push({id:uid(),name,target,current:cur,done:false}); modal=null; await save(); render(); toast(`Mission set: ${name}`,"bronze-toast");
}
async function submitMissionUpdate(){ const m=S.missions.find(x=>x.id===modal.ref); if(!m)return; const v=Math.round((parseFloat($id("m-1").value)||0)*100); if(isNaN(v)||v<0){ toast("Enter a valid amount","err"); return; } m.current=v; modal=null; await save(); render(); toast("Progress updated"); }

// ===== Feedback: replace FEEDBACK_URL with your Google Form / email link =====
const FEEDBACK_URL = "";  // e.g. "https://forms.gle/xxxx" or "mailto:you@email.com?subject=Warchest%20feedback"
function sendFeedback(){
  if(FEEDBACK_URL){ window.open(FEEDBACK_URL, "_blank"); }
  else { toast("The feedback form isn't open yet. Please message whoever invited you.","err"); }
  modal=null; render();
}
function exportData(){
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([JSON.stringify(S,null,2)],{type:"application/json"}));
  a.download=`warchest-data-${todayISO()}.json`; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  toast("Data exported");
}

// Rebuild a backup field by field, so a damaged or edited file can't break the app. Throws if it isn't usable.
function readBackup(text){
  const d=JSON.parse(text);
  const bad=()=>{ throw new Error("bad backup"); };
  if(!d||typeof d!=="object"||d.setupDone!==true) bad();
  const ids=new Set();
  const list=k=>{ const v=d[k]??[]; return Array.isArray(v)?v:bad(); };
  const int=v=>Number.isSafeInteger(v)?v:bad();
  const num=v=>Number.isFinite(v)?v:bad();
  const str=v=>typeof v==="string"?v:bad();
  const day=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(new Date(v+"T00:00:00"))?v:bad();
  const own=v=>{ if(int(v)<1||ids.has(v)) bad(); ids.add(v); return v; };
  const pos=v=>int(v)>0?v:bad();
  const st=Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATE)),{
    setupDone:true, agreed:true, commander:str(d.commander),
    currency:/^[A-Z]{3}$/.test(d.currency)?d.currency:bad(),
    fortresses:list("fortresses").map(f=>({id:own(f.id),name:str(f.name),cents:int(f.cents)})),
    campaigns:list("campaigns").map(c=>({id:own(c.id),name:str(c.name),deployed:pos(c.deployed),returnPct:num(c.returnPct),closed:!!c.closed})),
    missions:list("missions").map(m=>({id:own(m.id),name:str(m.name),target:pos(m.target),current:int(m.current),done:!!m.done})),
    invasions:list("invasions").map(i=>({id:own(i.id),name:str(i.name),amount:pos(i.amount),date:day(i.date),fortId:int(i.fortId),resolved:!!i.resolved,breached:!!i.breached})),
    transactions:list("transactions").map(t=>{
      const o={id:own(t.id),desc:str(t.desc),type:Object.hasOwn(TYPES,t.type)?t.type:bad(),amount:int(t.amount),fortId:int(t.fortId),date:str(t.date)};
      if(t.iso!=null) o.iso=day(t.iso);
      if(t.toId!=null) o.toId=int(t.toId);
      if(o.type==="campaign"){
        o.campId=int(t.campId); o.leg=t.leg==="launch"||t.leg==="recall"?t.leg:bad();
        if(o.leg==="recall") o.pl=int(t.pl);
      }
      return o;
    }),
  });
  if(!st.fortresses.length) bad();
  st.nextId=Math.max(...ids)+1;
  linkOldMovements(st);
  return st;
}
function importData(){
  const inp=document.createElement("input"); inp.type="file"; inp.accept=".json,application/json";
  inp.style.display="none"; document.body.appendChild(inp);
  inp.onchange=async()=>{ const f=inp.files[0]; inp.remove(); if(f) await restoreBackup(f); };
  inp.oncancel=()=>inp.remove();
  inp.click();
}
async function restoreBackup(file){
  let st;
  try{ st=readBackup(await file.text()); }
  catch(e){ toast("That file isn't a Warchest backup, or it's damaged. Nothing was changed.","err"); return; }
  const size=x=>`${x.fortresses.length} fortress${x.fortresses.length===1?"":"es"} and ${x.transactions.length} movement${x.transactions.length===1?"":"s"}`;
  if(S.setupDone && !confirm(`Replace everything here (${size(S)}) with the backup for Commander ${st.commander} (${size(st)})?`)) return;
  const before=S.setupDone?JSON.stringify(S):null;
  S=st; modal=null; view="dashboard"; draft={};
  const struck=processInvasions();   // bills that fell due since the backup was made
  S.lastProcessed=todayISO();
  undoPoint=before?{before,after:JSON.stringify(S)}:null;
  await save(); render();
  toast("Backup restored."+(struck.length?" "+strikeMsg(struck):""), struck.length?strikeKind(struck):"bronze-toast", !!before);
}
async function confirmReset(){ if(!confirm("Reset everything? All data will be lost permanently.")) return; S=JSON.parse(JSON.stringify(DEFAULT_STATE)); obForts=[{name:"",balance:""}]; obName=""; draft={}; undoPoint=null; await save(); render(); }

// Event wiring. Markup names an action in data-act ("go:deploy", "closeModal openModal:rename")
// instead of using inline onclick, so the Content-Security-Policy can block inline scripts.
// To add a button action, add its function to ACTIONS.
const ACTIONS = {go,toggleEye,onDeployTypeChange,deploy,delTx,delFort,allClear,closeCamp,completeMission,delMission,
  openModal,closeModal,submitRename,submitRenameFort,submitFort,submitInv,submitCamp,submitCampUpdate,submitMission,submitMissionUpdate,
  exportData,importData,confirmReset,obAddFort,obRmFort,finishSetup,acceptGate,sendFeedback};
const runAct = (name, args) => { if(Object.hasOwn(ACTIONS,name)) ACTIONS[name](...args); };
$id("root").addEventListener("click", e => {
  const el = e.target.closest("[data-act]");
  if(!el || el.disabled || (el.hasAttribute("data-self") && e.target !== el)) return;
  el.dataset.act.split(" ").forEach(a => { const [name,...args] = a.split(":"); runAct(name, args.map(x => /^\d+$/.test(x) ? Number(x) : x)); });
});
["change","input"].forEach(type => $id("root").addEventListener(type, e => {
  const el = e.target.closest(`[data-${type}]`);
  if(el){ const [name,...args] = el.getAttribute(`data-${type}`).split(":"); runAct(name, [...args, el.value]); }
}));

document.addEventListener("visibilitychange",()=>{ if(!document.hidden) checkDay(); });
window.addEventListener("focus",checkDay);
setInterval(()=>{ if(!document.hidden) checkDay(); },60000);
// Another tab saved: take its version, so this tab doesn't later overwrite it with an old one.
window.addEventListener("storage",async e=>{ if(e.key!==STORE_KEY||!e.newValue) return; await load(); if(!modal) render(); });

(async function(){
  await load();
  if(S.setupDone){
    const struck=processInvasions();
    S.lastProcessed=todayISO();
    if(struck.length){ await save(); }
    render();
    if(struck.length) setTimeout(()=>toast(strikeMsg(struck),strikeKind(struck)),300);
  } else {
    render();
  }
})();
