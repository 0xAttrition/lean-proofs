import { directoryHome } from "./routes.js";
// Free publications are wallet messages only. Keep the record, program,
// uploader and exact compressed solution bound together across redirects.
import { ed25519 } from "@noble/curves/ed25519";
import * as M from "./market.js";
import { checkRecord } from "./verify.js";
import { LIMITS, checkPackage, checkArchive } from "./pkg.js";
import { FIRST } from "./firstVault.js";
import { directoryConfig } from "./vaultRelease.js";
import { validAddress, requireThat, SponsorError, makePackage, makeSolution, inspectStatement,
  proofAccounts, uploadHeaders, reviewRecord, verifyPreflight } from "./sponsor.js";
import { reader, storedArchive } from "./sponsorUI.js";
import { invariantCredit, showInvariantCredit } from "./invariantCredit.js";

const encode = s => new TextEncoder().encode(s);
const solutionLimits = {...LIMITS.archive,gz:2<<20};
const digest = bytes => M.hex(M.sha256(bytes));
const isHash = h => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const isAddress = a => validAddress(a) && a !== M.SYSTEM;
const clean = s => typeof s === "string" ? s.replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,240) : "";
const explain = e => e instanceof SponsorError ? e.message : "Could not complete the check. Please try again.";
const wait = ms => new Promise(ok=>setTimeout(ok,ms));
const path = p => "/proofs/"+p.id;
const programPath = address => "/p/"+address+"/mainnet-beta";
const title = p => clean(p.title).slice(0,120) || "Proof "+p.statement_hash.slice(0,10);
const scope = "This proves the stated Lean proposition under its assumptions. The model may differ from the deployed program.";
const final = state => state === "accepted" || state === "rejected";
const pending = {
  queued:"Waiting for a checker",
  building:"Building the proof",
  checking:"Checking the proof against the statement"
};

export function freeMessage(program,statement,archive) {
  requireThat(isAddress(program) && isHash(statement) && isHash(archive),"Invalid program, statement or solution.");
  return encode(`Lean Proofs (mainnet-beta)\nPublish this proof for free. No transaction or reward.\nprogram: ${program}\nstatement: ${statement}\narchive: ${archive}\n`);
}

export function proofId(program,statement,archive,prover) {
  requireThat(isAddress(prover),"Invalid proof author.");
  return digest(Uint8Array.from([...freeMessage(program,statement,archive),...encode(prover)]));
}

export function freeHeaders(program,statement,archive,prover,signature) {
  requireThat(isAddress(prover) && signature?.length === 64 &&
    ed25519.verify(signature,freeMessage(program,statement,archive),M.key(prover)),
    "Your wallet did not sign this proof. Verify the account and try again.");
  return {"Content-Type":"application/gzip","X-Wallet":prover,"X-Signature":M.b58encode(signature)};
}

export function assertEnabled(release,c) {
  requireThat(directoryConfig(release,c) && c.directory.free_version === 1 && c.directory.free_enabled === true,
    "Free submissions are paused. Keep a copy of your files and try again later.");
}

function identity(release,p,id) {
  requireThat(release.cluster === "mainnet-beta" && isHash(id) && p?.id === id &&
    p.env_hash === release.envHash && isHash(p.preflight_hash) && (p.build_hash === null || isHash(p.build_hash)) &&
    proofId(p.program,p.statement_hash,p.archive_sha256,p.prover) === id &&
    (final(p.state) || typeof p.state === "string" && Object.hasOwn(pending,p.state)),
    "This receipt does not match the requested proof.");
}

function statementOf(p) {
  return {statementHash:p.statement_hash,programId:p.program,buildHash:p.build_hash,envHash:p.env_hash};
}

// Never rely on the service's "signed" flag or an unsigned listing title.
export function verdict(release,p,chain,program,id) {
  identity(release,p,id);
  const v = p.verdict, error = "Could not verify the checker signature and proof details.";
  requireThat(final(p.state) && p.program === program && M.checkerAt(chain.config,chain.now) === release.checker &&
    typeof v?.record === "string" && digest(encode(v.record)) === v.hash,error);
  const {ok,record:r} = checkRecord({text:v.record,signature:v.signature,kind:"proof",cluster:release.cluster,
    statementHash:p.statement_hash,onchain:statementOf(p),...chain});
  requireThat(ok && r.v === 1 && r.market === release.market && r.config === release.config &&
    r.program === program && r.prover === p.prover && r.result === p.state && r.build_hash === (p.build_hash || "") &&
    r.archive_sha256 === p.archive_sha256 && r.preflight_hash === p.preflight_hash &&
    isHash(r.log_sha256) && (r.result !== "accepted" || isHash(r.export_sha256)),error);
  return r;
}

export function receipt(release,p,chain,id,status) {
  const record = verdict(release,p,chain,p.program,id);
  requireThat(status?.preflight?.hash === p.preflight_hash,"The statement check differs from this receipt.");
  const preflight = verifyPreflight(release,statementOf(p),status,chain);
  return {record,preflight};
}

function el(tag,cls="",text="") {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
}
function link(href,text,external=false) {
  const a = el("a","sb-link",text);
  a.href = href;
  if (external) { a.target="_blank"; a.rel="noopener noreferrer"; }
  return a;
}
function details(label,content) {
  const d = el("details");
  d.append(el("summary","",label),el("pre","src",content));
  return d;
}
function downloads(release,p) {
  return [link(release.api+"/api/statements/"+p.statement_hash+"/package","Statement ↓",true),
    link(release.api+"/api/proofs/"+p.id+"/archive","Solution ↓",true)];
}
async function fetchArchive(release,key,limits,signal,readFile,hash) {
  const response = await fetch(release.api+"/api/"+key,{redirect:"error",cache:"no-store",
    signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
  const blob = await storedArchive(response,limits.gz);
  requireThat(digest(new Uint8Array(await blob.arrayBuffer())) === hash,
    "The downloaded archive differs from the expected SHA-256.");
  return readFile(blob,limits);
}

export async function renderFreeProofs(root,release,read,program) {
  if (!root || !Array.isArray(program.free_proofs) || !program.free_proofs.length) return;
  root.className = "sec";
  const panel = el("div","card panel");
  const note = el("p","sb-note","Checking proof signatures against the mainnet checker…");
  panel.append(note);
  root.replaceChildren(el("h2","","Community proofs"),panel);
  let chain;
  try { chain = await proofAccounts(release,read); }
  catch { note.textContent = "The mainnet checker key is unavailable. Open a receipt to retry the check."; }
  if (!root.isConnected) return;
  if (chain) note.textContent = "Submitted titles describe Lean models. Review each statement and its assumptions before relying on it.";
  const seen = new Set();
  for (const p of program.free_proofs) {
    const row = el("article","fp-proof"), actions = el("div","sb-helper");
    try {
      if (seen.has(p?.id)) continue;
      requireThat(chain && p?.state === "accepted","Unverified proof.");
      verdict(release,p,chain,program.address,p.id);
      seen.add(p.id);
      const summary = el("p","sb-note");
      summary.append(el("span","chip model","Lean model"),"  Checker signature verified · Prover ",
        el("code","",p.prover.slice(0,6)+"…"+p.prover.slice(-5)));
      row.append(el("h3","",title(p)),summary);
      actions.append(link(path(p),"View and recheck →"),...downloads(release,p));
    } catch {
      row.append(el("p","sb-note bad","Could not verify this proof for this program."));
      if (isHash(p?.id)) actions.append(link(path(p),"Inspect receipt →"));
    }
    row.append(actions);
    panel.append(row);
  }
}

function preview(entries,name) {
  const files = entries.filter(e=>e.type==="file");
  const data = files.find(f=>f.path===name).data;
  const text = new TextDecoder().decode(data.subarray(0,32768)).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,"�");
  return [...files.map(e=>e.path+" · "+e.data.length+" bytes"),"",name,text,
    ...(data.length>32768 ? ["Preview truncated. Download the files to read the full source."] : [])].join("\n");
}

// Only load public files on request. Confirm the checker-bound manifest and
// compressed solution before displaying their source as inert, bounded text.
function inspectFiles(release,readFile,p,status,signal) {
  const wrap = el("div"), button = el("button","sb-link","Verify files and preview Lean"), result = el("div");
  button.type = "button";
  result.setAttribute("role","status");
  button.onclick = async ()=>{
    button.disabled = true;
    result.textContent = "Checking archive hashes…";
    try {
      const statement = await fetchArchive(release,"statements/"+p.statement_hash+"/package",
        LIMITS.package,signal,readFile,status.package_sha256);
      const pkg = await checkPackage(statement.entries);
      requireThat(pkg.statementHash === p.statement_hash && pkg.buildHash === p.build_hash &&
        pkg.meta.program === p.program && pkg.meta.cluster === release.cluster && pkg.meta.env === FIRST.environment,
        "The downloaded statement does not match the signed record.");
      const solution = await fetchArchive(release,"proofs/"+p.id+"/archive",solutionLimits,signal,readFile,p.archive_sha256);
      checkArchive(solution.entries);
      if (!wrap.isConnected) return;
      result.replaceChildren(el("p","sb-note","The statement manifest and solution archive match the signed hashes. Preview only. No code ran."),
        details("Bounty.lean",preview(pkg.files,"Bounty.lean")),details("Solution.lean",preview(solution.entries,"Solution.lean")));
    } catch(e) {
      result.replaceChildren(el("p","sb-note bad","Files unverified. "+explain(e)));
    } finally { button.disabled = false; }
  };
  wrap.append(button,result);
  return wrap;
}

function signedDetails(label,{hash,signature,record}) {
  return details(label,["SHA-256",hash,"Signature",signature,"Signed record",record].join("\n"));
}

function mountReceipt(root,release,ctx,id) {
  root.innerHTML = `<div class="fp-status">
    <a class="back" href="${directoryHome}">← Directory</a>
    <div class="vhead"><div><h1>Proof receipt</h1><p>Keep this link to follow your submission or recheck the signed result.</p></div></div>
    <div class="card panel">
      <div class="fp-sub"><b>Proof ID</b><code></code></div>
      <div class="fp-body"></div>
      <p class="sb-note" role="status"></p>
      <div class="sb-helper"><button type="button" class="sb-link">Check again</button>
        <a class="sb-link" href="/directory/submit">Submit another proof →</a></div>
    </div></div>`;
  root.querySelector("code").textContent = id;
  const body = root.querySelector(".fp-body"), note = root.querySelector("[role=status]"), button = root.querySelector("button");
  const controller = new AbortController(), {signal} = controller;
  const api = reader(release,signal);
  let timer;
  function describe(p) {
    const wrap = el("div","fp-sub");
    wrap.append("Program ",link(programPath(p.program),p.program),el("br"),"Prover ",el("code","",p.prover));
    return wrap;
  }
  async function update() {
    clearTimeout(timer);
    button.disabled = true;
    note.classList.remove("bad");
    note.textContent = "Reading proof status…";
    body.replaceChildren();
    try {
      const p = await api("proofs/"+id);
      identity(release,p,id);
      if (signal.aborted) return;
      if (!final(p.state)) {
        body.append(el("h2","",pending[p.state]),describe(p));
        note.textContent = "Checking off site. This page updates automatically. No wallet is needed.";
        timer = setTimeout(update,6500);
        return;
      }
      note.textContent = "Verifying the statement and proof signatures…";
      const [chain,status] = await Promise.all([proofAccounts(release,ctx.read),api("statements/"+p.statement_hash)]);
      const {record,preflight} = receipt(release,p,chain,id,status);
      if (signal.aborted) return;
      const accepted = record.result === "accepted";
      body.append(el("h2",accepted ? "good" : "bad",accepted ? "Proof accepted" : "Proof rejected"),
        el("h3","","Submitted title · "+title(p)),describe(p));
      if (accepted) {
        const actions = el("div","sb-helper");
        actions.append(...downloads(release,p),link(programPath(p.program),"View program →"));
        body.append(el("p","sb-note",scope),actions,inspectFiles(release,ctx.readFile,p,status,signal));
      } else body.append(el("p","sb-note",clean(record.reason) || "Review the checker record below."));
      if (preflight.kernel_print) body.append(details("Checked proposition",preflight.kernel_print));
      body.append(signedDetails("Statement check and signature",status.preflight),
        signedDetails("Proof verdict and signature",p.verdict));
      note.textContent = "Both signatures verified against the active checker. Rechecking here verifies the signed records without running Lean.";
    } catch (e) {
      if (signal.aborted) return;
      note.classList.add("bad");
      note.textContent = "No verified result. "+explain(e);
    } finally { button.disabled = false; }
  }
  button.onclick = update;
  update();
  return {refresh(){},dispose(){ clearTimeout(timer); controller.abort(); root.replaceChildren(); }};
}


function editor(key,name,description,placeholder) {
  const statement = key === "Statement";
  return `<div class="seg sb-switch" role="group" aria-label="${key} format">
    <button type="button" id="fp${key}Write" aria-pressed="true">Write in Lean</button>
    <button type="button" id="fp${key}Upload" aria-pressed="false">Upload archive</button>
  </div>
  <div id="fp${key}Inline">
    ${statement ? `<div class="field"><label for="fpTitle">Proof title</label>
            <input id="fpTitle" maxlength="120" placeholder="e.g. Daily withdrawal limit"></div>
      <div class="field"><label for="fpDescription">Context and assumptions <small>Optional</small></label>
        <textarea id="fpDescription" rows="2" maxlength="12000" placeholder="Which code does the model represent? Where can it differ?"></textarea></div>` : ""}
    <div class="field"><label for="fp${key}">${name}</label>
      <textarea class="fp-lean" id="fp${key}" rows="6" maxlength="1000000" spellcheck="false" autocapitalize="off"
        autocomplete="off" placeholder="${placeholder}"></textarea></div>
    <button type="button" class="sb-link" id="fp${key}Download">Save ${key.toLowerCase()}.tar.gz ↓</button>
  </div>
  <div id="fp${key}Files" hidden>
    <div class="field"><label for="fp${key}File">${key} (.tar.gz, up to ${(statement ? LIMITS.package : solutionLimits).gz >> 20} MiB)</label>
      <input type="file" id="fp${key}File" accept=".tar.gz,.tgz,application/gzip"></div>
    <p class="sb-note">${description}</p>
    ${statement ? '<details><summary>Example bounty.json</summary><pre class="src" id="fpManifest"></pre></details>' : ""}
    <p id="fp${key}Status" role="status" class="sb-note"></p>
    <details id="fp${key}Preview" hidden><summary>Review local files</summary><pre class="src"></pre></details>
  </div>`;
}

const markup = `<a class="back" href="${directoryHome}">← Directory</a>
  <div class="vhead"><div><h1>Submit a proof</h1>
    <p>Prove a property of any mainnet program in Lean. Publish it for free, with no bounty, SOL or transaction.</p></div>
  </div>
  <div class="sb-layout fp-layout">
    <div class="card">
      <fieldset id="fpEditor">
        <div class="sb-heading"><span>1</span><h2>Choose a program</h2></div>
        <div class="field"><label for="fpProgram">Mainnet program address</label>
          <input id="fpProgram" maxlength="44" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="Paste a Solana program ID"></div>
        <p class="sb-note">Open to everyone. <a id="fpProgramLink" class="sb-link" href="${directoryHome}">Find a program →</a></p>
        <hr>
        <div class="sb-heading"><span>2</span><h2>State the claim</h2></div>
        <p class="sb-note">Define <code>Bounty.Target</code> as a proposition. The checker uses <code>${FIRST.environment}</code>.</p>
        ${editor("Statement","Bounty.lean",
          "Put <code>Bounty.lean</code>, <code>README.md</code> and <code>bounty.json</code> at the root. Optional Lean files go in <code>Bounty/</code>. An optional <code>program.so</code> must match mainnet.",
          "-- Define your model here&#10;def Bounty.Target : Prop :=&#10;  -- State the property")}
        <hr>
        <div class="sb-heading"><span>3</span><h2>Provide the proof</h2></div>
        <p class="sb-note">Prove <code>Solution.target : Bounty.Target</code> using only the standard Lean axioms.</p>
        ${editor("Solution","Solution.lean",
          "Put <code>Solution.lean</code> at the root. Include only optional Lean files under <code>Solution/</code>.",
          "import Bounty&#10;&#10;theorem Solution.target : Bounty.Target := by&#10;  -- Write your proof")}
      </fieldset>
    </div>
    <aside class="card sb-prize">
      <div class="sb-heading"><h2>Publish to the Directory</h2></div>
      <p class="sb-note">Sign two messages with the same wallet. Checking happens off site. The result covers the Lean claim and may describe only a model.</p>
      <ol class="fp-steps">
        <li id="fpFirst"><span>1</span><div><b>Check the statement</b><p class="sb-note">The first message publishes the statement for review.</p></div></li>
        <li id="fpLast"><span>2</span><div><b>Submit the solution</b><p class="sb-note">The second message submits the proof. Accepted solutions become public.</p></div></li>
      </ol>
      <div class="fp-warning sb-note">Working on a <a href="/bounties" class="sb-link">paid bounty</a>? Submit there to compete. Publishing here reveals your solution to others and claims no reward.
        <div id="fpMatch"></div></div>
      <label class="sb-accept"><input type="checkbox" id="fpConsent">
        <span>I agree to publish my wallet address and all files in both archives. They contain no private information.</span></label>
      <div class="fp-check" id="fpCheck" hidden><b>Statement signature verified</b>
        <div id="fpProposer" class="sb-protocol" aria-live="polite" hidden></div>
        <details><summary>Checked target and hashes</summary><pre id="fpDetails" class="src"></pre></details></div>
      <p id="fpPause" role="status" class="sb-note warn" hidden></p>
      <p id="fpNotice" role="status" class="sb-note"></p>
      <button id="fpAction" class="go" type="button">Connect wallet</button>
      <div class="sb-receipt">
        <button id="fpEdit" type="button" class="sb-link" hidden>Edit files</button>
        <a id="fpTrack" class="sb-link" hidden>Track submission →</a>
      </div>
    </aside>
  </div>`;

export function mountFreeProof(root,release,ctx,id) {
  if (id) return mountReceipt(root,release,ctx,id);
  root.innerHTML = markup;
  const $ = name=>root.querySelector("#fp"+name);
  const field = name=>$(name).value.trim();
  const address = new URLSearchParams(location.search).get("program");
  if (isAddress(address)) $("Program").value = address;
  let owner = ctx.wallet(), active, selected, checked, uploaded = false;
  const initial = new AbortController();
  reader(release,initial.signal)("config").then(c=>assertEnabled(release,c)).catch(()=>{
    if (initial.signal.aborted || active) return;
    $("Pause").textContent = "Free submissions appear to be paused. Prepare your files here and save a copy. We’ll check again before signing.";
    $("Pause").hidden = false;
  });
  function notice(text,error=false) {
    $("Notice").textContent = text;
    $("Notice").classList.toggle("bad",error);
  }
  function display() {
    const program = field("Program"), valid = isAddress(program);
    $("ProgramLink").href = valid ? programPath(program) : directoryHome;
    $("ProgramLink").textContent = valid ? "View program →" : "Find a program →";
    $("Manifest").textContent = JSON.stringify({version:1,env:FIRST.environment,cluster:release.cluster,program:valid ? program : "PROGRAM_ID"},null,2);
    $("Editor").disabled = !!active || !!selected;
    $("Consent").disabled = !!active || !!selected;
    $("First").classList.toggle("good",!!checked);
    $("First").querySelector("span").textContent = checked ? "✓" : "1";
    $(checked ? "First" : "Last").removeAttribute("aria-current");
    $(checked ? "Last" : "First").setAttribute("aria-current","step");
    $("Check").hidden = !checked;
    $("Edit").hidden = !selected || !!active && !!checked;
    $("Action").disabled = !!active || !!(owner && !$("Consent").checked);
    $("Action").textContent = active ? (checked ? "Submitting proof…" : "Checking statement…") :
      !owner ? "Connect wallet" : checked ? "Sign and submit proof" : uploaded ? "Check statement again" : "Sign and check statement";
  }
  function edit() {
    active?.abort();
    active = selected = checked = null;
    $("Proposer").hidden = true;
    $("Proposer").replaceChildren();
    uploaded = false;
    $("Consent").checked = false;
    $("Track").hidden = true;
    $("Match").replaceChildren();
    notice("");
    display();
  }
  $("Edit").onclick = edit;
  $("Editor").oninput = edit;
  $("Consent").onchange = display;
  const inputs = {};
  for (const key of ["Statement","Solution"]) {
    const statement = key === "Statement", name = statement ? "Bounty.lean" : "Solution.lean";
    const file = $(key+"File"), previewBox = $(key+"Preview"), status = $(key+"Status");
    function format(upload) {
      $(key+"Inline").hidden = upload;
      $(key+"Files").hidden = !upload;
      $(key+"Write").setAttribute("aria-pressed",String(!upload));
      $(key+"Upload").setAttribute("aria-pressed",String(upload));
      edit();
    }
    $(key+"Write").onclick = ()=>format(false);
    $(key+"Upload").onclick = ()=>format(true);
    const create = ()=>statement ? makePackage(field("Program"),field("Title"),field("Description"),$(key).value) : makeSolution($(key).value);
    inputs[key] = ()=>{
      if (!$(key+"Inline").hidden) return create();
      requireThat(file.files[0],"Choose a "+key.toLowerCase()+" archive.");
      return file.files[0];
    };
    $(key+"Download").onclick = async ()=>{
      try {
        const blob = await create();
        const a = link(URL.createObjectURL(blob),"");
        a.download = key.toLowerCase()+".tar.gz";
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      } catch(e) { notice(explain(e),true); }
    };
    file.onchange = async ()=>{
      const chosen = file.files[0];
      const current = ()=>root.contains(file) && file.files[0] === chosen && !active && !selected;
      status.textContent = chosen ? "Reading local files…" : "";
      previewBox.hidden = true;
      if (!chosen) return;
      try {
        const {entries} = await ctx.readFile(chosen,statement ? LIMITS.package : solutionLimits);
        const pkg = statement ? await checkPackage(entries) : checkArchive(entries);
        if (!current()) return;
        if (statement) {
          requireThat(isAddress(pkg.meta.program) && pkg.meta.cluster === release.cluster && pkg.meta.env === FIRST.environment,
            "Use a mainnet program and the environment from the example in bounty.json.");
          if (!field("Program")) { $("Program").value = pkg.meta.program; $("Consent").checked = false; }
          display();
        }
        status.textContent = "Files ready for review. Nothing uploaded.";
        previewBox.querySelector("pre").textContent = (statement ? "Program "+pkg.meta.program+"\n" : "")+preview(entries,name);
        previewBox.hidden = false;
        previewBox.open = true;
      } catch(e) { if (current()) status.textContent = "Could not read this archive. "+clean(e.message); }
    };
  }

  async function proceed(signal) {
    const prover = owner, api = reader(release,signal);
    function current() {
      requireThat(!signal.aborted && root.isConnected && ctx.wallet() === prover && owner === prover,
        "The page or wallet changed. Review again.");
    }
    if (!selected) {
      notice("Checking both archives in your browser…");
      const s = await inspectStatement(release,field("Program"),await inputs.Statement(),ctx.readFile);
      const linked = new URLSearchParams(location.search).get("statement");
      requireThat(linked===null || linked===s.statement.statementHash,"These files differ from the linked proposal. Load the original statement.");
      current();
      const solutionFile = await inputs.Solution();
      try {
        s.solution = await ctx.readFile(solutionFile,solutionLimits);
        checkArchive(s.solution.entries);
      } catch(e) { throw new SponsorError("Solution archive: "+clean(e.message)); }
      current();
      selected = s;
      display();
    }
    const s = selected, {statementHash:hash,programId:program} = s.statement;
    notice("Confirming the mainnet program and checking for a paid bounty…");
    const [cfg,bounty] = await Promise.all([api("config"),api("bounties/"+s.vault)]);
    current();
    if (s.vault === release.bounty || hash === FIRST.statementHash || (bounty && !bounty.closed)) {
      $("Match").replaceChildren(link("/bounties/"+s.vault,"Open the matching bounty →"));
      throw new SponsorError("This statement belongs to a paid bounty. Submit there instead.");
    }
    assertEnabled(release,cfg);
    initial.abort();
    $("Pause").hidden = true;
    const chain = await proofAccounts(release,ctx.read,s);
    current();
    const signed = async msg=>{
      try { return await ctx.signMessage(msg); }
      catch(e) { throw new SponsorError(e instanceof SponsorError ? e.message : "The wallet did not sign. You can retry with the same files."); }
    };
    const preflight = async ()=>{
      const status = await api("statements/"+hash);
      if (!status.preflight) return null;
      const record = reviewRecord(release,s,prover,status,checked ? chain : await proofAccounts(release,ctx.read,s));
      // A prior upload may have different gzip headers. Compare its exact file manifest.
      if (status.package_sha256 !== s.archive.sha256 && status.package_sha256 !== s.previousArchive) {
        const stored = await fetchArchive(release,"statements/"+hash+"/package",LIMITS.package,signal,ctx.readFile,status.package_sha256);
        requireThat((await checkPackage(stored.entries)).statementHash === hash,
          "The published package differs from your files.");
        s.previousArchive = stored.sha256;
      }
      return {record,hash:status.preflight.hash,packageHash:status.package_sha256};
    };
    if (!checked) {
      if (!uploaded) {
        notice("Sign the first message to publish the statement. The solution stays in this browser for now.");
        const signature = await signed(M.uploadMessage(release.cluster,hash));
        current();
        const headers = uploadHeaders(release,hash,prover,signature);
        notice("Uploading your statement…");
        const reply = await api("statements",{method:"POST",headers,body:s.archive.bytes});
        current();
        requireThat(reply.statement_hash === hash,"The service returned a different statement hash.");
        uploaded = true;
      }
      notice("Waiting for the signed statement check. This can take a few minutes. Keep this page open.");
      for (let i=0;i<180;i++) {
        current();
        const result = await preflight();
        current();
        if (result) {
          checked = result;
          void invariantCredit(api,s.statement,result).then(credit=>{
            if (credit && !signal.aborted && root.isConnected && checked === result && ctx.wallet() === prover)
              showInvariantCredit($("Proposer"),credit,true);
          });
          const record = result.record;
          $("Details").textContent = ["Program",program,record.kernel_print || "Review the proposition in Bounty.lean.",...record.flags,
            "Statement SHA-256",hash,"Preflight SHA-256",result.hash,"Solution archive SHA-256",s.solution.sha256].join("\n");
          $("Check").querySelector("details").open = true;
          notice("Review the checked statement before signing the solution.");
          return;
        }
        await wait(5000);
      }
      throw new SponsorError("Still waiting. Check again with these files.");
    }
    const fresh = await preflight();
    current();
    requireThat(fresh?.hash === checked.hash && fresh.packageHash === checked.packageHash,
      "The signed statement changed. Edit your files and restart the check.");
    const archive = s.solution.sha256, id = proofId(program,hash,archive,prover);
    notice("Sign the second message to submit your proof for publication.");
    const signature = await signed(freeMessage(program,hash,archive));
    current();
    const headers = freeHeaders(program,hash,archive,prover,signature);
    notice("Uploading your solution…");
    $("Track").href = "/proofs/"+id;
    $("Track").hidden = false;
    const p = await api("proofs/"+hash,{method:"POST",headers,body:s.solution.bytes});
    current();
    identity(release,p,id);
    requireThat(p.preflight_hash === checked.hash && p.build_hash === s.statement.buildHash,
      "The proof does not reference the reviewed statement.");
    ctx.go(path(p));
  }
  $("Action").onclick = async ()=>{
    if (active) return;
    if (!owner) return ctx.connect();
    if (!$("Consent").checked) return;
    active = new AbortController();
    const {signal} = active;
    display();
    try { await proceed(signal); }
    catch(e) { if (!signal.aborted) notice(explain(e),true); }
    finally { if (!signal.aborted) { active=null; display(); } }
  };
  display();
  return {
    refresh() {
      const prior = owner;
      owner = ctx.wallet();
      if (prior && prior !== owner) edit();
      else display();
    },
    dispose() { initial.abort(); active?.abort(); root.replaceChildren(); }
  };
}
