import { directoryHome } from "./routes.js";
import { ammEvidence as e } from "./ammEvidence.js";
import { checkRelease, dataAddress, expectedAuthority } from "./ammCheck.js";

const $=id=>document.getElementById(id);
const escape=value=>String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const labels={source:"Source proof",compiled:"Compiled proof",replay:"Replay example"};
const kinds=Object.keys(labels);
const count=k=>e.claims.filter(c=>c.kind===k).length;
const source=count("source"), compiled=count("compiled"), example=count("replay");
const link=id=>`<a class="av-mono" rel="noopener" target="_blank" href="https://explorer.solana.com/address/${id}">${id}&nbsp;↗</a>`;
const mark=`<svg viewBox="0 0 40 40" aria-hidden="true" class="av-mark"><g fill="none" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"><path d="M4 9c8 0 11 4 13 11s6 11 15 11M27 25l6 6-6 6"/><path d="M4 31c8 0 11-4 13-11S23 9 32 9M27 3l6 6-6 6"/></g></svg>`;
const pill=k=>`<span class="av-type av-${k}">${labels[k]}</span>`;
const slug=key=>"/amm-v2?property="+encodeURIComponent(key);
export function featured(filters,exact=false) {
  const root=$("ammFeature");
  const query=filters.q.toLowerCase().trim();
  const matches=!query || (exact?filters.q.trim()===e.program :
    ["lean amm v2","lean amm 2","automated market maker",e.program.toLowerCase(),e.sha256].some(t=>t.includes(query)));
  root.hidden=!matches || filters.cluster==="devnet" || !["","proven","bytecode","source"].includes(filters.evidence||"");
  if (!root.hidden && !root.firstChild) root.innerHTML=`<a class="av-feature" href="/amm-v2">
    <span class="av-tile">${mark}</span>
    <span class="av-desc"><b>Lean AMM v2</b><span>Explore ${source} source proofs, ${compiled} compiled proofs and ${example} replay examples.</span></span>
    <span class="av-link">View evidence →</span></a>`;
  return !root.hidden;
}

const states={
  absent:["No mainnet program found","Both readers found the address empty. The evidence below applies to a local build."],
  invalid:["Unexpected program layout","The accounts do not match the upgradeable loader layout. Check both addresses before relying on these proofs."],
  incomplete:["Mainnet check unavailable","Two readers need to agree. You can still inspect the proof sources and reproduce the build."],
  cluster:["Network mismatch","A reader returned a different Solana network. The mainnet build is unconfirmed."],
  disagree:["Readers disagree","The program accounts differ between readers. Wait and try again."],
  mismatch:["Different program bytes","The code on Solana differs from the build checked here. Treat these results as historical."],
  frozen:["Frozen build matches mainnet","Both readers matched the published executable. The program has no upgrade authority."],
  authority:["Upgrade status changed","The code matches. The upgrade authority differs from the release record."],
  match:["Build matches mainnet","Both readers returned identical program data. Its executable matches the pinned SHA-256. The authority can upgrade the program."],
};
const breakdown=`<div class="av-breakdown">
  <div><span class="av-number">${source}</span><div><b>Source proofs</b><p>What the Lean functions compute.</p></div></div>
  <div><span class="av-number">${compiled}</span><div><b>Compiled proofs</b><p>What selected paths in this build enforce.</p></div></div>
  <div><span class="av-number">${example}</span><div><b>Replay examples</b><p>Concrete inputs across all nine instructions.</p></div></div>
</div>`;
function template(){
  return `<a class="back" href="${directoryHome}">← Directory</a>
  <header class="av-heading"><div><h1>Lean AMM v2</h1>
    <p>Check the program on Solana, then explore what the proofs establish about swaps, liquidity and fees.</p></div>
    <div class="av-links"><a href="https://leanclient.app/docs/amm#v2">AMM guide ↗</a>
      <a class="av-action" href="${e.archive}" download>Download sources ↓</a></div>
  </header>
  <div class="av-panel">
    <div class="av-check"><span class="av-tile">${mark}</span>
      <div class="av-desc" role="status" aria-live="polite"><b id="avCheckTitle">Checking mainnet…</b><span id="avCheckDetail">Reading the program and its data account from two Solana nodes.</span></div>
      <button type="button" id="avCheckAgain" disabled>Check again</button>
    </div>
    <div class="av-id"><span>Program</span>${link(e.program)}
      <button class="av-copy" type="button" id="avCopyProgram">Copy address</button></div>
    <details class="av-build"><summary>Build hash and upgrade authority</summary>
      <dl class="av-fields">
        <dt>Checked SHA-256</dt><dd class="av-mono">${e.sha256}</dd>
        <dt>Expected code size</dt><dd>${e.size.toLocaleString("en-US")} bytes</dd>
        <dt>Program data</dt><dd>${link(dataAddress)}</dd>
        <dt>Authority at release</dt><dd>${link(expectedAuthority)}</dd>
      </dl><dl id="avActual" class="av-fields"></dl>
      <p>The check compares finalized accounts, the loader and the executable bytes. Any unused allocation after the executable must contain only zeros. Repeat the check after an upgrade.</p>
    </details>
    ${breakdown}
  </div>
  <div class="av-heading av-topics"><div><h2>Explore the evidence</h2>
    <p>Choose an instruction or open any statement to see its assumptions and limits.</p></div>
    <button type="button" id="avJump">How to replay ↓</button>
  </div>
  <div class="av-layout">
    <nav id="avSide" class="av-nav" aria-label="Filter proofs by instruction">
      <label class="av-small" for="avSelect">Instruction</label>
      <select id="avSelect"><option value="">All instructions</option>
        ${e.handlers.map(h=>`<option value="${h.tag}">${escape(h.name)}</option>`).join("")}
      </select>
      <div><button type="button" data-task="">All instructions</button>
        ${e.handlers.map(h=>`<button type="button" data-task="${h.tag}"><span>${escape(h.name)}</span><small>${String(h.tag).padStart(2,"0")}</small></button>`).join("")}
      </div>
    </nav>
    <div class="av-results">
      <div class="av-toolbar">
        <label><span class="sr">Find a property</span><input id="avQuery" type="search" placeholder="Search proofs, examples or Lean names" autocomplete="off" spellcheck="false"></label>
        <label><span class="sr">Filter evidence by type</span><select id="avKind"><option value="">All types</option>
          ${kinds.map(k=>`<option value="${k}">${labels[k]}s</option>`).join("")}
        </select></label>
      </div>
      <div id="avScope" hidden></div>
      <div class="av-total"><span id="avCount" role="status"></span><button type="button" id="avReset" hidden>Clear filters ×</button></div>
      <div id="avList"></div>
    </div>
  </div>
  <section class="av-panel av-replay" id="avReplay" tabindex="-1">
    <h2>Replay the proofs</h2>
    <p>Run the checked source snapshot in a fresh directory. The script rebuilds the program, verifies its hash and runs Lean and the interpreter examples. The network is used to fetch the archive and its pinned dependencies. No wallet is needed.</p>
    <p>Use a Linux shell with Git, curl, sha256sum, tar and Lean via elan. The pinned toolchain is <code>${escape(e.toolchain)}</code>.</p>
    <div class="av-code"><button id="avCmd" type="button">Copy commands</button><pre tabindex="0"><code>${escape(e.replay)}</code></pre></div>
    <p><a href="${e.archive}" download>Download the exact snapshot ↓</a></p>
    <dl class="av-fields">
      <dt>Archive SHA-256</dt><dd class="av-mono">${e.archiveSha256}</dd>
      <dt>Source manifest</dt><dd class="av-mono">${e.sourceSha256}</dd>
      ${e.dependencies.map(d=>`<dt>${escape(d.name)}</dt><dd><a class="av-mono" rel="noopener" target="_blank" href="${escape(d.url)}/tree/${d.revision}">${d.revision} ↗</a></dd>`).join("")}
    </dl>
    <h3 id="swap-settlement">Swap settlement and payout</h3>
    <p>The <a href="https://github.com/Lean-Client/lean-amm/tree/6367df63fd24c302a863441435ecfe4e0c3db44d/verification/v2" target="_blank" rel="noopener">extended settlement proofs ↗</a> cover the same executable. Run their separate replay to check the seven additional modules.</p>
    <p><b>What the trader receives.</b> Given the checked memory and transfer conditions and the kit’s token model, a successful ordinary swap credits at least the requested minimum to the original receiving account. With a positive minimum and the additional payout checks, the signed request uses the expected pool key, bump and four accounts.</p>
    <p><b>What stays in the vaults.</b> Under the price and pool accounting checks, each vault preserves its previous surplus. A separate fee model distinguishes what a user sends from what arrives. For example, the replay tests a synthetic swap where 10,000 units leave the wallet, the vault receives 9,999 and the trader gets 4,949 units of the other token.</p>
    <p>The <a href="https://github.com/Lean-Client/lean-amm/blob/6367df63fd24c302a863441435ecfe4e0c3db44d/verification/v2/REVIEW.md" target="_blank" rel="noopener">review brief ↗</a> lists the assumptions still open, including authorization, fee selection, token extensions and whether every swap meets the checked conditions. The program remains upgradeable.</p>
    <h3>What remains open</h3>
    <ul>${e.limitations.map(s=>`<li>${escape(s)}</li>`).join("")}</ul>
    <p>This collection is published separately from the bounty market. The directory excludes it from proof counts.</p>
  </section>`;
}
function row(c) {
  return `<details class="av-property" id="av-${escape(c.id)}">
    <summary>${pill(c.kind)}<strong>${escape(c.title)}</strong></summary>
    <div class="av-body"><p>${escape(c.statement)}</p>
      <dl class="av-fields">
        <dt>Assumptions</dt><dd>${escape(c.assumptions)}</dd>
        <dt>Limits</dt><dd>${escape(c.limits)}</dd>
        <dt>Lean name</dt><dd class="av-mono">${escape(c.name)}</dd>
        <dt>Source in archive</dt><dd class="av-mono">${escape(c.file)} · line ${c.line}</dd>
      </dl>
      <div class="av-links"><button type="button" data-copy-id="${escape(c.id)}">Copy link</button>
        <a href="${e.archive}" download>Download sources ↓</a></div>
    </div>
  </details>`;
}

function renderList() {
  const selected=$("avSelect").value, query=$("avQuery").value.trim().toLowerCase(), kind=$("avKind").value;
  const handler=e.handlers.find(x=>String(x.tag)===selected);
  for(const el of $("avSide").querySelectorAll("[data-task]")) el.setAttribute("aria-pressed",el.dataset.task===selected);
  const rows=e.claims.filter(c=>(!kind || kind===c.kind) && (!handler || c.tags.includes(handler.tag)) &&
    (!query || [c.title,c.statement,c.assumptions,c.limits,c.name,c.file].some(s=>s.toLowerCase().includes(query))));
  rows.sort((a,b)=>{
    const rank=c=>c.kind==="compiled"?(c.tags.length>1?1:0):c.kind==="source"?2:3;
    return rank(a)-rank(b);
  });
  $("avScope").hidden=!handler;
  $("avScope").innerHTML=handler?`<h3>${escape(handler.name)}</h3><p>${escape(handler.summary)}</p><p>${escape(handler.limits)}</p>`:"";
  $("avCount").textContent=rows.length+" of "+e.claims.length+" statements";
  $("avReset").hidden=!(query||kind||handler);
  $("avList").innerHTML=rows.map(row).join("") || '<p class="av-empty">No matches. Clear filters to see all statements.</p>';
}
async function copy(btn,value) {
  const caption=btn.textContent;
  try { await navigator.clipboard.writeText(value);btn.textContent="Copied"; }
  catch {
    const box=document.createElement("textarea");
    box.readOnly=true;box.value=value;box.setAttribute("aria-label","Copy this text");
    btn.after(box);box.select();box.onblur=()=>box.remove();
    return;
  }
  setTimeout(()=>{btn.textContent=caption;},1600);
}
let verifying=false;
async function refresh(urls) {
  if(verifying)return;
  verifying=true;
  const btn=$("avCheckAgain"),title=$("avCheckTitle"),detail=$("avCheckDetail");
  btn.disabled=true;btn.textContent="Checking…";
  title.textContent="Checking mainnet…";title.className="";
  detail.textContent="Comparing finalized accounts from independent readers.";
  $("avActual").innerHTML="";
  try {
    const result=await checkRelease(urls);
    const [heading,explanation]=states[result.status] || states.incomplete;
    title.textContent=heading;
    title.className=["match","frozen"].includes(result.status)?"av-ok":["incomplete","absent"].includes(result.status)?"av-wait":"av-error";
    detail.textContent=result.status==="incomplete" && ["match","frozen"].includes(result.observation)?
      "One reader matched the pinned build. A second reader is needed to confirm it.":explanation;
    $("avActual").innerHTML=(result.hash?`<dt>On-chain SHA-256</dt><dd class="av-mono">${result.hash}</dd>`:"")+
      (result.slot?`<dt>Deployed at slot</dt><dd>${result.slot}</dd><dt>Allocated</dt><dd>${result.capacity.toLocaleString("en-US")} bytes</dd>
      <dt>Current authority</dt><dd>${result.authority?link(result.authority):"None"}</dd>`:"")+
      (result.observed?`<dt>Read at slot</dt><dd>${result.observed} or later</dd>`:"");
  } catch {
    [title.textContent,detail.textContent]=states.incomplete;
    title.className="av-wait";
  } finally {btn.disabled=false;btn.textContent="Check again";verifying=false;}
}

export function showEvidence(urls,force=false) {
  const root=$("view-amm");
  if (!$("avList")) {
    root.innerHTML=template();
    $("avCopyProgram").onclick=()=>copy($("avCopyProgram"),e.program);
    $("avCmd").onclick=()=>copy($("avCmd"),e.replay);
    $("avJump").onclick=()=>{ $("avReplay").focus({preventScroll:true});$("avReplay").scrollIntoView(); };
    $("avCheckAgain").onclick=()=>refresh(urls);
    $("avList").onclick=event=>{
      const btn=event.target.closest("[data-copy-id]");
      if (btn) copy(btn,location.origin+slug(btn.dataset.copyId));
    };
    $("avSide").onclick=event=>{
      const btn=event.target.closest("[data-task]");
      if (btn) { $("avSelect").value=btn.dataset.task;renderList(); }
    };
    $("avKind").onchange=$("avSelect").onchange=$("avQuery").oninput=renderList;
    $("avReset").onclick=()=>{
      $("avQuery").value=$("avSelect").value=$("avKind").value="";
      renderList();$("avQuery").focus();
    };
    renderList();
  }
  if(!force){
    const id=new URLSearchParams(location.search).get("property");
    if (id && e.claims.some(c=>c.id===id)) {
      $("avQuery").value=$("avSelect").value=$("avKind").value="";renderList();
      const el=$("av-"+id);el.open=true;el.scrollIntoView({block:"start"});
      el.querySelector("summary").focus({preventScroll:true});
    }
    if(location.hash==="#replay") $("avJump").click();
  }
  return refresh(urls);
}
