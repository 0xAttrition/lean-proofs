// A percentage applies to the larger of the soft cap and gross deposits
// *before* the next deposit. Display amounts are never serialized as fixed caps.
import * as L from "./launch.js";

export const capRate = bps => (bps / 100).toFixed(2).replace(/0+$/, "").replace(/\.$/,"");
export const capTotal = L.walletCapAt;

export function walletPolicy(w, soft, supportsDynamic) {
  // Older venues have a single optional amount input. Their pre-v5 drafts
  // can restore as "off", but an amount typed into that input must take effect.
  const mode = w.capMode === "auto" ? supportsDynamic ? "dynamic" : "fixed" :
    w.capMode === "off" && w.venue !== 4 ? "fixed" : w.capMode;
  if (mode !== "dynamic") return {mode, limited:mode === "fixed" && !!w.walletCap.trim(), bps:0, preview:false};
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(w.walletCapPct.trim());
  const n = m && Number(m[1] + (m[2] || "").padEnd(2,"0"));
  const bps = n && n <= 10000 ? n : 0;
  return {mode, limited:true, bps, preview:!supportsDynamic, opening:bps && soft && soft < (1n << 64n) ? L.openingCap(soft,bps) : null};
}

export function walletLabel(pl, q, fmt) {
  const total = pl.walletCap ? fmt(pl.walletCap, pl.qd, pl.qd) + " " + q : "";
  if (pl.capPolicy.mode !== "dynamic") return total || (pl.limited ? "Check limit" : "No limit");
  return pl.walletCapBps ? capRate(pl.walletCapBps) + "% dynamic" + (total ? " · " + total + " at open" : "") : "Check rate";
}

export function walletEditor(w, pl, q, esc, fmt, pick) {
  const {mode, bps, preview} = pl.capPolicy;
  const active = mode === "dynamic";
  const choices = pl.native || active ? pick("data-wallet-mode", mode, [
    ["dynamic", pl.dynamicReady ? "Dynamic" : "Dynamic · preview"], ["fixed","Fixed"], ["off","No limit"]
  ]) : "";
  const range = bps && pl.walletCap && pl.hard && pl.hard < (1n << 64n) && pl.soft <= pl.hard ?
    `${fmt(pl.walletCap,pl.qd,pl.qd)} ${q} at open · ${fmt(L.openingCap(pl.hard,bps),pl.qd,pl.qd)} ${q} at the hard cap` : "Set the raise range and percentage to see limits.";
  return `<div class="nf-choices">
    ${choices ? `<b>Wallet limit</b>${choices}` : ""}
    ${mode === "off" && choices ? '<small class="hint">A single wallet can contribute any amount the sale accepts.</small>' :
    `<div class="wallet-cap-field">
      ${active ? `<div class="field"><label for="wWalletPct">Share per wallet, %</label>
        <input id="wWalletPct" inputmode="decimal" maxlength="6" value="${esc(w.walletCapPct)}" aria-describedby="wWalletNote"></div>` :
        `<div class="field"><label for="wWalletCap">Wallet limit · ${q} <small>Optional</small></label>
          <input id="wWalletCap" inputmode="decimal" maxlength="32" value="${esc(w.walletCap)}" placeholder="No limit" aria-describedby="wWalletNote"></div>`}
      <div id="wWalletNote">${active ? `<b>${range}</b>
        <span>Each wallet starts with a share of the soft cap. Once deposits exceed that, its limit grows with the amount raised before each new deposit. All deposits count before refunds.</span>
        ${preview ? "<span>Dynamic limits require the new Lean AMM v2 Fair Launch program.</span>" : ""}` :
        `<b>${pl.capReady ? "One limit per wallet" : "Wallet limit preview"}</b>
          <span>All deposits from a wallet count toward its limit before refunds. Leave blank for an uncapped sale.</span>`}
        ${pl.limited ? '<button type="button" class="linkbtn" id="wNoLimit">Remove limit</button>' : ""}
      </div>
    </div>`}
  </div>`;
}
