// A release-scoped panel. The parent provides the pinned same-origin MCP
// client and the wallet's transaction decoder. No wallet provider is imported.
import { receiptMatches } from "./vaultClient.js";
import * as M from "./market.js";
import { FIRST } from "./firstVault.js";
import { vaultTerms } from "./vaultRelease.js";
import { checkArchive, checkPackage, isGzip, LIMITS, readTar } from "./pkg.js";

const MAX_FILE = 2 << 20;
const encoder = new TextEncoder();
const hex = bytes => M.hex(M.sha256(bytes));
const now = () => Math.floor(Date.now() / 1000);
const validSig = s => typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s) && M.b58decode(s).length === 64;
const unix = t => Number.isSafeInteger(t) && t > 0 && t < 8640000000000;
const instant = t => new Date(t * 1000).toLocaleString(undefined, {
  month:"short", day:"numeric", year:"numeric", hour:"numeric", minute:"2-digit", second:"2-digit", timeZoneName:"short"
});
const span = seconds => [Math.floor(seconds/3600),Math.floor(seconds%3600/60),seconds%60]
  .map((v,i) => v ? v+["h","m","s"][i] : "").filter(Boolean).join(" ");
const sol = n => {
  const raw = n.toString().padStart(10,"0");
  return (raw.slice(0,-9)+"."+raw.slice(-9)).replace(/\.?0+$/,"")+" SOL";
};
const gross = r => r?.token === "SOL" && r.decimals === 9 && /^\d{1,20}$/.test(r.gross_base_units) ? BigInt(r.gross_base_units) : null;
const labels = Object.freeze({
  committed:"Committed", waiting:"Waiting for checker", revealed:"Revealed", uploaded:"Uploaded", building:"Building",
  built:"Built", checking:"Checking", retrying:"Checker retry", accepted:"Accepted", rejected:"Rejected",
  lapsed:"Reveal expired", refused:"Refused", awarded:"Awarded", paid:"Paid"
});
const stamp = status => typeof status === "string" && Object.hasOwn(labels,status) ? labels[status] : "Pending";
const element = (tag, cls, ...children) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...children);
  return el;
};
const link = (href, title) => {
  const a = element("a","vp-link",title);
  a.href = href;
  if (href.startsWith("https:")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  return a;
};
const button = (text, name, cls="vp-btn") => {
  const b = element("button",cls,text);
  b.dataset.action = name;
  b.type = "button";
  return b;
};
const code = text => element("code","",text);
class Notice extends Error {}
function ensure(ok, message = "The pinned vault did not match. Refresh to check it again.") {
  if (!ok) throw new Notice(message);
}

async function bounded(stream, limit) {
  const reader = stream.getReader(), chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Notice("The file exceeds the size limit.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of chunks) { out.set(part,offset); offset += part.length; }
  return out;
}
async function inspect(file) {
  ensure(file.size <= MAX_FILE, "This form accepts up to 2 MiB. See the MCP guide for larger archives.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  ensure(isGzip(bytes), "Choose a gzip-compressed .tar.gz archive.");
  ensure(typeof DecompressionStream !== "undefined", "Use a browser with gzip decompression or the MCP guide.");
  try {
    const data = await bounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")), LIMITS.archive.unpacked);
    const files = checkArchive(readTar(data,LIMITS.archive));
    return { bytes, sha:hex(bytes), count:files.length, name:file.name };
  } catch {
    throw new Notice("Include Solution.lean at the root and only optional Lean files under Solution/. Check the gzip archive and its size.");
  }
}
function base64(bytes) {
  let raw = "";
  for (let n=0;n<bytes.length;n+=16384) raw += String.fromCharCode(...bytes.subarray(n,n+16384));
  return btoa(raw);
}
function save(root,bytes,name,type) {
  const url = URL.createObjectURL(new Blob([bytes],{type}));
  const a = element("a");
  a.href = url; a.download = name; a.hidden = true;
  root.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}

// Return synchronously so changing a page can invalidate a pending read or
// wallet prompt. Progress checks are user initiated. The clock only updates text.
export function mountVault(root, {release,wallet,connect,signAndSend,call}) {
  const stop = new AbortController();
  let disposed = false, busy = false, queued = false, timer;
  const panel = element("section","vp-panel");
  const directory = release?.directory;
  panel.setAttribute("aria-label",directory ? "Mainnet proof vault" : "AMM v2 proof vault");
  const state = element("strong","vp-state","Checking vault");
  const detail = !!root.closest("#bounty");
  const heading = element(detail ? "h1" : "h2","",directory ? "Program proof bounty" : "Prove the AMM v2 reserve check");
  const lead = directory
    ? element("p","vp-lead","Prove ",code("Bounty.Target")," for the sponsor’s statement. ",
        directory.buildHash ? "The package pins a specific program build." : "This statement does not pin the deployed bytes.")
    : element("p","vp-lead","The statement models how ",code("requireSolvent")," checks both vaults against reserves, LP fees and protocol fees, including overflow. It leaves the deployed bytecode unproven.");
  const summary = element("div","vp-stats");
  const download = button("Download statement","download","vp-btn vp-secondary");
  const actions = element("div","vp-links",download,link("/agents","MCP guide"));
  const view = link("/bounties/"+release.bounty,"View bounty");
  if (!detail) actions.append(view);
  const result = element("div","vp-outcome");
  result.hidden = true;
  const deadline = element("p","vp-timing");
  const targetCode = element("pre","vp-target");
  const target = element("details","vp-facts",element("summary","","Read Bounty.lean"),
    element("p","", "The statement is sponsor-supplied. Read any imported files in the download before working on it."),targetCode);
  const facts = element("details","vp-facts",element("summary","","Pinned statement and vault"));
  const header = element("div","vp-header",element("span","vp-kicker","Solana mainnet · Proof vault"),state);
  const title = element(detail ? "h2" : "h3","vp-title","Submit a proof");
  const progress = element("div","vp-progress");
  progress.setAttribute("aria-live","polite");
  const input = element("input","vp-file");
  input.type = "file"; input.accept = ".tar.gz,.tgz,application/gzip";
  input.setAttribute("aria-label","Solution archive up to 2 MiB");
  const chooseText = element("span");
  const choose = element("label","vp-pick",chooseText,input);
  const privacy = element("p","vp-note","Choose the original archive to start or resume. We look up its hash and your public wallet. The file stays here until you approve upload.");
  const archive = element("div","vp-archive");
  const viewer = element("div","vp-review");
  const consent = element("input");
  consent.type = "checkbox";
  const consentText = element("span");
  const approval = element("label","vp-consent",consent,consentText);
  const next = button("Connect wallet","next");
  const refreshButton = button("Refresh","refresh","vp-btn vp-secondary");
  const exportButton = button("Save receipt","receipt","vp-btn vp-secondary");
  const controls = element("div","vp-controls",next,refreshButton,exportButton);
  const steps = element("ol","vp-steps");
  for (const [label,hint] of [
    ["Prepare your proof","Compile in isolation without keys or network access. Put Solution.lean at the archive root."],
    ["Commit the hash","Your wallet signs a commitment. The file stays in your browser."],
    ["Reveal the archive","Approve upload to the off-site checker. Save its signed receipt and check the verdict."]
  ]) steps.append(element("li","",element("b","",label),element("p","",hint)));
  const note = element("p","vp-result");
  note.setAttribute("role","status"); note.setAttribute("aria-live","polite");
  const left = element("div","vp-overview",header,heading,lead,summary,deadline,result,actions,target,facts);
  const right = element("div","vp-work",title,progress,choose,privacy,archive,viewer,approval,controls,note,steps);
  panel.append(left,right);
  root.replaceChildren(panel);
  const live = () => !disposed && panel.isConnected && panel.parentElement === root;
  const dispose = () => {
    disposed = true; clearInterval(timer); stop.abort();
    panel.remove();
    file = terms = row = review = receipt = null;
  };
  const inert = {dispose,refresh:async () => {}};
  let terms = null, file = null, actor = null, row = null, review = null, receipt = null, outcome = null;
  let operation = "", pending = "", synced = false;
  const marker = new Map();
  let api, vault;
  try {
    vault = vaultTerms(release);
    ensure(vault &&
      M.isKey(release.checker) && M.isKey(release.receipt) && validSig(release.post));
    const base = new URL(release.api);
    ensure(base.protocol === "https:" && !base.username && !base.password && !base.search && !base.hash && base.pathname === "/");
    api = base.origin;
  } catch {
    panel.replaceChildren(element("p","vp-result","Mainnet vault pins are unavailable. No submission can be made."));
    return inert;
  }
  actions.append(link("/p/"+vault.programId+"/mainnet-beta","View program →"));
  if (vault.programId === FIRST.programId) actions.append(link("/amm-v2","AMM v2 evidence →"));
  if (directory) {
    lead.after(element("div","vp-source",element("span","","Program"),code(vault.programId),
      element("span","","Sponsor"),code(vault.sponsor)));
  }
  for (const [label,value] of [["Vault",release.bounty],["Proof target",vault.statementHash],
    ...(vault.buildHash ? [["Program build",vault.buildHash]] : []),
    ["Statement archive",vault.archiveSha256],["Environment",release.envHash],["Market",release.market],["Checker",release.checker]]) {
    facts.append(element("p","",element("b","",label),code(value)));
  }
  facts.append(link("https://explorer.solana.com/tx/"+release.post,"View posting transaction ↗"));
  const owner = () => wallet() || null;
  const check = () => {
    if (!live()) throw stop.signal.reason || new Error();
    ensure(owner() === actor,"Wallet changed. Refresh to resume.");
  };
  const ref = () => ({bounty:release.bounty,prover:actor,archive_sha256:file.sha});
  const commitment = () => M.hex(M.commitment(release.bounty,actor,file.sha));
  const key = () => "proof-vault/" + hex(encoder.encode([release.post,actor,file.sha].join("/")));
  const remembered = () => {
    try { return sessionStorage.getItem(key()) || marker.get(key()) || ""; }
    catch { return marker.get(key()) || ""; }
  };
  function remember(value) {
    pending = value;
    if (value) marker.set(key(),value); else marker.delete(key());
    try { if (value) sessionStorage.setItem(key(),value); else sessionStorage.removeItem(key()); } catch {}
  }
  function say(text,problem=false) {
    note.textContent = text;
    note.classList.toggle("vp-error",problem);
  }
  function guardResponse(r) {
    ensure(r?.cluster === "mainnet-beta" && r.bounty === release.bounty && r.market === release.market &&
      r.config === release.config && r.wallet === actor && r.instant_vault === release.bounty &&
      r.package_sha256 === vault.archiveSha256 && r.market_sha256 === FIRST.marketSha256 &&
      (!directory || (r.post_signature === release.post && r.sponsor === vault.sponsor && r.posted_stake_lamports === directory.stake)));
  }
  async function request(name,args) {
    check();
    const out = await call(name,args);
    check();
    guardResponse(out);
    return out;
  }
  function checkMatch(r) {
    ensure(r.archive_sha256 === file.sha && r.payee === actor && r.commitment === commitment(),
      "The wallet or file hash changed. Recheck the original archive.");
  }
  // A closed vault can also have been refunded. Show only the market index's
  // release for this exact posting. Nothing here authorizes a wallet action.
  async function readOutcome(b) {
    const response = await fetch(api+"/api/bounties/"+release.bounty,{
      redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",cache:"no-store",
      signal:AbortSignal.any([stop.signal,AbortSignal.timeout(8000)])
    });
    if (!response.ok) return null;
    const item = await response.json(), end = item?.closed;
    if (item?.address !== release.bounty || item.market !== release.market || item.env_hash !== release.envHash ||
        item.program_id !== vault.programId || item.statement_hash !== vault.statementHash || item.posted?.sig !== release.post ||
        (item.build_hash ?? null) !== vault.buildHash || item.kind !== "sol" || item.state !== "closed" ||
        item.superseded || !validSig(end?.sig) || !M.b58decode(end.sig).some(Boolean) || !unix(end.time)) return null;
    const tx = "https://explorer.solana.com/tx/"+end.sig;
    if (end.how === "refunded" || end.how === "cancelled") return {how:end.how,tx,time:end.time};
    if (end.how !== "released" || ![end.paid,end.fee].every(v => typeof v === "string" && /^\d{1,20}$/.test(v))) return null;
    const paid = BigInt(end.paid), fee = BigInt(end.fee), total = paid+fee;
    if (total !== gross(b.reward) || total < vault.gross || total / 20n !== fee) return null;
    const index = Number.isSafeInteger(item.award_index) && item.award_index >= 0 && item.award_index < 0xffffffff
      ? item.award_index : null;
    return {how:end.how,paid,fee,total,index,tx,time:end.time};
  }
  async function readTerms() {
    const b = await request("get_bounty",{bounty:release.bounty,...(actor ? {wallet:actor} : {})});
    ensure(b.statement_verified === true && b.checker === release.checker && b.program === vault.programId &&
      b.statement_hash === vault.statementHash && b.env_hash === release.envHash && b.environment === FIRST.environment &&
      (b.build_hash ?? null) === vault.buildHash && b.canonical === true && b.subject_cluster === "mainnet-beta" &&
      (!directory || b.expires_at === vault.expiry) &&
      Number.isSafeInteger(b.reveal_seconds) && b.reveal_seconds > 0);
    if (b.state === "open" && !b.practice_only) {
      ensure(b.accounts_verified === true && b.award_delay_seconds === 0 && b.preflight === "ok" &&
        unix(b.expires_at) && gross(b.reward) >= vault.gross);
    }
    outcome = b.state === "closed" && detail ? await readOutcome(b).catch(()=>null) : null;
    check();
    terms = b;
  }
  async function lookup() {
    synced = false;
    const s = await request("get_submission",ref());
    checkMatch(s);
    ensure(s.prover === actor && typeof s.found === "boolean");
    if (s.submission_enabled !== true) terms = {...terms,submission_enabled:false};
    if (s.found) {
      ensure(s.finalized === true && validSig(s.signature) && Number.isInteger(s.index) &&
        s.index >= 0 && s.index < 0xffffffff && unix(s.reveal_by));
      if (receipt && receipt.receipt.index !== s.index) receipt = null;
      row = s;
      remember("");
    } else {
      ensure(!row && !receipt, "The index is catching up. Check the same file again before taking any action.");
      pending = remembered();
    }
    synced = true;
  }
  const canPrepare = () => !!terms && terms.state === "open" && terms.submission_enabled === true &&
    terms.can_submit === true && !terms.practice_only && terms.accounts_verified === true && terms.expires_at > now();
  const canUpload = () => !receipt && row?.reveal_enabled === true && row.can_reveal === true &&
    !row.uploaded_at && row.reveal_by > now();

  function displayTerms() {
    const b = terms;
    if (directory) {
      // The statement title is supplied by a third party. Never render it as markup.
      heading.textContent = (typeof b?.title_untrusted === "string" &&
        b.title_untrusted.replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,140)) || "Program proof bounty";
    }
    const closed = b?.state === "closed", released = closed && outcome?.how === "released";
    panel.classList.toggle("vp-compact",closed && !detail);
    view.textContent = closed ? "View result →" : "View bounty";
    if (!directory) heading.textContent = closed ? "AMM v2 reserve check" : "Prove the AMM v2 reserve check";
    const expired = b && unix(b.expires_at) && b.expires_at <= now();
    const open = b?.state === "open" && !expired && !b.practice_only && b.accounts_verified === true;
    const paused = open && b.remote_checker_enabled === false;
    state.textContent = !b ? "Unverified" : paused ? "Commitments paused" : open ? "Open" : b.state === "awarded" ? "Awarded" :
      b.state === "open" && !expired ? "Unavailable" : "Closed";
    state.classList.toggle("vp-open",!!open && !paused);
    summary.replaceChildren();
    const total = closed ? (released ? outcome.total : null) : gross(b?.reward);
    summary.hidden = !total;
    if (total) {
      const fee = released ? outcome.fee : total / 20n;
      for (const [name,value] of [[released ? "Paid to winner" : "Winner",released ? outcome.paid : total-fee],["Gross",total],["5% fee",fee]]) {
        summary.append(element("div","",element("span","",name),element("b","",sol(value))));
      }
    }
    result.replaceChildren();
    result.hidden = !closed || !detail;
    if (!result.hidden) {
      if (!outcome) result.append("No settlement details available. Refresh to check again.");
      else {
        const action = released ? "Paid"+(outcome.index === null ? "" : " · submission #"+outcome.index)
          : outcome.how === "cancelled" ? "Cancelled" : "Refunded";
        result.append(element("b","",action),element("span","","Market index · "+instant(outcome.time)),
          link(outcome.tx,released ? "View release on Solana Explorer ↗" : "View transaction on Solana Explorer ↗"));
      }
    }
    deadline.textContent = !b || closed ? "" : (unix(b.expires_at) ?
      (expired ? "Closed " : open ? "Closes " : "Commit deadline ")+instant(b.expires_at)+". " : "") +
      "Reveal within "+span(b.reveal_seconds)+" of your commitment. The first qualifying proof in submission order wins.";
    download.disabled = !b;
    target.hidden = !b;
  }
  function render() {
    displayTerms();
    archive.replaceChildren();
    if (file) archive.append(element("bdi","",file.name),element("span","",file.count+" Lean "+(file.count===1?"file":"files")+" · SHA-256"),code(file.sha));
    archive.hidden = !file;
    chooseText.textContent = (file ? "Change archive" : "Choose archive")+" · .tar.gz · up to 2 MiB";
    input.disabled = !actor || !terms;
    choose.hidden = privacy.hidden = !actor || !terms;
    steps.hidden = !!actor || !terms || terms.state === "closed";
    viewer.replaceChildren();
    consent.checked = false;
    approval.hidden = true;
    exportButton.hidden = !receipt;
    refreshButton.textContent = file ? "Check status" : "Refresh";
    let text = "", label = "";
    operation = "";
    if (!terms) text = "Verify the vault before continuing.";
    else if (!actor) {
      text = terms.state === "closed" ? "Connect the wallet you used to check a previous submission." : "Connect a wallet to check eligibility or resume a submission.";
      operation = "connect"; label = "Connect wallet";
    } else if (!file) {
      text = canPrepare() ? "Your wallet will be the payee. The commitment costs a Solana network fee."
        : terms.reveal_enabled ? "New commitments are unavailable. Choose a file to resume a previous commitment."
        : "New commitments are unavailable. You can still check a previous submission.";
    } else if (!synced) {
      text = "Check the original archive against this wallet to continue.";
    } else if (row) {
      text = "Submission #"+row.index+" · "+(receipt && !row.uploaded_at ? "Receipt verified" : stamp(row.status));
      viewer.append(link("https://explorer.solana.com/tx/"+row.signature,"View commitment ↗"));
      if (row.verdict?.signed === true && row.verdict.checker === release.checker)
        viewer.append(element("p","","Signed verdict · "+stamp(row.verdict.result)));
      if (receipt) viewer.append(element("p","","Upload verified at "+instant(receipt.receipt.uploaded)+". The checker reports its verdict separately."));
      else if (canUpload()) {
        viewer.append(element("p","vp-deadline","Reveal by "+instant(row.reveal_by)));
        operation = "upload"; label = "Upload proof";
        consentText.textContent = "Upload this exact archive to the checker. I understand my proof and logs can become public.";
        approval.hidden = false;
      } else if (!row.uploaded_at) {
        viewer.append(element("p","",now() >= row.reveal_by ? "The reveal deadline has passed."
          : "Upload unavailable. Reveal deadline "+instant(row.reveal_by)+"."));
      }
    } else if (!canPrepare()) {
      text = "No commitment found. New submissions are unavailable for this wallet.";
    } else if (review) {
      text = "Review the commitment";
      viewer.append(element("p","","Expected index #"+review.expected_index+". You pay a network fee. The wallet signs a commitment to the file hash only."),
        element("p","","Payee ",code(actor)),element("p","","Commitment ",code(review.commitment)));
      operation = "sign"; label = "Sign in wallet";
    } else {
      text = pending ? "Waiting for confirmation. Check status before retrying." : "The file is ready. Review the hash before signing.";
      if (pending) {
        if (validSig(pending)) viewer.append(link("https://explorer.solana.com/tx/"+pending,"Check transaction ↗"));
        approval.hidden = false;
        consentText.textContent = "I checked my wallet and confirmed the previous transaction failed or expired.";
      }
      operation = "prepare"; label = pending ? "Review retry" : "Review commitment";
    }
    title.textContent = row ? (operation === "upload" ? "Reveal your proof" : "Submission status") : terms?.state === "closed" ? "Past submissions" : "Submit a proof";
    progress.textContent = text;
    viewer.hidden = !viewer.childElementCount;
    next.textContent = label;
    next.hidden = !operation;
    next.disabled = !approval.hidden || !operation;
    panel.dataset.phase = operation || "status";
  }

  async function refreshAll() {
    const address = owner();
    if (address !== actor) {
      actor = address;
      // Never associate an archive with a second wallet without another file pick.
      row = receipt = file = null;
      pending = "";
    }
    review = terms = null;
    synced = false;
    await readTerms();
    if (actor && file) await lookup();
  }

  async function prepare() {
    const retry = !!pending && consent.checked;
    await refreshAll();
    if (row) return;
    ensure(!pending || retry,"Confirm the previous transaction failed before retrying.");
    ensure(canPrepare(),"The vault no longer accepts this commitment.");
    const p = await request("prepare_submission",{...ref(),statement_hash:vault.statementHash,env_hash:release.envHash});
    checkMatch(p);
    ensure(p.payer === actor && p.statement_hash === vault.statementHash && p.env_hash === release.envHash &&
      p.signed === false && p.sent === false && p.simulation === "passed" && p.submission_enabled === true &&
      gross(p.reward) === gross(terms.reward) && p.expected_expiry === terms.expires_at && p.expected_expiry > now() &&
      Number.isInteger(p.expected_index) && p.expected_index >= 0 && p.expected_index < 0xffffffff);
    if (retry) remember("");
    review = p;
  }
  async function sign() {
    const p = review;
    review = null;
    await readTerms();
    await lookup();
    if (row) return;
    ensure(!pending && p && canPrepare() && p.expected_expiry === terms.expires_at &&
      gross(p.reward) === gross(terms.reward),"Refresh to check this commitment first.");
    remember("pending");
    let signature;
    try { signature = await signAndSend(p,stop.signal); }
    catch (error) {
      check();
      if (/queue changed\. Refresh before signing\./i.test(error?.message)) {
        remember("");
        synced = false;
        throw new Notice("The vault or queue changed before signing. Check status and review a new commitment.");
      }
      if (error?.code === 4001 || /\b(user rejected|declined|no transaction was sent)\b/i.test(error?.message)) {
        remember("");
        throw new Notice("Wallet request cancelled. Review the commitment to try again.");
      }
      throw new Notice("Confirmation is uncertain. Check the wallet and submission status before retrying.");
    }
    check();
    ensure(validSig(signature),"Check wallet activity before retrying.");
    remember(signature);
    await lookup();
  }
  async function upload() {
    const before = row;
    ensure(canUpload() && consent.checked,"Check the reveal window and approve the archive first.");
    await lookup();
    if (row.uploaded_at) return;
    ensure(canUpload() && row.signature === before.signature && row.index === before.index && row.reveal_by === before.reveal_by &&
      consent.checked && file.sha === hex(file.bytes),"The reveal changed. Recheck the original file.");
    synced = false;
    const r = await request("reveal_submission",{...ref(),archive_base64:base64(file.bytes)});
    checkMatch(r);
    ensure(r.index === row.index && r.reveal_by === row.reveal_by && receiptMatches(release,r,file.sha),
      "Could not verify the upload receipt. Check status before retrying.");
    receipt = {receipt:r.receipt,signature:r.signature,signer:r.signer};
    synced = true;
  }
  async function readStatement() {
    ensure(terms && terms.statement_verified);
    const response = await fetch(api+"/api/statements/"+vault.statementHash+"/package",{
      redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",cache:"no-store",
      signal:AbortSignal.any([stop.signal,AbortSignal.timeout(20000)])
    });
    check();
    ensure(response.ok && response.body,"Statement download unavailable. Try again.");
    const bytes = await bounded(response.body,LIMITS.package.gz);
    check();
    ensure(hex(bytes) === vault.archiveSha256,"The archive hash differs from the pinned statement. Download stopped.");
    const {unpacked:max,files} = LIMITS.package;
    const unpacked = await bounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")), max);
    const pkg = await checkPackage(readTar(unpacked,{max,files}));
    check();
    ensure(pkg.statementHash === vault.statementHash && pkg.buildHash === vault.buildHash &&
      pkg.meta.program === vault.programId && pkg.meta.env === FIRST.environment && pkg.meta.cluster === release.cluster,
      "The downloaded statement differs from the one committed on chain.");
    return {bytes,pkg};
  }
  async function previewStatement() {
    targetCode.textContent = "Checking the statement…";
    try {
      const {pkg} = await readStatement();
      const main = pkg.files.find(f => f.path === "Bounty.lean").data;
      targetCode.textContent = main.length <= 262144
        ? new TextDecoder().decode(main).replace(/[\u202a-\u202e\u2066-\u2069]/g,"\ufffd")
        : "Download the statement to read the full source.";
    } catch (e) {
      targetCode.textContent = "Close and reopen to retry.";
      throw e;
    }
  }
  async function downloadStatement() {
    const {bytes} = await readStatement();
    save(panel,bytes,directory ? "Statement-"+vault.statementHash.slice(0,12)+".tar.gz" : "RequireSolvent.tar.gz","application/gzip");
    say("The statement archive matches its pinned SHA-256. Compile only in isolation.");
  }
  const jobs = {
    refresh:refreshAll,
    connect:async () => { await connect(); if (live()) await refreshAll(); },
    download:downloadStatement, preview:previewStatement, prepare, sign, upload,
    file:async () => {
      const selected = input.files[0];
      input.value = "";
      row = receipt = review = file = null;
      synced = false; pending = "";
      const selectedProof = await inspect(selected);
      check();
      file = selectedProof;
      await refreshAll();
    },
    receipt:async () => {
      if (receipt) save(panel,JSON.stringify(receipt,null,2),"receipt-"+receipt.receipt.index+".json","application/json");
    },
  };
  const messages = {refresh:"Checking vault…",file:"Checking archive…",prepare:"Preparing commitment…",
    sign:"Waiting for your wallet…",upload:"Verifying and uploading…",download:"Checking statement bytes…"};
  async function run(name) {
    if (!live()) return;
    if (busy) { if (name === "refresh") queued = true; return; }
    if (actor !== owner() && name !== "refresh") name = "refresh";
    busy = true;
    panel.setAttribute("aria-busy","true");
    for (const control of panel.querySelectorAll("button,input")) control.disabled = true;
    say(messages[name] || "");
    try {
      await jobs[name]();
      if (live() && name !== "download") say("");
    } catch (error) {
      if (!live()) return;
      review = null;
      const race = /index changed|already committed|index race/i.test(error?.message);
      const message = error instanceof Notice ? error.message :
        race ? "The index changed. Check status before reviewing a new commitment." :
        name === "upload" ? "Upload or receipt verification failed. Check status before retrying." :
        name === "download" || name === "preview" ? "Could not check the statement archive. Retry the download." :
        "The check could not finish. Refresh to try again.";
      say(message,true);
      if (race) synced = false;
    } finally {
      busy = false;
      if (live()) {
        panel.removeAttribute("aria-busy");
        for (const control of panel.querySelectorAll("button,input")) control.disabled = false;
        render();
        if (queued || actor !== owner()) { queued = false; await run("refresh"); }
      }
    }
  }

  const refresh = () => run("refresh");
  next.onclick = () => { if (operation && !next.disabled) run(operation); };
  consent.onchange = () => { next.disabled = busy || !consent.checked; };
  input.onchange = () => { if (input.files.length) run("file"); };
  download.onclick = () => run("download");
  target.ontoggle = () => {
    if (!target.open) return;
    if (busy) { target.open = false; return; }
    run("preview");
  };
  refreshButton.onclick = refresh;
  exportButton.onclick = () => run("receipt");
  timer = setInterval(() => {
    if (!live()) { dispose(); return; }
    if (busy) return;
    if ((operation === "upload" && !canUpload()) ||
        (["sign","prepare"].includes(operation) && !canPrepare())) render();
    else if (terms?.state === "open" && unix(terms.expires_at) && terms.expires_at <= now() && state.textContent !== "Closed") displayTerms();
  },1000);
  render();
  refresh();
  return {dispose,refresh};
}
