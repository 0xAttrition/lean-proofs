import { directoryHome } from "./routes.js";
import * as M from "./market.js";
import { LIMITS, checkPackage } from "./pkg.js";
import { FIRST } from "./firstVault.js";
import { invariantCredit, showInvariantCredit } from "./invariantCredit.js";
import { MINIMUM, RENT, reward, sol, validAddress, SponsorError, requireThat, makePackage, inspectPackage,
  assertPosting, sponsorAccounts, reviewRecord, fundingInstructions, uploadHeaders, sendSponsorTransaction, verifiedRefund } from "./sponsor.js";

const markup = `
  <a class="back" href="/bounties">← All bounties</a>
  <div class="vhead"><div><h1>Open a proof bounty</h1>
    <p>Name one claim about a Solana program. Anyone can compete to prove it in Lean.</p></div>
    <a class="sb-link" href="/agents">Work with an agent ↗</a>
  </div>
  <div class="sb-layout">
    <div class="card sb-edit">
      <fieldset id="sbEditor">
        <div class="sb-heading"><span>1</span><h2>Choose a mainnet program</h2></div>
        <div class="field"><label for="sbProgram">Program address</label>
          <input id="sbProgram" placeholder="Paste a Solana program ID" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="44">
        </div>
        <p class="sb-note">Sponsoring a bounty does not require ownership of the program. <a id="sbProgramLink" class="sb-link" href="${directoryHome}">Find a program →</a></p>
        <hr>
        <div class="sb-heading"><span>2</span><h2>Define the claim</h2></div>
        <p class="sb-note">The checker verifies the exact Lean proposition. A model can differ from the deployed code. Explain what’s covered and include the assumptions.</p>
        <div class="seg sb-switch" role="group" aria-label="Statement format">
          <button type="button" id="sbWrite" aria-pressed="true">Write in Lean</button>
          <button type="button" id="sbUpload" aria-pressed="false">Upload package</button>
        </div>
        <div id="sbInline">
          <div class="field"><label for="sbTitle">Bounty title</label>
            <input id="sbTitle" maxlength="120" autocomplete="off" placeholder="e.g. Prove withdrawals respect the daily limit"></div>
          <div class="field"><label for="sbDescription">Context and assumptions <small>Optional</small></label>
            <textarea rows="3" id="sbDescription" maxlength="12000" placeholder="Where is this rule implemented? What conditions matter?"></textarea></div>
          <div class="field"><label for="sbSource">Bounty.lean</label>
            <textarea id="sbSource" rows="6" spellcheck="false" autocapitalize="off" maxlength="1000000" autocomplete="off" placeholder="-- Define your model here&#10;def Bounty.Target : Prop :=&#10;  -- Write the proposition to prove"></textarea></div>
          <p class="sb-note">Your browser packages this as one source file with a README and a mainnet manifest. Leave the proof itself to the solver.</p>
          <div class="sb-helper">
            <button id="sbDownload" type="button" class="sb-link">Download package ↓</button>
            <button id="sbPrompt" type="button" class="sb-link">Copy writing prompt</button>
          </div>
        </div>
        <div id="sbFiles" hidden>
          <div class="field"><label for="sbFile">Statement package (.tar.gz, up to 5 MiB)</label>
            <input type="file" id="sbFile" accept=".tgz,.tar.gz,application/gzip"></div>
          <p id="sbLocalStatus" role="status" class="sb-note"></p>
          <details id="sbPreview" hidden><summary>Review files before publishing</summary>
            <pre class="src" id="sbContents"></pre>
          </details>
          <p class="sb-note">Include <code>Bounty.lean</code> defining <code>def Bounty.Target : Prop</code>, <code>README.md</code> and <code>bounty.json</code> at the archive root. Extra Lean files go under <code>Bounty/</code>.</p>
          <p class="sb-note">Optional <code>program.so</code> must match the deployed bytes. Including it alone does not prove the code implements the claim.</p>
          <details><summary>Example bounty.json</summary><pre class="src" id="sbManifest"></pre></details>
        </div>
        <label class="sb-accept"><input type="checkbox" id="sbConsent">
          <span>I reviewed the statement and agree to publish all package files. They contain no private information.</span></label>
      </fieldset>
      <div id="sbCheck" hidden>
        <h3>Statement check</h3><p class="sb-note" id="sbCheckSummary"></p>
        <div id="sbProposer" class="sb-protocol" aria-live="polite" hidden></div>
        <details><summary>Review the checked target and hashes</summary><pre class="src" id="sbDetails"></pre></details>
      </div>
      <button id="sbEdit" hidden class="sb-link" type="button">Edit statement</button>
    </div>
    <aside class="card sb-prize">
      <div class="sb-heading"><span>3</span><h2>Fund the reward</h2></div>
      <div class="field"><label for="sbAmount">Reward in SOL</label>
        <input id="sbAmount" inputmode="decimal" autocomplete="off" value="1" maxlength="21"></div>
      <div class="sb-presets">
        <button type="button">0.1</button><button type="button">0.5</button><button type="button">1</button><button type="button">5</button>
      </div>
      <p class="sb-note" id="sbMinimum">Minimum 0.1 SOL</p>
      <dl class="sb-bill">
        <div><dt>Winner receives</dt><dd id="sbNet"></dd></div>
        <div><dt>Protocol fee (5%)</dt><dd id="sbFee"></dd></div>
        <div><dt>Refundable rent</dt><dd id="sbRent"></dd></div>
        <div><dt>You deposit</dt><dd id="sbTotal"></dd></div>
      </dl>
      <p class="sb-note">Solana network fees are separate. If your wallet adds a priority fee, you’ll see it here before sending.</p>
      <details id="sbTerms">
        <summary>Deadline, payout and refunds</summary>
        <p>Proofs can be committed for 30 days. Eligible uploads are checked off-site by two kernels. The first valid commitment in on-chain order wins after earlier entries resolve.</p>
        <p>The checker can award and pay out immediately. The program relies on its signature. You cannot veto a payment.</p>
        <p>Cancel only before any submission or additional contributor. If there’s no award after the deadline and 7 days of grace, claim a refund. Rent returns when the vault closes.</p>
      </details>
      <p id="sbPaused" class="sb-note bad" role="status" hidden></p>
      <div id="sbNotice" class="sb-note" role="status" aria-live="polite"></div>
      <button class="go" id="sbAction" type="button">Connect wallet</button>
      <p class="sb-note" id="sbNext">First sign a message to publish the statement. A separate wallet approval funds the vault after preflight.</p>
      <div class="sb-receipt" id="sbReceipt" hidden></div>
    </aside>
  </div>`;

const cleanError = (e, fallback) => e instanceof SponsorError ? e.message : fallback;
const pause = ms => new Promise(r=>setTimeout(r,ms));
const ref = signature => "https://solscan.io/tx/"+signature;
const statusLink = (parent,href,title) => {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = title;
  a.className = "sb-link";
  if (href.startsWith("https:")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  parent.append(a);
};
export const reader = (release,signal) => async(path,options={}) => {
  const res = await fetch(release.api + "/api/" + path,
    {cache:"no-store",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),...options});
  if (path.startsWith("bounties/") && res.status === 404) return null;
  if (!res.ok) {
    const body = await res.json().catch(()=>null);
    throw new SponsorError(typeof body?.error==="string" ? body.error.slice(0,240) : "The mainnet proof service is unavailable. Try again.");
  }
  const data = await res.json();
  requireThat(data && typeof data==="object","The proof service returned an incomplete response.");
  return data;
};

export async function storedArchive(response,limit=LIMITS.package.gz) {
  const tooBig = "The stored package exceeds the upload limit.";
  requireThat(response.ok && response.body,"Could not confirm the stored package.");
  requireThat(Number(response.headers.get("Content-Length")) <= limit,tooBig);
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) return new Blob(chunks);
      bytes += value.byteLength;
      requireThat(bytes <= limit,tooBig);
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); }
}

export function mountSponsor(root,release,ctx) {
  root.innerHTML = markup;
  const $ = id => root.querySelector("#sb"+id);
  const field = name => $(name).value.trim();
  const addr = new URLSearchParams(location.search).get("program");
  const linked = new URLSearchParams(location.search).get("statement");
  if (validAddress(addr)) $("Program").value = addr;
  let upload = false, selected = null, checked = null, active = null, signature = null, owner = ctx.wallet();
  const presets = root.querySelectorAll(".sb-presets button");
  const initial = new AbortController();
  reader(release,initial.signal)("config").then(c=>assertPosting(release,c)).catch(()=>{
    if (initial.signal.aborted || active || selected) return;
    $("Paused").textContent = "New bounties appear to be paused. You can still prepare and download a statement. We’ll check again before asking for a signature.";
    $("Paused").hidden = false;
  });
  function notice(text,error=false) {
    $("Notice").textContent = text;
    $("Notice").classList.toggle("bad",error);
  }
  function display() {
    const total = reward(field("Amount")), fee = total && total / 20n, busy = !!active || !!signature;
    $("Net").textContent = total ? sol(total - fee) : "–";
    $("Fee").textContent = total ? sol(fee) : "–";
    $("Rent").textContent = sol(RENT);
    $("Total").textContent = total ? sol(total+RENT) : "–";
    $("Minimum").classList.toggle("bad",total === null);
    $("Amount").disabled = busy && !!checked;
    for (const btn of presets) {
      btn.disabled = $("Amount").disabled;
      btn.setAttribute("aria-pressed",String(btn.textContent===field("Amount")));
    }
    $("Editor").disabled = !!selected || busy;
    $("Edit").hidden = !selected || !!signature;
    $("Check").hidden = !checked;
    $("Next").hidden = !!signature;
    $("Action").hidden = !!signature;
    $("Action").disabled = busy || !!(owner && (!total || !$("Consent").checked));
    $("Action").textContent = busy ? (checked ? "Checking funding…" : "Checking statement…") :
      !owner ? "Connect wallet" : checked ? "Review and fund" : selected ? "Retry preflight" : linked ? "Check statement" : "Sign and check statement";
    $("Next").textContent = checked
      ? "Read the checked target before funding. You’ll review the final amounts before your wallet opens."
      : linked ? "We’ll check for your existing signature first. Funding always requires a separate wallet approval."
      : "First sign a message to publish the statement. A separate wallet approval funds the vault after preflight.";
    const program = field("Program");
    $("ProgramLink").href = validAddress(program) ? "/p/"+program+"/mainnet-beta" : directoryHome;
    $("ProgramLink").textContent = validAddress(program) ? "View in Directory →" : "Find a program →";
    $("Manifest").textContent = JSON.stringify({version:1,env:FIRST.environment,cluster:"mainnet-beta",program:validAddress(program)?program:"YOUR_PROGRAM_ID"},null,2);
  }
  function edit() {
    active?.abort();
    active = selected = checked = null;
    $("Proposer").hidden = true;
    $("Proposer").replaceChildren();
    $("Consent").checked = false;
    notice("");
    display();
  }
  function format(isFile) {
    upload = isFile;
    $("Write").setAttribute("aria-pressed",String(!isFile));
    $("Upload").setAttribute("aria-pressed",String(isFile));
    $("Inline").hidden = isFile;
    $("Files").hidden = !isFile;
    edit();
  }
  const create = () => makePackage(field("Program"),field("Title"),field("Description"),$("Source").value);
  $("Upload").onclick = () => format(true);
  $("Write").onclick = () => format(false);
  $("Edit").onclick = edit;
  $("Editor").oninput = e => {
    if (e.target !== $("Consent")) $("Consent").checked = false;
    display();
  };
  // The preview is local text only. On publish, re-read and bind the actual
  // selected file and program to the signed manifest.
  $("File").onchange = async () => {
    const file = $("File").files[0], preview = $("Preview"), status = $("LocalStatus");
    preview.hidden = true;
    $("Contents").textContent = "";
    status.textContent = file ? "Reading the package in your browser…" : "";
    if (!file) return;
    const current = () => root.contains(preview) && $("File").files[0] === file && upload && !selected && !active;
    try {
      const pkg = await checkPackage((await ctx.readFile(file,LIMITS.package)).entries);
      if (!current()) return;
      requireThat(validAddress(pkg.meta.program) && pkg.meta.cluster === release.cluster && pkg.meta.env === FIRST.environment,
        "This package must name a mainnet program and the environment in the example.");
      if (!field("Program")) $("Program").value = pkg.meta.program;
      const target = pkg.files.find(f=>f.path==="Bounty.lean").data;
      const limit = 32768;
      $("Contents").textContent = [
        "Program",pkg.meta.program,"Statement SHA-256",pkg.statementHash,
        "",...pkg.files.map(f=>f.path+" · "+f.data.length+" bytes"),
        "","Bounty.lean",new TextDecoder().decode(target.subarray(0,limit)),
        ...(target.length > limit ? ["Preview truncated. Review the full file locally."] : [])
      ].join("\n");
      status.textContent = pkg.files.length+" files ready to review. Nothing uploaded.";
      preview.hidden = false;
      preview.open = true;
      display();
    } catch(e) {
      if (current()) status.textContent = "Could not read this statement. "+String(e.message).slice(0,180);
    }
  };
  $("Amount").oninput = display;
  for (const btn of presets) btn.onclick = () => { $("Amount").value = btn.textContent; display(); };
  $("Prompt").onclick = async () => {
    const program = field("Program");
    try {
      await navigator.clipboard.writeText(`Help me define one meaningful proof bounty for Solana mainnet program ${validAddress(program) ? program : "[program ID]"}. Ask for the exact code and behavior first. Draft a standalone Bounty.lean defining def Bounty.Target : Prop for ${FIRST.environment}. State all assumptions, include edge cases, and explain any gap between the model and the deployed bytes. Avoid trivial, vacuous or impossible goals. No proof, code execution, wallets or uploads.`);
      notice("Prompt copied. Paste it into your agent and share the code you want to model.");
    } catch { notice("Copy is unavailable in this browser.",true); }
  };
  $("Download").onclick = async () => {
    try {
      const blob = await create();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "statement.tar.gz"; a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      notice("Saved a local copy. No files were uploaded.");
    } catch (e) { notice(cleanError(e,"Could not create an archive in this browser."),true); }
  };
  async function preflight(api,current,knownStatus,verifiedChain) {
    const s = selected, hash = s.statement.statementHash, path = "statements/"+hash;
    const status = knownStatus || await api(path);
    if (!status.preflight) return null;
    const chain = verifiedChain || await sponsorAccounts(release,ctx.read,s);
    const record = reviewRecord(release,s,owner,status,chain);
    if (status.package_sha256 !== s.archive.sha256 && status.package_sha256 !== s.previousArchive) {
      // Different gzip headers are fine only for an identical file manifest.
      const response = await fetch(release.api+"/api/"+path+"/package",{redirect:"error",signal:AbortSignal.timeout(25000)});
      const first = await inspectPackage(release,s.statement.programId,await storedArchive(response),ctx.readFile);
      requireThat(first.archive.sha256 === status.package_sha256 && first.statement.statementHash === hash,
        "The stored package differs from your local files.");
      if (current()) s.previousArchive = status.package_sha256;
    }
    return {record,hash:status.preflight.hash,packageHash:status.package_sha256};
  }
  async function proceed(signal) {
    const api = reader(release,signal), sponsor = owner;
    const current = () => !signal.aborted && root.isConnected && ctx.wallet()===sponsor && owner===sponsor;
    const checkCurrent = () => requireThat(current(),"The wallet or statement changed. Review again.");
    const available = async s => {
      const [config,existing] = await Promise.all([api("config"),api("bounties/"+s.vault)]);
      assertPosting(release,config);
      if (current()) { initial.abort(); $("Paused").hidden = true; }
      requireThat(!existing,"This statement already had a vault. Choose a new statement.");
    };
    if (!checked) {
      notice("Checking your files and reading the mainnet program…");
      const file = upload ? $("File").files[0] : await create();
      requireThat(file,"Choose a .tar.gz statement package.");
      const s = selected || await inspectPackage(release,field("Program"),file,ctx.readFile);
      requireThat(linked===null || linked===s.statement.statementHash,"These files differ from the linked proposal. Load the original statement.");
      const [,chain] = await Promise.all([available(s),sponsorAccounts(release,ctx.read,s)]);
      checkCurrent();
      await ctx.read.unused(s.vault);
      checkCurrent();
      selected = s;
      display();
      const hash = s.statement.statementHash;
      // Resume a published proposal only for its existing signer. Still
      // verify the files, signed record and fresh on-chain state before funding.
      const prior = linked ? await api("statements/"+hash) : null;
      checkCurrent();
      const resume = prior?.statement_hash===hash && Array.isArray(prior.signed_by) && prior.signed_by.includes(sponsor);
      if (!resume) {
        notice("Sign the message to publish the statement for checking. No SOL moves in this step.");
        const signed = await ctx.signMessage(M.uploadMessage(release.cluster,hash));
        checkCurrent();
        const headers = uploadHeaders(release,hash,sponsor,signed);
        notice("Publishing your statement to the proof checker…");
        const accepted = await api("statements",{method:"POST",headers,body:s.archive.bytes});
        requireThat(accepted.statement_hash === hash,"The checker returned a different statement hash.");
      }
      for (let i=0; i<180 && current(); i++) {
        const reuse = resume && !i && prior.preflight;
        notice(reuse ? "Verifying the published statement and checker signature…" :
          "The off-site checker is building your statement. This may take a few minutes. Keep this page open.");
        const result = reuse ? await preflight(api,current,prior,chain) : await preflight(api,current);
        checkCurrent();
        if (result) {
          checked = result;
          void invariantCredit(api,s.statement,result).then(credit=>{
            if (!credit || !current() || checked !== result) return;
            result.proposer = credit.author;
            showInvariantCredit($("Proposer"),credit);
          });
          const record = result.record, build = s.statement.buildHash, flags = record.flags || [];
          const scope = record.standard && record.level === "bytecode" && build
            ? "The checker recognized a bytecode property. Review the assumptions and which instructions it covers."
            : record.standard && record.level === "source"
              ? "The checker recognized a source property. It does not verify the compiled executable."
              : "This is a model claim. Proving it does not verify the deployed program.";
          $("CheckSummary").textContent = [scope,
            build && "The attached program bytes matched on mainnet.",
            flags.includes("NO_SANITY") && "No separate sanity checks were supplied.",
            !record.kernel_print && "Review the full proposition in Bounty.lean before funding."
          ].filter(Boolean).join(" ");
          $("Details").textContent = [record.kernel_print || "",...flags,"Statement SHA-256",hash,
            "Stored archive SHA-256",result.packageHash,"Preflight SHA-256",result.hash,
            ...(build ? ["Build SHA-256",build] : [])].join("\n");
          $("Check").querySelector("details").open = true;
          notice("Checker signature verified. Review the statement and deposit.");
          return;
        }
        await pause(5000);
      }
      throw new SponsorError("Still waiting for a signed preflight. Retry with the same package.");
    }
    const stake = reward(field("Amount")), s = selected;
    requireThat(stake >= MINIMUM,"Enter at least 0.1 SOL.");
    const fee = stake/20n;
    notice("");
    const confirm = await ctx.confirm("Open this mainnet bounty?",[
      ["Program",s.statement.programId],["Statement SHA-256",s.statement.statementHash],["Vault",s.vault],["Sponsor",sponsor],
      ...(checked.proposer ? [["Invariant author (no transfer)",checked.proposer]] : []),
      ["Winner",sol(stake-fee)],["Protocol fee",sol(fee)],["Refundable rent",sol(RENT)],["Deposit",sol(stake+RENT)+" + network fee"]
    ],"The first qualifying proof can be paid automatically. The checker’s signature authorizes payout without a veto period. Cancel only before a submission or contribution. If unawarded, refund after 30 days and 7 days of grace.");
    if (!confirm) return;
    checkCurrent();
    notice("Rechecking the vault, program and statement before opening your wallet…");
    const [result] = await Promise.all([preflight(api,current),available(s)]);
    checkCurrent();
    requireThat(result?.hash === checked.hash && result?.packageHash === checked.packageHash, "The verified record changed. Review it again.");
    notice("Checking the vault’s transaction history on two mainnet nodes…");
    await ctx.read.unused(s.vault);
    checkCurrent();
    const ixs = fundingInstructions(release,s,sponsor,stake);
    const reviewPriority = (priority,upperBound) => {
      const prefix=upperBound ? "Up to " : "";
      return ctx.confirm("Send with this priority fee?",[
        ["Vault",s.vault],["Sponsor",sponsor],["Winner",sol(stake-fee)],["Protocol fee",sol(fee)],
        ["Refundable rent",sol(RENT)],["Wallet priority fee",prefix+sol(priority)],
        ["Total",prefix+sol(stake+RENT+priority)+" + base network fee"]
      ],"The wallet added a Solana priority fee. The bounty deposit and 5% protocol fee are unchanged.",{signed:true});
    };
    await sendSponsorTransaction({sponsor,ixs,current,funding:true,reviewPriority,progress:notice,connection:ctx.connection(),
      simulators:ctx.read.simulators(),sign:ctx.signTransaction,pending(sig) {
      signature = sig;
      $("Receipt").hidden = false;
      statusLink($("Receipt"),ref(sig),"View transaction ↗");
      statusLink($("Receipt"),"/bounties/"+s.vault,"View bounty →");
      notice("Waiting for Solana to finalize the transaction. The vault appears after indexing.");
      display();
    }});
    for (let i=0;i<36 && current();i++) {
      await pause(3500);
      if (!current()) return;
      const status = await api("bounties/"+s.vault);
      if (status?.posted?.sig === signature && current()) {
        ctx.go("/bounties/"+s.vault);
        return;
      }
    }
  }
  $("Action").onclick = async () => {
    if (active || signature) return;
    if (!owner) return ctx.connect();
    if (!$("Consent").checked || !reward(field("Amount"))) return;
    active = new AbortController();
    const {signal} = active;
    display();
    try { await proceed(signal); }
    catch (e) {
      if (!signal.aborted) notice(signature ? "Check the transaction in the explorer before retrying. Submission status is uncertain." :
        cleanError(e,checked ? "Couldn’t recheck the statement and funding details. Nothing was sent. Review again in a moment." :
          "Couldn’t finish checking the statement. Retry with the same package."),true);
    } finally {
      if (!signal.aborted) { active=null; display(); }
    }
  };
  display();
  return {
    refresh() {
      if (owner !== ctx.wallet()) {
        const previous = owner;
        owner = ctx.wallet();
        if (previous && !signature) edit();
        display();
      }
    },
    dispose() { initial.abort(); active?.abort(); root.replaceChildren(); }
  };
}

export function sponsorControls(root,release,ctx) {
  if (!release.directory || release.directory.sponsor !== ctx.wallet()) return;
  const sponsor = ctx.wallet(), container = document.createElement("div");
  container.className = "card sb-owner";
  container.innerHTML = `<div><h3>Manage your bounty</h3><p class="sb-note" role="status">You can cancel before anyone submits or contributes. After the deadline and 7 days of grace you can reclaim an unawarded reward.</p></div>
    <button type="button" class="go ghost">Check refund options</button>`;
  root.append(container);
  const current = () => container.isConnected && ctx.wallet() === sponsor;
  const button = container.querySelector("button"), note = container.querySelector("p");
  button.onclick = async () => {
    button.disabled = true;
    let submitted = false;
    try {
      note.textContent = "Checking the vault on mainnet…";
      const built = await verifiedRefund(release,ctx.read,sponsor);
      const ask = built.cancel ? "Cancel bounty" : built.closes ? "Close vault and claim balance" : "Claim sponsor refund";
      if (!current()) return;
      note.textContent = "The vault is eligible. Review your refund before signing.";
      const confirmed = await ctx.confirm(ask+"?",[
        ["Vault",release.bounty],["Recipient",sponsor],[built.closes ? "Returned including rent" : "Returned now",sol(built.amount)]
      ],built.closes ? "This closes the vault. The same vault cannot be listed again. The network fee is separate."
        : "The vault keeps the rent and contributors’ funds. Return to claim rent once all outstanding receipts settle. The network fee is separate.");
      if (!confirmed || !current()) return;
      const next = await verifiedRefund(release,ctx.read,sponsor,built.cancel);
      requireThat(next.amount === built.amount && next.closes === built.closes, "The refund amount changed. Refresh before signing.");
      await sendSponsorTransaction({sponsor,current,ixs:next.ixs,connection:ctx.connection(),sign:ctx.signTransaction,pending(sig) {
        submitted = true;
        button.hidden = true;
        note.textContent = "Check finalization in the explorer before taking any further action. ";
        statusLink(note,ref(sig),"View transaction ↗");
      }});
    } catch (e) {
      if (!submitted) note.textContent = cleanError(e,"This vault may already be closed, have a submission or contributor, or still be in the grace period. Refresh to check again.");
    } finally { if (current() && !submitted) button.disabled = false; }
  };
}
