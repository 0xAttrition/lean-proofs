// Finalized code checks, Directory snapshots and dated checker receipts are
// separate sources. A Directory digest excludes trailing zero padding. Never
// compare it with a release file hash or promote a model to bytecode.
import checkedResponse from "./policyResponse.cjs";
import {validAddress} from "./sponsor.js";
import {hex,sha256} from "./market.js";

const chain="mainnet-beta";
const positive=n=>Number.isSafeInteger(n)&&n>0?n:null;
const time=n=>positive(n)&&n<253402300800?n:null;
const hash=s=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const valid=p=>p?.cluster===chain&&validAddress(p.address);
const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
const array=v=>Array.isArray(v)?v:[];
const compact=v=>v.slice(0,7)+"…"+v.slice(-5);
const number=n=>n.toLocaleString("en-US");
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const stamp=t=>new Date(t*1000).toISOString().slice(0,16).replace("T"," ")+" UTC";
const storageKey=address=>"lean.directory.watch.v1."+address;
const fields=["bytecode","source","model","stale","flagged","superseded"];
const staleBuild=p=>["stale","differs"].includes(p.build_match)||count(p.counts?.stale)>0;

// Summary rows omit IDs. On detail reads also catch a replacement that
// preserves every count, without storing proof titles or eroding scope.
function receiptSet(p){
  if(!Array.isArray(p.properties)&&!Array.isArray(p.free_proofs))return null;
  const ids=[];
  for(const x of array(p.properties))if(hash(x?.statement_hash))
    ids.push([x.statement_hash,hash(x.record)?x.record:"",!!x.counts,!!x.superseded].join("."));
  for(const x of array(p.free_proofs))if(x?.state==="accepted"&&x.program===p.address&&hash(x.id))
    ids.push(x.id);
  return hex(sha256(new TextEncoder().encode(ids.sort().join("/"))));
}

export function directorySnapshot(p) {
  if(!valid(p))return null;
  const f=p.facts||{}, status=["frozen","upgradeable","closed"].includes(f.frozen)?f.frozen:"unknown";
  return {
    address:p.address,receipts:receiptSet(p),slot:positive(f.read_slot),deployed:positive(f.last_deploy_slot),
    code:hash(f.code_sha256)?f.code_sha256:null,authority:validAddress(f.authority)?f.authority:null,status,
    proofs:[...fields.map(k=>count(p.counts?.[k])),count(p.free_count)].join(","),
    build:["match","stale","differs","none"].includes(p.build_match)?p.build_match:"unknown"
  };
}
function combined(index,live) {
  if(!live||live.slot<index.slot)return index;
  return {...index,code:live.code_sha256,slot:live.slot,deployed:live.deploy_slot,
    authority:live.authority,status:live.frozen?"frozen":"upgradeable"};
}

export function differences(a,b) {
  if(!a||!b||a.address!==b.address)return [];
  const labels=[];
  // An older index must not look like a rollback from a finalized observation.
  if(!a.slot||!b.slot||b.slot>=a.slot){
    if(a.code&&b.code&&a.code!==b.code)labels.push("Code");
    if(a.deployed&&b.deployed&&a.deployed!==b.deployed)labels.push("Deployment");
    if(Boolean(a.code)!==Boolean(b.code)||(a.status!==b.status&&[a.status,b.status].some(s=>["unknown","closed"].includes(s))))labels.push("Availability");
    else if(a.status!==b.status||a.authority!==b.authority)labels.push("Authority");
  }
  if(a.proofs!==b.proofs||(a.receipts&&b.receipts&&a.receipts!==b.receipts))labels.push("Proofs");
  if(a.build!==b.build)labels.push("Pinned build");
  return labels;
}
export function deploymentStatus(original,current,live) {
  const first=directorySnapshot(original), index=directorySnapshot(current);
  if(!first||!index||first.address!==index.address)throw Error("Program mismatch");
  const latest=combined(index,live);
  const changes=[...new Set([...differences(first,index),...differences(first,latest),...differences(index,latest)])];
  const codeChanged=changes.includes("Code")||changes.includes("Deployment");
  const unavailable=!live||live.slot<index.slot||!index.code||["closed","unknown"].includes(index.status);
  return {changes,codeChanged,unavailable,authorityChanged:changes.includes("Authority"),
    proofsChanged:changes.includes("Proofs"),stale:codeChanged||changes.includes("Availability")||
      changes.includes("Pinned build")||staleBuild(original)||staleBuild(current)||!index.code||["closed","unknown"].includes(index.status)};
}

function readWatch(address) {
  if(!validAddress(address))return null;
  try{
    const row=JSON.parse(localStorage.getItem(storageKey(address)));
    return row?.base?.address===address&&typeof row.base.proofs==="string"&&typeof row.alerts==="boolean"?row:null;
  }catch{return null}
}
function saveWatch(address,row) {
  try{
    if(row)localStorage.setItem(storageKey(address),JSON.stringify(row));
    else localStorage.removeItem(storageKey(address));
    return true;
  }catch{return false}
}
export const watchedProgram=address=>!!readWatch(address);
// A finalized deployment may arrive ahead of the index. Retain an observed
// difference until the index catches up, including when moving to the list.
function observed(row,p,live){
  const index=directorySnapshot(p);
  const ahead=row?.ahead?.address===p.address&&positive(row.ahead.slot)>index.slot;
  const update=ahead?{...row.ahead,proofs:index.proofs,receipts:index.receipts,build:index.build}:index;
  return combined(update,live);
}
// If a live check gets ahead of the index, wait for the index to catch up
// before showing a coverage position for the old deployment in this browser.
export function aheadOfIndex(p) {
  if(!valid(p))return false;
  const row=readWatch(p.address), index=directorySnapshot(p);
  if(!row)return false;
  return [row.ahead,row.base].some(next=>next?.address===p.address && positive(next.slot)>index.slot &&
    differences(index,next).some(k=>["Code","Deployment","Availability"].includes(k)));
}
export function watchChanges(p) {
  if(!valid(p))return [];
  const row=readWatch(p.address);
  return row?differences(row.base,observed(row,p,null)):[];
}
const canNotify=()=>typeof Notification==="function"&&Notification.permission==="granted";
export function notifyWatched(p,live=null) {
  if(!valid(p))return [];
  const row=readWatch(p.address);
  if(!row)return [];
  const current=observed(row,p,live);
  const changes=differences(row.base,current);
  if(live&&current.slot===live.slot&&live.slot>p.facts?.read_slot&&
      changes.some(x=>["Code","Authority","Deployment","Availability"].includes(x))&&row.ahead?.slot!==live.slot){
    row.ahead=current;
    saveWatch(p.address,row);
  }
  if(!row.alerts||!canNotify())return changes;
  // Read slots advance even when the deployment and proof coverage do not.
  const receiptDigest=current.receipts??row.sentReceipts??null;
  const signature=JSON.stringify({...current,slot:null,receipts:receiptDigest});
  if(!changes.length||row.sent===signature||current.slot&&current.slot<row.sentSlot)return changes;
  try{
    const notification=new Notification("Lean Proofs · "+compact(p.address),{
      body:"Changed since your saved check · "+changes.join(", "),tag:"lean-directory-"+p.address});
    notification.onclick=()=>{window.focus();location.assign("/p/"+p.address);notification.close()};
    saveWatch(p.address,{...row,sent:signature,sentSlot:current.slot,sentReceipts:receiptDigest});
  }catch{
    // The Notification constructor is unsupported in some mobile browsers.
    // Fall back to visible messages and require an explicit retry.
    saveWatch(p.address,{...row,alerts:false});
  }
  return changes;
}

export async function readDeployment(p,fetcher=fetch,signal) {
  if(!valid(p))throw Error("Invalid program");
  const request={address:p.address,require_frozen:true};
  if(hash(p.facts?.code_sha256))request.code_sha256=p.facts.code_sha256;
  const r=await fetcher("/api/assess",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(request),cache:"no-store",credentials:"omit",redirect:"error",signal});
  if(!r.ok)throw Error("Deployment unavailable");
  const s=await r.json(), live=s?.finalized;
  if(!checkedResponse(s,request,null)||
    !(live.deploy_slot===null||positive(live.deploy_slot)&&live.deploy_slot<=live.slot)||
    live.authority!==null&&!validAddress(live.authority))throw Error("Incomplete deployment check");
  return {...live,checked:s.checked_at};
}

const labels={deploy:"Program deployed",upgrade:"Program upgraded",authority:"Authority updated",close:"Program closed"};
export function programTimeline(p,history) {
  if(!valid(p))return [];
  const f=p.facts||{}, events=[];
  const push=(kind,at,title,info,href=null)=>events.push({kind,at:time(at),title,info,href});
  if(history?.program===p.address&&history.cluster===chain){
    const seen=new Set();
    for(const e of array(history.events)){
      if(!e||typeof e.type!=="string"||!Object.hasOwn(labels,e.type)||!positive(e.slot)||typeof e.signature!=="string"||
        !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(e.signature))continue;
      const id=e.signature+"."+e.type;
      if(seen.has(id))continue;
      seen.add(id);
      push("loader",e.at,labels[e.type],"Slot "+number(e.slot),"https://explorer.solana.com/tx/"+e.signature);
    }
  }
  if(time(p.listed_at))push("listing",p.listed_at,"Listed on Lean Proofs","Directory");
  if(time(f.code_changed_at))push("observation",f.code_changed_at,"Directory observed different code","Observation time");
  if(time(f.read_at))push("observation",f.read_at,"Directory read the program",positive(f.read_slot)?"Slot "+number(f.read_slot):"Indexed snapshot");
  for(const x of array(p.properties)){
    if(!validAddress(x?.bounty)||!hash(x.statement_hash))continue;
    const subject=["source","bytecode","model"].includes(x.subject)?x.subject:"unspecified";
    const scope=x.superseded?"superseded":x.build==="stale"?"build mismatch":x.counts===true?"counted in snapshot":"excluded";
    push("proof",x.proven_at,"Bounty receipt · "+subject,compact(x.statement_hash)+" · "+scope,"/bounties/"+x.bounty);
  }
  for(const x of array(p.free_proofs)){
    if(x?.state!=="accepted"||x.program!==p.address||!hash(x.id)||!hash(x.statement_hash))continue;
    const checked=time(x.verdict?.at);
    push("proof",checked||x.created,checked?"Community receipt · model":"Community submission · model",compact(x.statement_hash),"/proofs/"+x.id);
  }
  return events.sort((a,b)=>(b.at||0)-(a.at||0));
}

function timelineHtml(row,history) {
  const f=row.facts||{};
  const events=programTimeline(row,history).map(e=>{
    const info=esc(e.info);
    return `<li data-kind="${e.kind}"><time>${e.at?stamp(e.at):"Time unknown"}</time>
      <span><b>${esc(e.title)}</b>${e.href?`<a href="${e.href}" target="_blank" rel="noopener">${info} ↗</a>`:info}</span></li>`;
  });
  return `${positive(f.last_deploy_slot)?`<p>Last indexed deployment · <a href="https://explorer.solana.com/block/${f.last_deploy_slot}" target="_blank" rel="noopener">slot ${number(f.last_deploy_slot)} ↗</a></p>`:""}
    ${events.length?`<ol class="ds-line">${events.join("")}</ol>`:"<p>No dated records available.</p>"}
    <small>The Directory reports proof receipts and indexed observations. Open a receipt to check its scope. A read can happen later than a deployment.</small>`;
}

let teardown=null;
export function stopDirectoryStatus(){
  teardown?.();
  teardown=null;
}

export function mountDirectoryStatus(root,original,{getProgram,getDeployments,onChange=()=>{},readLive=readDeployment}={}) {
  stopDirectoryStatus();
  if(!root||!valid(original))return;
  const address=original.address;
  const $=s=>root.querySelector("[data-ds-"+s+"]");
  root.innerHTML=`<div class="ds-head">
    <div><div class="ds-label">Mainnet deployment</div>
      <h2 data-ds-heading role="status">Checking the code…</h2><p data-ds-meta></p></div>
    <div class="ds-tools"><button type="button" class="ds-cmd" data-ds-recheck>Recheck</button>
      <button type="button" class="ds-cmd" data-ds-watch>Watch program</button></div></div>
    <div data-ds-change class="ds-note" hidden><span data-ds-summary></span>
      <button type="button" data-ds-reload>Reload evidence</button></div>
    <div data-ds-saved hidden class="ds-saved"><div class="ds-tools">
      <button type="button" data-ds-alert></button><button type="button" data-ds-ack hidden>Mark reviewed</button></div>
      <p data-ds-memory></p><small>Saved in this browser. Checks run while the program or Directory is visible and resume on your next visit. Alerts cover code, authority and proof counts.</small></div>
    <small role="status" data-ds-message></small>
    <details class="ds-history"><summary>Deployment &amp; proof history</summary>
      <small data-ds-historynote role="status"></small><div data-ds-events></div></details>`;
  const drawer=root.querySelector("details");
  let current=original, live=null, history=null, pendingHistory=false, indexedError=false, liveError=false, hasRead=false;
  let lastTimeline="", lastDeployment;
  function refreshTimeline(){
    const next=timelineHtml(current,history);
    if(next!==lastTimeline){
      $("events").innerHTML=next;
      lastTimeline=next;
    }
  }
  let disposed=false, busy=false, lastAttempt=0, lastLive=0, timer, controller;
  const active=()=>!disposed&&root.isConnected;
  const watch=$("watch"), alert=$("alert"), message=$("message"), recheck=$("recheck");
  function updateWatch(){
    const changes=notifyWatched(current,live), row=readWatch(address);
    watch.setAttribute("aria-pressed",String(!!row));
    watch.textContent=row?"Watching":"Watch program";
    watch.title=row?"Stop watching this program":"Save this program on this browser";
    $("saved").hidden=!row;
    if(!row)return;
    const enabled=row.alerts&&canNotify();
    alert.textContent=enabled?"Turn off browser alerts":"Enable browser alerts";
    alert.setAttribute("aria-pressed",String(enabled));
    alert.hidden=typeof Notification!=="function";
    $("ack").hidden=!changes.length;
    $("memory").textContent=changes.length?"Changed since your saved check · "+changes.join(", "):
      enabled?"Browser alerts enabled.":"Watchlist saved. In-page alerts only.";
  }
  function store(row){
    if(!saveWatch(address,row)){message.textContent="Browser storage unavailable. Your watch preferences were not saved.";return}
    message.textContent="";
    updateWatch();
  }
  const savePoint=alerts=>store({base:observed(readWatch(address),current,live),alerts});
  watch.onclick=()=>readWatch(address)?store(null):savePoint(false);
  $("ack").onclick=()=>{const row=readWatch(address);if(row)savePoint(row.alerts)};
  alert.onclick=async()=>{
    const before=readWatch(address);
    if(!before)return;
    if(before.alerts&&canNotify())return store({...before,alerts:false});
    try{
      if(await Notification.requestPermission()!=="granted")throw Error();
      const row=readWatch(address);
      if(active()&&row)store({...row,alerts:true});
    }catch{if(active())message.textContent="Browser alerts unavailable. Changes still appear here."}
  };
  $("reload").onclick=()=>location.reload();

  async function loadHistory(){
    if(!drawer.open||history||pendingHistory||!getDeployments)return;
    pendingHistory=true;
    const note=$("historynote");
    note.textContent="Looking up recent loader transactions…";
    try{
      const data=await getDeployments(address);
      if(!active())return;
      if(!valid({address:data?.program,cluster:data?.cluster})||data.program!==address||!Array.isArray(data.events))throw Error();
      history=data;
      note.textContent="Recent finalized top-level loader transactions only. "+
        (data.partial?"Some history could not be retrieved.":"Earlier transactions and nested calls may be missing.");
      refreshTimeline();
    }catch{if(active())note.textContent="Loader history unavailable. Reopen to retry. Directory records appear below."}
    finally{pendingHistory=false}
  }
  drawer.ontoggle=loadHistory;

  function paint(){
    const status=deploymentStatus(original,current,live);
    const {changes,codeChanged,stale}=status;
    if(indexedError||liveError)status.unavailable=true;
    const newer=live&&live.slot>=count(current.facts?.read_slot);
    const waiting=!hasRead&&!live;
    const headline=codeChanged?"Deployment changed":changes.includes("Authority")?"Authority changed":
      changes.includes("Availability")?"Availability changed":staleBuild(current)?"Review pinned builds":
      changes.length?"Directory updated":waiting?"Checking the code…":status.unavailable?"Code check unavailable":"Code matches the Directory";
    root.dataset.state=stale||changes.length?"change":waiting||status.unavailable?"unknown":"matched";
    $("heading").textContent=headline;
    const info=newer?`${liveError?"Previous check · ":""}Finalized slot ${number(live.slot)} · ${compact(live.code_sha256)} · ${stamp(live.checked)}`:
      waiting?"Comparing two finalized reads…":"Two readers could not confirm a current comparison.";
    $("meta").textContent=info;
    $("meta").title=newer?live.code_sha256:"";
    const warnings=[];
    if(status.authorityChanged&&newer)warnings.push(live.frozen?"Finalized read shows no upgrade authority.":
      "Finalized upgrade authority "+compact(live.authority)+".");
    if(codeChanged)warnings.push("The deployment differs from the snapshot below. Check the new code before using earlier proof results.");
    else if(changes.length)warnings.push("Changed since this page loaded · "+changes.join(", ")+". Review the updated evidence.");
    if(staleBuild(current))warnings.push("One or more pinned builds are different or unconfirmed. Review the build comparison below.");
    if(liveError&&live)warnings.push("The latest deployment check failed. Showing the previous result.");
    if(indexedError)warnings.push("The latest Directory refresh failed. Displaying the last snapshot.");
    $("summary").textContent=warnings.join(" ");
    $("change").hidden=!warnings.length;
    $("reload").hidden=!changes.length&&!indexedError;
    updateWatch();
    const currentDeployment=newer?live.deploy_slot:current.facts?.last_deploy_slot;
    if(history&&lastDeployment!==currentDeployment){
      history=null;
      loadHistory();
    }
    lastDeployment=currentDeployment;
    refreshTimeline();
    onChange(status);
  }

  async function check(force=false){
    if(!active()||document.visibilityState==="hidden"||busy)return;
    busy=true;
    recheck.disabled=true;
    recheck.textContent="Checking…";
    lastAttempt=Date.now();
    try{
      if((hasRead||force)&&getProgram){
        try{
          const row=await getProgram(address);
          if(!active())return;
          if(!valid(row)||row.address!==address||
            count(row.facts?.read_slot)<count(current.facts?.read_slot))throw Error();
          current=row;
          indexedError=false;
        }catch{indexedError=true}
      }
      if(!active())return;
      if(force||!live||liveError||Date.now()-lastLive>=300000||current.facts?.read_slot>live.slot){
        lastLive=Date.now();
        controller=new AbortController();
        const timeout=setTimeout(()=>controller.abort(),24000);
        try{
          const observed=await readLive(current,fetch,controller.signal);
          if(!active())return;
          if(live&&observed.slot<live.slot)throw Error();
          live=observed;
          liveError=false;
        }catch{liveError=true}
        finally{clearTimeout(timeout)}
      }
      if(!active())return;
      hasRead=true;
      paint();
    }finally{
      busy=false;
      if(active()){
        recheck.disabled=false;
        recheck.textContent="Recheck";
      }
    }
  }
  recheck.onclick=()=>check(true);
  const visible=()=>{if(Date.now()-lastAttempt>=60000)check()};
  const storage=e=>{if(active()&&(!e.key||e.key===storageKey(address)))updateWatch()};
  document.addEventListener("visibilitychange",visible);
  window.addEventListener("storage",storage);
  timer=setInterval(visible,60000);
  teardown=()=>{
    disposed=true;
    controller?.abort();
    clearInterval(timer);
    document.removeEventListener("visibilitychange",visible);
    window.removeEventListener("storage",storage);
  };
  paint();
  check();
}
