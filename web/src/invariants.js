import {ed25519} from "@noble/curves/ed25519";
import * as M from "./market.js";
import {invariantFields, invariantMessage} from "./invariantMessage.js";
import {validAddress, makePackage, inspectPackage, proofAccounts, assertPosting, reviewRecord, uploadHeaders, requireThat, SponsorError} from "./sponsor.js";
import {reader, storedArchive} from "./sponsorUI.js";

const isHash=s=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const path=(program,hash)=>"/invariants?program="+program+(hash?"&statement="+hash:"");
const explainer=e=>e instanceof SponsorError ? e.message : "The check failed. Confirm your wallet and try again.";
const make=(tag,text,cls)=>{
  const el=document.createElement(tag);
  if(text)el.textContent=text;
  if(cls)el.className=cls;
  return el;
};
function link(label,href,cls="sb-link"){
  const a=make("a",label,cls); a.href=href; return a;
}
export function verifyProposal(p){
  return validAddress(p?.author) && validAddress(p.program) && typeof p.signature==="string" && p.signature.length<=88 &&
    ed25519.verify(M.b58decode(p.signature),invariantMessage(p),M.key(p.author));
}
const markup=`<div class="iv-heading">
  <div><div class="iv-kicker">Proof directory &nbsp; / &nbsp; Mainnet</div>
    <h1>Invariant proposals</h1>
    <p>Which rules should always hold? Describe what could go wrong and give solvers a precise Lean statement.</p></div>
  <button type="button" class="go" id="ivNew">Propose a rule</button>
</div>
<div class="iv-path"><span><b>1</b> Propose for free</span><span><b>2</b> A sponsor funds a bounty</span><span><b>3</b> A solver earns SOL</span></div>
<div id="ivWrite" class="card panel" hidden>
  <h2>Propose an invariant</h2>
  <p>Two wallet messages publish the statement and your proposal. No transaction or SOL is needed. The author receives public credit. Only a qualifying solution to a funded bounty earns a payout.</p>
  <form id="ivForm">
    <fieldset id="ivFields">
      <label>Mainnet program address<input id="ivProgram" maxlength="44" required autocomplete="off" placeholder="Paste the executable program ID"></label>
      <label>What should always hold?<input name="title" required minlength="8" maxlength="100" placeholder="A withdrawal never exceeds the position’s share"></label>
      <label>Where in the code?<input name="source" required minlength="8" maxlength="220" placeholder="Repository, revision and function name, without links"></label>
      <label>Why does this matter?<input name="impact" required minlength="16" maxlength="480" placeholder="Whose funds or rights are at risk?"></label>
      <label>What would break this rule?<input name="violation" required minlength="16" maxlength="480" placeholder="Give a concrete example of a forbidden outcome"></label>
      <label>What are you assuming?<input name="assumptions" required minlength="8" maxlength="480" placeholder="Name the starting conditions and excluded cases"></label>
      <label>Lean statement · Bounty.lean<textarea id="ivLean" required maxlength="64000" spellcheck="false" rows="7" placeholder="def Bounty.Target : Prop :=&#10;  ∀ …"></textarea></label>
      <label class="iv-agree"><input type="checkbox" required> I have reviewed these public files. The proposal and my wallet address will be visible to everyone.</label>
    </fieldset>
    <pre id="ivChecked" hidden></pre>
    <div class="iv-actions"><button class="go" id="ivSign">Sign and check statement</button><button type="button" class="smallbtn" id="ivBack">Cancel</button></div>
    <p id="ivNotice" role="status"></p>
  </form>
</div>
<section id="ivBrowse">
  <div class="iv-filters"><h2 id="ivLabel">Review proposals</h2><a href="/invariants" id="ivAll" hidden>All programs →</a>
    <label>Show <select id="ivFilter"><option value="">All stages</option><option value="proposed">Seeking a sponsor</option><option value="funded">Funded</option><option value="solved">Solved</option></select></label>
  </div>
  <p class="iv-note">A proposal is a question. Check its assumptions and source before funding. Proof credit requires an accepted solution.</p>
  <div id="ivList" aria-live="polite">Loading proposals…</div>
  <button class="smallbtn" id="ivMore" hidden>Load more</button>
</section>`;

export function mountInvariants(root,release,ctx){
  root.innerHTML=markup;
  const $=id=>root.querySelector("#iv"+id);
  const query=new URLSearchParams(location.search);
  const program=validAddress(query.get("program"))?query.get("program"):null;
  const hash=isHash(query.get("statement"))?query.get("statement"):null;
  const lifetime=new AbortController(), api=reader(release,lifetime.signal);
  const form=$("Form"), list=$("List"), items=[];
  let next, busy=false, checked=null, run, opened=false;
  const notify=(text,bad=false)=>{ $("Notice").textContent=text; $("Notice").classList.toggle("bad",bad); };
  function refresh(){
    $("Sign").disabled=busy;
    $("Fields").disabled=!!checked || busy;
    $("Sign").textContent=busy?"Checking…":!ctx.wallet()?"Connect wallet":checked?"Sign and publish proposal":"Sign and check statement";
  }
  function compose(visible){
    opened=visible;
    $("Write").hidden=!visible; $("Browse").hidden=visible; $("New").hidden=visible;
    $("Checked").hidden=true; $("Checked").textContent="";
    run?.abort(); run=checked=null; busy=false;
    notify("");refresh();
  }
  if(program) $("Program").value=program;
  $("Back").onclick=()=>compose(false);
  $("New").onclick=()=>compose(true);
  $("All").hidden=!(program||hash);
  if(program) $("Label").textContent="Proposals for "+program.slice(0,5)+"…"+program.slice(-5);
  const states={proposed:"Seeking a sponsor",funded:"Funded",solved:"Solved",closed:"Closed",review:"Review status"};
  function card(p){
    const a=make("article",null,"card panel iv-entry");
    try{
      if(!verifyProposal(p) || (program && program!==p.program) || (hash && hash!==p.statement_hash) || !Object.hasOwn(states,p.state)) throw Error();
      const query="?program="+p.program+"&statement="+p.statement_hash;
      const head=make("div",null,"iv-actions");
      head.append(make("span",states[p.state],"iv-status "+p.state),link(p.program.slice(0,6)+"…"+p.program.slice(-6),"\/p/"+p.program+"/mainnet-beta"));
      const title=make("h2"); title.append(link(p.title,path(p.program,p.statement_hash),"iv-title"));
      a.append(head,title,make("p",p.impact));
      const dl=make("dl");
      for(const [label,value]of [["Failure case",p.violation],["Assumptions",p.assumptions],["Source",p.source],["Proposed by",p.author]])
        dl.append(make("dt",label),make("dd",value));
      a.append(dl);
      const controls=make("div",null,"iv-actions");
      if(p.state==="proposed"){
        controls.append(link("Review for funding","/bounties/post"+query,"go"),link("Prove for free","/directory/submit"+query,"smallbtn"));
      }
      if(validAddress(p.vault)) controls.append(link("View bounty","/bounties/"+p.vault,"go"));
      if(isHash(p.proof)) controls.append(link("View receipt","/proofs/"+p.proof,"go"));
      const detail=make("details"), summary=make("summary","Read the statement");
      detail.append(summary,make("code",p.statement_hash));
      let loaded=false;
      detail.ontoggle=async()=>{
        if(!detail.open||loaded)return;
        loaded=true;
        const pre=make("pre","Loading Lean…"); detail.append(pre);
        try{
          const st=await api("statements/"+p.statement_hash);
          if(st?.statement_hash!==p.statement_hash || st.meta?.program!==p.program || st.preflight?.hash!==p.preflight_hash)throw Error();
          const src=st.files.find(x=>x.path==="Bounty.lean")?.text;
          if(!src)throw Error();
          pre.textContent=src;
          detail.append(link("Download package ↗",release.api+"/api/statements/"+p.statement_hash+"/package"));
        }catch {pre.textContent="Unable to read the matching statement.";}
      };
      a.append(detail,controls);
    }catch{a.replaceChildren(make("p","This proposal could not be authenticated."));}
    return a;
  }
  function render(){
    list.replaceChildren();
    for(const p of items)if(!$("Filter").value || p.state===$("Filter").value)list.append(card(p));
    if(!list.children.length)list.append(make("p",hash?"Proposal unavailable.":items.length?"No matching proposals on these pages.":"No proposals here yet. Propose a rule to get started.","card panel"));
    $("More").hidden=!next;
  }
  async function load(){
    const q=new URLSearchParams();
    if(program)q.set("program",program);
    if(hash)q.set("statement",hash);
    if(next)q.set("after",next);
    $("More").disabled=true;
    try{
      const result=await api("invariants?"+q);
      if(lifetime.signal.aborted)return;
      if(result.cluster!=="mainnet-beta" || !Array.isArray(result.proposals))throw Error();
      items.push(...result.proposals); next=isHash(result.next)?result.next:null;render();
    }catch{if(!lifetime.signal.aborted)list.textContent="Unable to load proposals. Please try again soon.";}
    finally{if(!lifetime.signal.aborted)$("More").disabled=false;}
  }
  $("More").onclick=load;
  $("Filter").onchange=render;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(busy || !opened)return;
    const author=ctx.wallet();
    if(!author){await ctx.connect();refresh();return;}
    busy=true;refresh();
    const controller=run=new AbortController();
    const {signal}=controller;
    const current=()=>requireThat(!signal.aborted && ctx.wallet()===author && root.isConnected,"Wallet changed. Review the proposal again.");
    const recheck=async(s,st)=>{
      const chain=await proofAccounts(release,ctx.read,s);
      current();
      const r=reviewRecord(release,s,author,st,chain);
      requireThat(st.package_sha256===s.archive.sha256,"The stored package differs from your local files.");
      return r;
    };
    try{
      const send=reader(release,signal);
      if(checked){
        const {p,s}=checked;
        requireThat(p.author===author,"Reconnect the wallet that checked the statement.");
        const fresh=await send("statements/"+p.statement_hash);
        await recheck(s,fresh);
        requireThat(fresh.preflight.hash===p.preflight_hash,"Statement check changed.");
        const message=invariantMessage(p);
        const signature=M.b58encode(await ctx.signMessage(message));
        current();
        requireThat(verifyProposal({...p,signature}),"This message signature did not match.");
        const saved=await send("invariants",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...p,signature})});
        current();
        requireThat(saved.signature===signature && verifyProposal(saved),"The saved proposal differs.");
        ctx.go(path(p.program,p.statement_hash));return;
      }
      const p={author,program:$("Program").value.trim()};
      for(const k of invariantFields)p[k]=form.elements.namedItem(k).value.trim();
      try {invariantMessage({...p,statement_hash:"0".repeat(64),preflight_hash:"0".repeat(64)});}
      catch(e){throw new SponsorError(e.message);}
      notify("Checking the mainnet program and your files…");
      const description=["Impact",p.impact,"Failure case",p.violation,"Assumptions",p.assumptions,"Source",p.source].join("\n\n");
      const file=await makePackage(p.program,p.title,description,$("Lean").value);
      const s=await inspectPackage(release,p.program,file,ctx.readFile);
      p.statement_hash=s.statement.statementHash;
      assertPosting(release,await send("config"));
      await proofAccounts(release,ctx.read,s);current();
      notify("Sign the statement upload. Your solution is not needed.");
      const sig=await ctx.signMessage(M.uploadMessage(release.cluster,p.statement_hash));
      current();
      const receipt=await send("statements",{method:"POST",body:s.archive.bytes,headers:uploadHeaders(release,p.statement_hash,author,sig)});
      requireThat(receipt.statement_hash===p.statement_hash,"Unexpected statement hash.");
      notify("Checking your statement off site. Keep this page open.");
      for(let i=0;i<180;i++){
        current();
        const st=await send("statements/"+p.statement_hash);
        if(st.preflight){
          const r=await recheck(s,st);
          p.preflight_hash=st.preflight.hash;
          checked={p,s};
          $("Checked").textContent=[r.kernel_print||$("Lean").value,...r.flags,p.statement_hash].join("\n");
          $("Checked").hidden=false;
          notify("Statement signature verified. Review the target before publishing. This is not a proof.");return;
        }
        await new Promise(ok=>setTimeout(ok,5000));
      }
      throw new SponsorError("Still waiting. Retry with the same statement.");
    }catch(e){if(!signal.aborted)notify(explainer(e),true);}
    finally{if(!signal.aborted){busy=false;refresh();}}
  };
  compose(query.get("new")==="1");load();
  return {dispose(){run?.abort();lifetime.abort();},refresh};
}

// Auto-fill only when the whole archive parses to the exact statement requested.
export async function loadProposal(root,release,ctx,prefix,hash,program,signal){
  if(!isHash(hash)||!validAddress(program))return;
  const tip=make("p","Checking proposal files…","iv-banner");
  root.prepend(tip);
  try{
    const response=await fetch(release.api+"/api/statements/"+hash+"/package",{signal,cache:"no-store",redirect:"error"});
    const bytes=await storedArchive(response);
    const file=new File([bytes],"statement.tar.gz",{type:"application/gzip"});
    const s=await inspectPackage(release,program,file,ctx.readFile);
    if(signal.aborted||!tip.isConnected)return;
    requireThat(s.statement.statementHash===hash,"Unexpected statement package.");
    const input=root.querySelector("#"+prefix+"File");
    if(!input||input.disabled||input.files.length)throw Error();
    const data=new DataTransfer();data.items.add(file);
    root.querySelector("#"+prefix+"Upload").click();
    input.files=data.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
    tip.textContent="Proposal loaded. Review the statement and assumptions below. The statement hash must match before you can sign.";
  }catch{if(!signal.aborted)tip.textContent="Could not load this proposal. Return to the proposal and retry, or upload its exact package.";}
}
