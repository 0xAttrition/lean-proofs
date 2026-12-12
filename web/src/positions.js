// Existing owners can still claim and withdraw in My activity. The former farm browser,
// creation flow and stake actions are retired. Only the network pins decide what is read.
import * as F from "./farm.js";
import * as FV from "./farmverify.js";
import { isKey } from "./market.js";
import { farmClusters, nameOf } from "./farmpage.js";

function amount(n, decimals) {
  const text = n.toString().padStart(decimals + 1, "0");
  if (!decimals) return text;
  const frac = text.slice(-decimals).replace(/0+$/, "");
  return text.slice(0, -decimals) + (frac ? "." + frac : "");
}
function saved(network, wallet) {
  try {
    const addresses = JSON.parse(localStorage.getItem(`farm.positions.${network}.${wallet}`));
    return Array.isArray(addresses) ? addresses.filter(isKey).slice(-50) : [];
  } catch { return []; }
}

// A scan only supplies candidate addresses. Re-read the bytes and check the owner,
// position layout, program and related accounts before showing a claim action.
export async function readPositions({ read, pin, wallet, addresses }) {
  const keys = [...new Set(addresses.filter(isKey))], groups = new Map();
  for (let i = 0; i < keys.length; i += 80) {
    const chunk = keys.slice(i, i + 80);
    const accounts = await read(chunk);
    for (const [j, a] of accounts.entries()) {
      if (!a || !FV.programsOf(pin).includes(a.owner)) continue;
      const lib = a.owner === pin.program ? F : F.legacy;
      const record = lib.decodePosition(a.data);
      if (!record || record.owner !== wallet || (!record.amount && !record.rewards)) continue;
      if (!groups.has(record.farm)) groups.set(record.farm, []);
      groups.get(record.farm).push(chunk[j]);
    }
  }
  const entries = [];
  let missed = false;
  for (const [address, positions] of groups) {
    for (let i = 0; i < positions.length; i += 80) {
      try {
        const r = await FV.readFarm({ read, pin, wallet, address, positions: positions.slice(i, i + 80) });
        for (const pos of r.positions) entries.push({ r, pos });
      } catch { missed = true; }
    }
  }
  return { entries, missed };
}

export function positionPanel(x) {
  const { $, esc, short } = x, box = $("positions"), net = $("posNet"), result = $("posResults");
  let network = null, owner = null, revision = 0, busy = false;
  const clusters = () => farmClusters(x.pins, x.config());
  function sync() {
    if (owner === x.user() && !box.hidden) return;
    ++revision;
    owner = x.user();
    box.hidden = !owner || !clusters().length;
    box.open = false;
    result.replaceChildren();
    network = clusters()[0]?.cluster;
  }
  box.ontoggle = () => { if (box.open) load(); else ++revision; };
  net.onclick = e => {
    const tab = e.target.closest("button[data-network]");
    if (!tab || busy || !clusters().some(k => k.cluster === tab.dataset.network)) return;
    network = tab.dataset.network;
    load();
  };
  async function load(extra) {
    const id = ++revision, wallet = x.user(), cluster = network, config = clusters().find(k => k.cluster === cluster);
    const here = () => id === revision && x.active() && box.open && wallet === x.user();
    if (!wallet || !here() || !config) return;
    const label = c => c === "mainnet-beta" ? "Mainnet · real funds" : "Devnet · test tokens";
    net.innerHTML = clusters().map(k => `<button type="button" data-network="${esc(k.cluster)}" aria-pressed="${k.cluster === cluster}">${label(k.cluster)}</button>`).join("");
    result.innerHTML = '<p class="note">Checking wallet positions…</p>';
    const pin = FV.pinnedFarm(x.pins, cluster, x.config()), read = x.readerOn(cluster);
    const scan = await x.getJson(`/api/farms/positions?owner=${wallet}&cluster=${cluster}`).catch(() => null);
    if (!here()) return;
    const candidates = Array.isArray(scan?.positions) ? scan.positions.slice(0, 400).map(q => q?.address).filter(isKey) : [];
    const addresses = [...candidates, ...saved(cluster, wallet), ...(extra ? [extra] : [])];
    let entries = [], missed = false, clock = null;
    if (addresses.length) {
      try {
        [{ entries, missed }, clock] = await Promise.all([
          readPositions({ read, pin, addresses, wallet }), x.clockOn(cluster)().catch(() => null),
        ]);
      } catch { missed = true; }
    }
    if (!here()) return;
    const incomplete = missed || !Array.isArray(scan?.positions) || scan.error || candidates.length >= 200;
    const fmt = (mint, n) => amount(n, mint.decimals) + " " + nameOf(mint.address, cluster, config)[0];
    result.innerHTML = (incomplete ? '<p class="msg warn">Some positions may be missing. You can check a position address below.</p>' : "")
      + (!entries.length && !incomplete ? '<p class="note">No active positions found on this network.</p>' : "")
      + entries.map(({ r, pos }, i) => {
        const pending = clock ? r.lib.pending(r.f, pos.p, clock.slot) : null;
        return `<article data-index="${i}">
          <h3>${esc(fmt(r.stakeMint, pos.p.amount))} staked</h3>
          <p>Pending rewards · ${pending == null ? "Estimate unavailable" : esc(fmt(r.rewardMint, pending))}</p>
          <details class="legacy-accounts"><summary>Account details${r.superseded ? " · superseded program" : ""}</summary>
          <p class="note">Position <code>${esc(pos.address)}</code></p>
          <p class="note">Farm <code>${esc(r.address)}</code> · <a href="/p/${esc(r.program)}/${esc(cluster)}">Program ${esc(short(r.program))}</a></p>
          <p class="note">Stake mint <code>${esc(r.stakeMint.address)}</code></p>
          <p class="note">Reward mint <code>${esc(r.rewardMint.address)}</code></p></details>
          <div class="actions">
            <button type="button" class="smallbtn" data-action="claim">Claim</button>
            <button type="button" class="smallbtn" data-action="both">Claim and exit</button>
            <button type="button" class="linkbtn bad" data-action="exit">Exit without rewards</button>
          </div></article>`;
      }).join("")
      + `<form class="field"><label for="lookupPosition">Check a position address</label>
        <div class="topup"><input id="lookupPosition" autocomplete="off" spellcheck="false" maxlength="44" required><button type="submit">Check</button></div></form>
        <p role="status" class="note"></p>`;
    const status = result.querySelector('[role="status"]');
    if (extra && !entries.some(p => p.pos.address === extra)) status.textContent = "No active position for this wallet could be verified at that address.";
    result.querySelector("form").onsubmit = e => {
      e.preventDefault();
      if (busy) return;
      const k = $("lookupPosition").value.trim();
      if (isKey(k)) load(k);
      else status.textContent = "Enter a Solana position address.";
    };
    for (const button of result.querySelectorAll("[data-action]")) button.onclick = () => x.runButton(button, async () => {
      if (busy || !here()) return;
      busy = true;
      try {
        const { r, pos } = entries[Number(button.closest("article").dataset.index)];
        const claim = button.dataset.action !== "exit", exit = button.dataset.action !== "claim";
        const shown = { program: r.program, f: r.f, stakeMint: r.stakeMint.address, rewardMint: r.rewardMint.address };
        const title = button.textContent;
        const note = claim ? "Missing associated token accounts will be created at your expense." : "Exiting without a claim permanently forfeits all unclaimed rewards. Choose Claim and exit to collect both.";
        if (!await x.confirmTx(title, [["Network", label(cluster)], ["Wallet", wallet], ["Program", r.program],
          ["Farm", r.address], ["Position", pos.address], ["Stake", fmt(r.stakeMint, pos.p.amount)],
          ["Stake mint", r.stakeMint.address], ["Reward mint", r.rewardMint.address]], note) || !here()) return;
        const built = await FV.positionTx({ read, pin, wallet, address: r.address, position: pos.address, claim, exit, shown });
        const live = built.read.positions.find(q => q.address === pos.address);
        if (!here() || live?.p.amount !== pos.p.amount) { status.textContent = "Position changed. Refresh before continuing."; return; }
        await x.send(title, built.ixs, [], cluster);
        if (here()) await load(extra);
      } catch { if (here()) status.textContent = "Couldn’t confirm this action. Check the position again before retrying."; }
      finally { busy = false; }
    });
  }
  return { sync };
}
