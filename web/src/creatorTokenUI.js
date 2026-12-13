// Only public mint and extension choices belong in the wizard. Normalize
// each field explicitly, including drafts that came from an agent.
import { extensionProblems } from "./launchmint.js";

const max = (1n << 64n) - 1n;
const pct = n => (n / 100).toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
export function tokenForm(x = {}) {
  const fee = x.transferFee;
  return {
    freeze: !!x.freezeAuthority, freezeAuthority: x.freezeAuthority || "",
    delegate: !!x.permanentDelegate, permanentDelegate: x.permanentDelegate || "",
    hook: !!(x.transferHook || x.transferHookAuthority),
    transferHook: x.transferHook || "", transferHookAuthority: x.transferHookAuthority || "",
    tax: !!fee, rate: fee ? pct(fee.bps) : "", maximum: fee ? String(fee.maxFee) : "",
    authority: fee?.authority || "", withdrawAuthority: fee?.withdrawAuthority || "",
  };
}

export function tokenPlan(w, creating, configurable) {
  const f = w.tokenOptions;
  const extensions = {}, problems = [];
  if (creating) {
    if (f.freeze) extensions.freezeAuthority = f.freezeAuthority.trim();
    if (f.delegate) extensions.permanentDelegate = f.permanentDelegate.trim();
    if (f.hook) {
      const program = f.transferHook.trim(), authority = f.transferHookAuthority.trim();
      if (!program && !authority) problems.push("Enter a hook program or a hook update authority.");
      if (program) extensions.transferHook = program;
      if (authority) extensions.transferHookAuthority = authority;
    }
    if (f.tax) {
      const parsed = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(f.rate.trim());
      const bps = parsed && Number(parsed[1] + (parsed[2] || "").padEnd(2,"0"));
      const maxFee = /^\d{1,20}$/.test(f.maximum.trim()) ? BigInt(f.maximum.trim()) : null;
      if (bps == null || bps > 10000) problems.push("Enter a transfer tax from 0% to 100% with up to two decimal places.");
      if (maxFee == null || maxFee > max) problems.push("Enter a maximum tax in whole token base units.");
      if (!problems.length) extensions.transferFee = { bps, maxFee, authority:f.authority.trim() || null,
        withdrawAuthority:f.withdrawAuthority.trim() || null };
    }
    problems.push(...extensionProblems(extensions, w.tm.program));
  }
  const custom = w.customToken || w.mintMode === 2 || (creating && (f.freeze || f.delegate || f.hook || f.tax));
  if (w.mintMode === 1 && !w.handover) problems.push("Choose a protocol in step 3 or change the mint authority.");
  return { extensions, problems, custom, preview:custom && !configurable };
}

export const authorityLabel = (mode, holder) => mode === 2 ? `Retained by ${holder || "the current authority"} · more tokens can be issued` :
  mode === 1 ? "Held for the protocol until settlement" : "Revoked at announcement";

export function extensionRows(x, epoch) {
  if (!x) return [];
  const out = [];
  if (x.freezeAuthority) out.push(["Freeze authority",x.freezeAuthority]);
  if (x.permanentDelegate) out.push(["Permanent delegate",x.permanentDelegate]);
  if (x.transferHook || x.transferHookAuthority) out.push(["Transfer hook",x.transferHook || "No program currently set"],
    ["Hook update authority",x.transferHookAuthority || "None"]);
  const f = x.transferFee;
  if (f) {
    const terms = a => `${pct(a.bps)}% · up to ${a.maxFee} base units`;
    if (!f.newer) out.push(["Transfer tax",terms(f)]);
    else if (epoch == null) out.push(["Prior transfer tax",terms(f.older)],["Tax from epoch " + f.newer.epoch,terms(f.newer)]);
    else if (BigInt(epoch) < f.newer.epoch) out.push(["Transfer tax",terms(f.older)],["From epoch " + f.newer.epoch,terms(f.newer)]);
    else out.push(["Transfer tax",terms(f.newer)]);
    out.push(["Tax update authority",f.authority || "None"],["Withheld tax recipient authority",f.withdrawAuthority || "None"]);
  }
  return out;
}

export function tokenWarnings(x, mode) {
  const out = [];
  if (mode === 2) out.push("The mint authority can issue more tokens.");
  if (x?.freezeAuthority) out.push("The freeze authority can block transfers.");
  if (x?.permanentDelegate) out.push("The permanent delegate can move or burn tokens from any account, including the sale and pool vaults.");
  if (x?.transferHook || x?.transferHookAuthority) out.push("A hook can reject transfers, including settlement or claims.");
  if (x?.transferFee) out.push("Transfer taxes reduce deposits and claims. Future rates can differ.");
  return out.join(" ");
}

export function tokenDetails(rows, text, esc) {
  if (!rows.length && !text) return "";
  return `<div class="token-powers">
    ${text ? `<p class="msg warn">${esc(text)}</p>` : ""}
    ${rows.length ? `<div class="facts disclose">${rows.map(([k,v]) =>
      `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>` : ""}
  </div>`;
}

export function tokenEditor(w, plan, creating, esc) {
  const f = w.tokenOptions, x = plan.extensions;
  const choices = [[0, "Revoke"],[2,"Keep"],...(w.handover ? [[1,"To protocol"]] : [])];
  const edit = (k,label,type="address") => `<div class="field"><label for="tc-${k}">${label}</label>
    <input id="tc-${k}" data-tc-input="${k}" spellcheck="false" autocomplete="off" maxlength="${type === "address" ? 44 : 22}"
    ${type === "address" ? 'placeholder="Public address"' : `inputmode="${type}"`} value="${esc(f[k])}"></div>`;
  const toggle = (key,label,help) => `<label class="check"><input type="checkbox" id="tc-${key}" data-tc-toggle="${key}"${f[key] ? " checked" : ""}>
    <span><b>${label}</b> ${help}</span></label>`;
  return `<details class="wadv token-controls" id="tokenControls"${w.tokenOpen ? " open" : ""}>
    <summary>Mint authority &amp; extensions${plan.custom ? " · custom" : ""}</summary>
    <div class="nf-editor">
      <div class="nf-choices"><b>Mint authority at announcement</b>
        <div role="group" aria-label="Mint authority at announcement" class="lquick">${choices.map(([mode,label]) =>
          `<button type="button" data-mint-mode="${mode}" aria-pressed="${w.mintMode === mode}">${label}</button>`).join("")}</div>
        <small class="hint">${esc(authorityLabel(w.mintMode, creating ? "your wallet" : w.tok?.mint?.mintAuthority))}.${w.handover ? "" : " Enable a protocol handover in step 3 to pass it to a program."}</small>
      </div>
      ${creating ? `${toggle("freeze","Freeze authority","Allow an address to freeze token accounts.")}
        ${f.freeze ? edit("freezeAuthority","Freeze authority") : ""}
        <small class="hint">Permanent delegates, transfer taxes and hooks require Token-2022.</small>
        ${toggle("delegate","Permanent delegate","Allow an address to move or burn tokens in any account.")}
        ${f.delegate ? edit("permanentDelegate","Delegate") : ""}
        ${toggle("tax","Transfer tax","Withhold part of each transfer, up to a maximum.")}
        ${f.tax ? `<div class="frow">${edit("rate","Tax, %","decimal")}${edit("maximum","Maximum in base units","numeric")}</div>
          ${edit("authority","Tax update authority (optional)")}
          ${edit("withdrawAuthority","Tax withdrawal authority (optional)")}
          <small class="hint">Without a withdrawal authority the withheld tokens cannot be collected.</small>` : ""}
        ${toggle("hook","Transfer hook","Call a program on token transfers.")}
        ${f.hook ? edit("transferHook","Hook program") + edit("transferHookAuthority","Hook update authority (optional)") : ""}` :
        `<label class="check"><input type="checkbox" id="tc-preserve"${plan.custom ? " checked" : ""}${w.mintMode === 2 ? " disabled" : ""}>
          <span><b>Preserve existing controls</b> Keep any freeze authority and use the mint’s Token-2022 extensions. Keeping mint authority enables this mode.</span></label>`}
      ${plan.preview ? `<p class="msg warn">Custom token controls require a new Lean AMM v2 Fair Launch program. You can preview and save these settings now.</p>` : ""}
      ${creating && plan.custom ? tokenDetails(extensionRows(x), tokenWarnings(x,w.mintMode),esc) : ""}
    </div>
  </details>`;
}

export function wireTokenEditor(panel, w, change) {
  const host = panel.querySelector("#tokenControls");
  if (!host) return;
  host.ontoggle = () => { if (host.isConnected) w.tokenOpen = host.open; };
  for (const b of host.querySelectorAll("[data-mint-mode]")) b.onclick = () => {
    w.mintMode = Number(b.dataset.mintMode);
    change(true);
  };
  const preserve = host.querySelector("#tc-preserve");
  if (preserve) preserve.onchange = () => { w.customToken = preserve.checked; change(true); };
  for (const box of host.querySelectorAll("[data-tc-toggle]")) box.onchange = () => {
    w.tokenOptions[box.dataset.tcToggle] = box.checked;
    change(false);
  };
  for (const field of host.querySelectorAll("[data-tc-input]")) field.oninput = e => {
    w.tokenOptions[field.dataset.tcInput] = field.value;
    change(false,e.isComposing ? -1 : 350);
  };
}
