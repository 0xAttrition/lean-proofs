import checkedResponse from "./policyResponse.cjs";
import {ammEvidence as amm} from "./ammEvidence.js";
import {nativeSource,nativeBuildFor,creatorBuildFor,creatorSource} from "./ammV2Evidence.js";
import {scheduledSource,scheduledBuildFor} from "./scheduledEvidence.js";

const h=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const hash=x=>typeof x==="string" && /^[0-9a-f]{64}$/.test(x);
const short=v=>v.slice(0,7)+"…"+v.slice(-5);
const text=n=>Number.isSafeInteger(n)&&n>=0?n:0;
const counts=p=>({model:text(p.counts?.model)+text(p.free_count),source:text(p.counts?.source),bytecode:text(p.counts?.bytecode)});
const targets=[
  ["model","Model","Checks a mathematical description. Its assumptions must fit this program."],
  ["source","Source","Checks selected rules in source code. Compilation remains a separate step."],
  ["bytecode","Bytecode","Checks specific instructions in a matching build under a runtime model."]
];
// A release link is a source replay reference, separate from Directory
// receipts and from the live program checks returned by the Launch MCP.
export function scheduledLaunchInfo(p,pins) {
  if(p.cluster!=="mainnet-beta" || !p.address || !pins?.scheduled)return null;
  const venues=[["amm","Lean AMM v1"],["cpmm","Raydium CPMM"],["damm","Meteora DAMM v2"],["ammV2","Lean AMM v2"]];
  for(const walletCaps of [false,true]) {
    const group=walletCaps?pins.scheduled.capped:pins.scheduled;
    const creator = group?.ammV2Fees;
    if(creator?.program===p.address && creatorBuildFor(p.cluster,{...creator,venue:4,scheduled:true,walletCaps})) {
      return {name:"Lean AMM v2 · creator settings"+(walletCaps?" · capped":""),native:true,
        release:{link:creatorSource.guide,title:"Replay this creator release",
          detail:walletCaps?creatorSource.status+" "+creatorSource.limits:"Build comparison and integration tests. The underlying AMM remains upgradeable."}};
    }
    for(const [i,[key,label]] of venues.entries()) {
      const config=group?.[key];
      if(config?.program!==p.address)continue;
      const prog={...config,venue:i+1,scheduled:true,walletCaps};
      const native=key==="ammV2";
      const matched=(native?nativeBuildFor:scheduledBuildFor)(p.cluster,prog);
      const source=matched && (native?nativeSource:scheduledSource);
      return {name:label+" · scheduled"+(walletCaps?" · capped":""), native, release:source?{
        link:source.guide, title:native?"Lean AMM v2 settlement replay":"Scheduled launch replay",
        detail:native?"Source checks for the fee split, reserves, initial lock and NFT delivery. The AMM remains upgradeable."
          :"Source checks for the closing time and first-come deposits under the stated runtime assumptions."
      }:null};
    }
  }
  return null;
}
export function releaseInfo(p,pins) {
  if(p.cluster!=="mainnet-beta" || !p.address)return null;
  if(p.address===amm.program)return {link:"/amm-v2",title:"AMM v2 replay",compiled:true,
    detail:amm.claims.filter(c=>c.kind==="source").length+" source proofs · "+amm.claims.filter(c=>c.kind==="compiled").length+" compiled proofs · "+amm.claims.filter(c=>c.kind==="replay").length+" replay examples"};
  const scheduled=scheduledLaunchInfo(p,pins);
  if(scheduled)return scheduled.release;
  for(const capped of [false,true]) {
    const group=capped?pins?.capped:pins;
    for(const key of ["amm","cpmm","damm"])if(group?.[key]?.program===p.address){
      return capped?{link:"https://github.com/Lean-Client/lean-launch/blob/d1f734fc6d56d65f69fb7c0903a5fdebee45205d/CAPPED.md#what-the-capped-proofs-cover",
        title:"Wallet-limit replay",detail:"Source proofs for deposit limits, settlement, SOL refunds and LP custody."}
        :{link:"https://github.com/Lean-Client/lean-launch/tree/9231d71042cae8c4586c273b9d31e4a84dc074d7#proof-coverage",
        title:"Launch v5 replay",detail:"Source proofs for settlement and LP custody under account and runtime assumptions."};
    }
  }
  return null;
}

export function statementOptions(p) {
  const rows=new Map();
  for(const item of [...(p.properties||[]).filter(x=>x.counts===true&&!x.superseded),
    ...(p.free_proofs||[]).filter(x=>x.program===p.address&&x.state==="accepted")]) {
    if(hash(item.statement_hash)&&!rows.has(item.statement_hash))rows.set(item.statement_hash,
      String(item.title||"Untitled statement").replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,96));
  }
  return rows;
}
export function mountPolicy(root,p,pins) {
  const rel=releaseInfo(p,pins), levels=counts(p), f=p.facts||{}, hasCode=hash(f.code_sha256);
  const statements=[...statementOptions(p)];
  const total=levels.model+levels.source+levels.bytecode;
  const titles={frozen:["Frozen","No upgrade authority recorded."],upgradeable:["Upgradeable","An authority can replace the program."],closed:["Closed","The program cannot run."]};
  const [status,note]=Object.hasOwn(titles,f.frozen)?titles[f.frozen]:["Unknown","The latest read was inconclusive."];
  const options=(label,key,rows)=>rows.length?`<label class="pc-choice"><span>${label}</span><select data-choice="${key}"><option value="">Choose a proof</option>${rows.map(([id,title])=>`<option value="${h(id)}">${h(title)} · ${h(hash(id)?short(id):id)}</option>`).join("")}</select></label>`:"";
  root.innerHTML=`<div class="pc-top"><div><span class="pc-tag">Directory evidence</span>
      <h2>${total?total+" current statement"+(total===1?"":"s"):"No proof receipts yet"}</h2></div>
    <div class="pc-authority"><b class="${f.frozen==="frozen"?"good":"warn"}">${status}</b> ${note}
      ${typeof f.authority==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(f.authority)?`<a href="https://explorer.solana.com/address/${f.authority}" title="${f.authority}">Authority ${short(f.authority)} ↗</a>`:""}</div></div>
    <div class="pc-levels"${total?"":" hidden"}>${targets.map(([k,name,caption])=>`<div class="${levels[k]?"has":""}"><b><span>${levels[k]}</span> ${name}</b><p>${caption}</p></div>`).join("")}</div>
    ${rel?`<a href="${rel.link}" class="pc-collection"><strong>${rel.title} ↗</strong><span>${rel.detail}</span><small>Separate from Directory receipts</small></a>`:""}
    <details class="pc-drawer"><summary>Check my requirements <span>Live mainnet check · No wallet</span></summary>
      <div class="pc-body">
        <p>Choose the conditions you need. Two readers check the finalized program. For selected statements we verify checker signatures. To repeat a proof, follow its replay instructions.</p>
        <label class="pc-toggle"><input type="checkbox" data-frozen checked> Require frozen code</label>
        ${hasCode?`<label class="pc-toggle"><input type="checkbox" data-build checked><span>Match the code in this snapshot <code title="${f.code_sha256}">${short(f.code_sha256)}</code></span></label>`:""}
        ${options("Require a signed statement","statement_hashes",statements)}
        ${rel?.compiled?options("Require an AMM release proof","amm_claims",amm.claims.filter(c=>c.kind!=="replay").map(c=>[c.id,(c.kind==="compiled"?"Compiled":"Source")+" · "+c.title])):""}
        <div class="pc-tools"><button type="button" class="go" data-run>Run checks</button><button type="button" class="smallbtn" data-copy-policy>Copy for Lean MCP</button>
          <a href="https://leanclient.app/docs#check-requirements">How it works ↗</a></div>
        <div role="status" aria-live="polite" class="pc-result" hidden></div>
      </div></details>`;
  const find=x=>root.querySelector(x),run=find("[data-run]"),copy=find("[data-copy-policy]"),out=find(".pc-result");
  let gen=0;
  const policy=()=>{
    const q={address:p.address,require_frozen:find("[data-frozen]").checked};
    if(find("[data-build]")?.checked)q.code_sha256=f.code_sha256;
    root.querySelectorAll("select").forEach(x=>{if(x.value)q[x.dataset.choice]=[x.value]});
    return q;
  };
  const reset=()=>{
    gen++;out.hidden=true;out.replaceChildren();
    const q=policy();
    copy.textContent="Copy for Lean MCP";
    run.disabled=copy.disabled=!q.require_frozen&&Object.keys(q).length===2;
    if(run.disabled){out.hidden=false;out.textContent="Select at least one requirement."}
  };
  root.addEventListener("change",reset);
  copy.onclick=async()=>{
    const msg="Use Lean MCP evaluate_program with exactly "+JSON.stringify(policy())+". Explain each check and the remaining assumptions. Stop on unknown or unmet. Do not create or sign a transaction.";
    try {await navigator.clipboard.writeText(msg);copy.textContent="Copied";}
    catch{out.hidden=false;out.textContent=msg;}
  };
  run.onclick=async()=>{
    const current=++gen, q=policy();run.disabled=true;
    out.hidden=false;out.textContent="Reading finalized accounts…";
    try {
      const r=await fetch("/api/assess",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(q),cache:"no-store",redirect:"error",credentials:"omit",signal:AbortSignal.timeout(24000)});
      const a=await r.json();
      if(!r.ok||!checkedResponse(a,q,amm))throw Error();
      if(current!==gen||!root.isConnected)return;
      const result=a.status==="met"&&a.checks.every(c=>c.status==="met")?"Selected requirements met":a.status==="unmet"?"Requirements not met":"Could not verify";
      const desc={met:"Met",unmet:"Unmet",unknown:"Unconfirmed"};
      out.innerHTML=`<b>${result}</b>${a.finalized?` · Slot ${Number(a.finalized.slot).toLocaleString("en-US")}`:""}
        ${a.checks.map(c=>`<p><strong>${h(desc[c.status]||"Unknown")}</strong> ${h(c.description)} ${h(c.statement)} ${h(c.assumptions)} ${h(c.limits)}
          ${c.name==="statement"&&c.status==="met"?
            '<a href="'+h(c.receipt)+'">View receipt ↗</a>'+
            (c.build_sha256?"":" No build attached.")+
            (c.sanity_satisfiable&&c.sanity_discriminates?"":" The checker did not confirm both sanity checks."):""}</p>`).join("")}
        <small>This read covers only the selected rules. It does not approve a transaction.</small>`;
    } catch {if(current===gen)out.textContent="Check unavailable. Keep the result unresolved and try again.";}
    finally {if(current===gen)run.disabled=false;}
  };
}
