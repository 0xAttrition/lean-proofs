// The directory of programs (DESIGN.md §9): anyone lists a program's address; the backend reads three facts about it
// and keeps reading them: is it frozen (programdata.mjs), is the code on chain the build the proofs were checked
// against, and which properties the checker's signed records prove of it. From those, and nothing else, a tier.
// Listing runs no code: an address is read from the chain, never built.
//
// State (JSON lines, replayed by index.mjs):  { t: "prog", p }  a listing;  { t: "pfact", key, f }  the chain facts
// as last read;  { t: "progset", key, set }  the owner's hand on a row (hidden, or its texts);  { t: "pmint", key,
// mint, off }  a token mint someone named for a program.
//
// The threat model (§9.9): the listed project is taken to be a capable attacker who wants a top row for a program
// with a hidden drain. Nothing it supplies moves a tier: not its name, description or link, not a statement's title
// or README, not what a package calls itself. A tier is computed from accounts this backend read itself and from
// records the checker signed, and from nothing else.

import { readProgram, digest, digestsMatch, scanBuild, parseMint, WELL_KNOWN, RISKY_EXTENSIONS } from "./programdata.mjs";

export const CLUSTERS = ["mainnet-beta", "devnet"];
export const TIERS = ["pure", "frozen_partly", "proven_upgradeable", "listed"];
const BAD = /^(TRIVIAL|REFUTED)\b/;

// ------------------------------------------------------------------ texts a lister gives

/** A lister's text made fit to show: one line, no control, bidirectional or zero-width characters, cut to `max`. */
export function sanitise(s, max) {
  if (s == null) return null;
  const t = String(s).normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, " ").replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, max).join("") : null;
}
/** Words a listing may not carry: the directory states facts read from the chain and from signed records, and a
 * lister's text is shown beside them. */
const CLAIMS = /\b(audit(ed|s)?|risk[\s-]*free|guarante+(d|es?)?|safe(ty|st|r)?|secure[d]?|verified|official|certified|insured|endorsed|approved)\b/i;
/** { name, url, description } checked and cleaned, or throws a message for the visitor. */
export function listingTexts({ name, url, description }) {
  const out = { name: sanitise(name, 48), url: null, description: sanitise(description, 280) };
  for (const [k, v] of [["name", name], ["url", url], ["description", description]]) if (v != null && typeof v !== "string") throw new Error(`${k}: text, please`);
  // a name is shown beside an address: plain ASCII only, so that no look-alike letter passes for another name
  if (out.name && !/^[\x20-\x7e]+$/.test(out.name)) throw new Error("name: plain letters, digits and punctuation (ASCII), please");
  if ((name || "").length > 200 || (description || "").length > 2000 || (url || "").length > 200) throw new Error("too long: a name is at most 48 characters, a description 280, a link 200");
  for (const t of [out.name, out.description]) if (t && CLAIMS.test(t)) throw new Error("a name or description says what the program is; words such as audited, safe, guaranteed, verified or official are not taken here (the page shows what is proven)");
  if (url != null && url !== "") {
    let u; try { u = new URL(String(url).trim()); } catch { throw new Error("url: not a link"); }
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) throw new Error("url: an https link, please");
    out.url = u.href;
  }
  return out;
}

// ------------------------------------------------------------------ tiers (pure)

/** The tier of a program from its facts (§9.5). `frozen` as programdata.mjs gives it; `properties` each
 * { slot: one of `slots` or null, subject: "bytecode" | "source" | "model", flags: [..], build: "match" | "stale" | null,
 * adapter: the hash of a standard statement's instantiation, or null }; `slots` the standard's slot names. Evidence
 * only: nothing here looks at bounties, money, or anything a lister wrote.
 *   pure                frozen, and every slot proven of the bytecode that is on chain, all with one adapter
 *   frozen_partly       frozen, and at least one property proven
 *   proven_upgradeable  at least one property proven, and the code can still be replaced (or that is not known)
 *   listed              nothing proven that applies to the code on chain
 * A property counts when its preflight raised neither TRIVIAL nor REFUTED and, for a bytecode statement, the code on
 * chain is the build it was checked against. A property of a program's Lean source ("source": the standard's slot
 * applied to a source, not to the build) or of a model never fills a slot towards pure, whatever build its package
 * pins beside it: only a statement about the exact bytes on chain can. A source-level property that pins a build
 * counts (towards the lower tiers) only while that build is the code on chain. The five
 * slots must share one adapter: a project that proves custody of one vault and solvency of another has not shown
 * the standard of anything. Returns { tier, rank (1 best), slots: { name: "bytecode" | "source" | "model" | null },
 * adapter (pure: the one adapter's hash), adapters_differ, counts: { slots_bytecode, slots_source, slots, bytecode,
 * source, model, flagged, stale } }. */
export function tierOf({ frozen, properties = [] }, slots = []) {
  const counted = properties.filter((p) => propertyCounts(p));
  const level = Object.fromEntries(slots.map((s) => {
    const mine = counted.filter((p) => p.slot === s);
    return [s, mine.some((p) => p.subject === "bytecode") ? "bytecode" : mine.some((p) => p.subject === "source") ? "source" : mine.length ? "model" : null];
  }));
  const counts = {
    slots_bytecode: slots.filter((s) => level[s] === "bytecode").length, slots_source: slots.filter((s) => level[s] === "source").length, slots: slots.filter((s) => level[s]).length,
    bytecode: counted.filter((p) => p.subject === "bytecode").length, source: counted.filter((p) => p.subject === "source").length,
    model: counted.filter((p) => p.subject !== "bytecode" && p.subject !== "source").length,
    flagged: properties.filter((p) => (p.flags || []).some((f) => BAD.test(f))).length,
    stale: properties.filter((p) => (p.subject === "bytecode" && p.build !== "match") || (p.subject === "source" && p.build === "stale")).length,
  };
  const isFrozen = frozen === "frozen", all = slots.length > 0 && counts.slots_bytecode === slots.length;
  const std = counted.filter((p) => p.subject === "bytecode" && slots.includes(p.slot) && p.adapter);
  const adapter = all ? [...new Set(std.map((p) => p.adapter))].find((a) => slots.every((n) => std.some((p) => p.slot === n && p.adapter === a))) ?? null : null;
  const tier = isFrozen && all && adapter ? "pure"
    : isFrozen && counted.length ? "frozen_partly"
    : counted.length && frozen !== "closed" ? "proven_upgradeable" : "listed";
  return { tier, rank: TIERS.indexOf(tier) + 1, slots: level, adapter: tier === "pure" ? adapter : null, adapters_differ: all && !adapter, counts };
}
export const propertyCounts = (p) => !(p.flags || []).some((f) => BAD.test(f)) && (p.subject === "bytecode" ? p.build === "match" : p.subject === "source" ? p.build !== "stale" : true);

/** The order of rows (§9.5): by tier; within one, more standard slots proven of the bytecode, more slots at any
 * level, more bytecode properties, more source-level ones, more model-level ones, fewer flagged statements; and only then, to break ties,
 * the escrow of its open bounties (SOL, then $LEAN), the older listing, the address. */
export function compareRows(a, b) {
  const big = (x) => BigInt(x || 0);
  const k = (r) => [r.tier_rank, -r.counts.slots_bytecode, -r.counts.slots, -r.counts.bytecode, -(r.counts.source ?? 0), -r.counts.model, r.counts.flagged];
  const x = k(a), y = k(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  for (const t of ["sol", "lean"]) { const d = big(b.escrow?.[t]) - big(a.escrow?.[t]); if (d) return d > 0n ? 1 : -1; }
  return (a.listed_at ?? 0) - (b.listed_at ?? 0) || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
}

/** A build against the code on chain: "match" or "stale" (the chain runs other code than the proofs were checked
 * against: it was upgraded since, or never was that build); null when either side is not known. */
export const buildVerdict = (code, build) => (!code || !build ? null : digestsMatch(code, build) ? "match" : "stale");

// ------------------------------------------------------------------ the directory

/** ctx: { cluster (the market's), rpcs: { cluster: { call } }, record(entry), isKey, now(), standard: { id, title,
 * slots: { name: { title, text } } } | null, records(): the signed records, recordBy: Map, statements: Map,
 * bounties(): the bounty views, fileBytes(sha256) → Buffer | null, refreshMs, maxPrograms }; the standard may carry
 * `paths`: the package paths of its pinned files (they are the standard's, not a protocol's adapter), and
 * `superseded`: { id: { title, slots: { name: { title } } } }, the standards it replaced (their statements are
 * shown under their name and fill no slot) */
export function createDirectory(ctx) {
  const programs = new Map(), facts = new Map(), sets = new Map(), mints = new Map(); // key "cluster:address"
  // what a listed program depends on, read like the programs themselves and kept in memory only (read again after
  // a restart): the programs its build names ("program:cluster:address" → facts) and the mints named for it
  const aux = new Map();
  const keyOf = (cluster, address) => `${cluster}:${address}`;
  const slotNames = Object.keys(ctx.standard?.slots || {});
  const refreshMs = ctx.refreshMs ?? 600000, maxPrograms = ctx.maxPrograms ?? 2000;

  function apply(x) {
    if (x.t === "prog") programs.set(keyOf(x.p.cluster, x.p.address), x.p);
    else if (x.t === "pfact") facts.set(x.key, x.f);
    else if (x.t === "progset") sets.set(x.key, { ...sets.get(x.key), ...x.set });
    else if (x.t === "pmint") { const l = (mints.get(x.key) || []).filter((m) => m !== x.mint); mints.set(x.key, x.off ? l : [...l, x.mint]); }
    else return false;
    return true;
  }

  // ---- chain facts ----
  const stored = new Map(); // key → when its facts were last written to the log
  const material = (f) => JSON.stringify([f.program, f.loader, f.frozen, f.authority, f.last_deploy_slot, f.programdata, f.note, f.code]);
  /** Reads a program now and keeps the answer with the time and slot it was read at. The log gets a line when a
   * fact changed, and otherwise every six hours (so a restart shows a recent reading at once). */
  async function read(cluster, address, { dry = false } = {}) {
    const key = keyOf(cluster, address), rpc = ctx.rpcs[cluster], before = facts.get(key);
    if (!rpc) throw new Error(`no RPC for ${cluster}`);
    const slot = await rpc.call("getSlot", [{ commitment: "confirmed" }]).catch(() => null);
    // the code, whenever it is read, is searched for the addresses of well-known programs and of the listed ones
    const candidates = [...new Set([...Object.keys(WELL_KNOWN), ...[...programs.values()].filter((p) => p.cluster === cluster).map((p) => p.address)])].filter((a) => a !== address);
    const r = await readProgram(rpc.call, address, { known: before, onBytes: (b) => scanBuild(b, candidates) });
    const f = { ...r, scan: r.scan ?? before?.scan ?? null, read_at: ctx.now(), read_slot: slot };
    return dry ? f : keep(key, f);
  }
  function keep(key, f) {
    const before = facts.get(key), changed = !before || material(before) !== material(f);
    if (changed && before && before.code && f.code && before.code.sha256 !== f.code.sha256) f.code_changed_at = f.read_at;
    else if (before?.code_changed_at) f.code_changed_at = before.code_changed_at;
    if (changed || ctx.now() - (stored.get(key) ?? before?.read_at ?? 0) > 6 * 3600) { ctx.record({ t: "pfact", key, f }); stored.set(key, ctx.now()); }
    else facts.set(key, f);
    return f;
  }

  // one reading at a time, the stalest row first; a cluster whose node fails waits, doubling up to ten minutes
  const wait = Object.fromEntries(CLUSTERS.map((c) => [c, { until: 0, n: 0 }]));
  let busy = false;
  async function tick() {
    if (busy) return;
    const t = Date.now();
    let pick = null;
    const offer = (cluster, at, run) => { if (t >= wait[cluster].until && ctx.rpcs[cluster] && t - at >= refreshMs && (!pick || at < pick.at)) pick = { cluster, at, run }; };
    for (const p of programs.values()) {
      const key = keyOf(p.cluster, p.address), f = facts.get(key);
      offer(p.cluster, (f?.read_at ?? 0) * 1000, () => read(p.cluster, p.address));
      if (sets.get(key)?.hidden) continue;
      for (const a of f?.scan?.names || []) if (!programs.has(keyOf(p.cluster, a))) offer(p.cluster, (aux.get(`program:${p.cluster}:${a}`)?.read_at ?? 0) * 1000, () => readAux(p.cluster, a));
      for (const m of mints.get(key) || []) offer(p.cluster, (aux.get(`mint:${p.cluster}:${m}`)?.read_at ?? 0) * 1000, () => readMint(p.cluster, m));
    }
    if (!pick) return;
    busy = true;
    try { await pick.run(); wait[pick.cluster].n = 0; }
    catch (e) { const w = wait[pick.cluster]; w.until = Date.now() + Math.min(600000, 5000 * 2 ** w.n++); console.log(`programs: ${pick.cluster}: refresh unavailable`); }
    finally { busy = false; }
  }
  /** A program another one names: the frozen fact only (its code is not read). */
  async function readAux(cluster, address) {
    const r = await readProgram(ctx.rpcs[cluster].call, address, { code: false });
    aux.set(`program:${cluster}:${address}`, { program: r.program, loader: r.loader, frozen: r.frozen, authority: r.authority, last_deploy_slot: r.last_deploy_slot, note: r.note, read_at: ctx.now() });
    if (aux.size > 20000) aux.clear();
  }
  /** A token mint: who can make more of it, who can freeze holdings, its Token-2022 extensions; null if not a mint. */
  async function readMint(cluster, mint) {
    const v = (await ctx.rpcs[cluster].call("getAccountInfo", [mint, { encoding: "base64", commitment: "confirmed" }]))?.value;
    const m = v ? parseMint({ owner: v.owner, data: Buffer.from(v.data[0], "base64") }) : null;
    aux.set(`mint:${cluster}:${mint}`, { mint: m, read_at: ctx.now() });
    return m;
  }
  const start = (every = 3000) => setInterval(tick, every).unref();

  // ---- what the signed records prove of a program ----
  const parsed = new WeakMap();
  const textOf = (r) => { if (!parsed.has(r)) { let j = null; try { j = JSON.parse(r.text); } catch {} parsed.set(r, j || {}); } return parsed.get(r); };
  const builds = new Map(); // sha256 of a program.so → its digest (trailing zeros trimmed)
  function buildOf(st) {
    const f = st?.files?.find((x) => x.path === "program.so");
    if (!f) return null;
    if (!builds.has(f.sha256)) { const b = ctx.fileBytes(f.sha256); if (!b) return null; if (builds.size > 5000) builds.clear(); builds.set(f.sha256, digest(b)); }
    return builds.get(f.sha256);
  }

  /** Everything derived for one listed program. */
  function derive(p, allBounties) {
    const key = keyOf(p.cluster, p.address), f = facts.get(key) || null;
    // records are the market's cluster's: a program on the other cluster has none, whatever shares its address
    // A bounty is a program's when it names the program's address and its statement is for the program's cluster
    // (bounty.json's `cluster`, bound by the statement hash): the bounties run on the market's cluster and may be
    // about a program on the other one, whose build is then compared with that cluster's chain, read here.
    const clusterOf = (b) => ctx.statements.get(b.statement_hash)?.meta?.cluster || ctx.cluster;
    const bounties = allBounties.filter((b) => b.program_id === p.address && clusterOf(b) === p.cluster);
    const here = p.cluster === ctx.cluster || bounties.length > 0;
    const byAddr = new Map(bounties.map((b) => [b.address, b]));
    const properties = [], seen = new Set();
    if (here) for (const r of ctx.records()) {
      if (r.kind !== "check" || r.result !== "accepted" || !byAddr.has(r.bounty) || seen.has(r.statement_hash)) continue;
      const b = byAddr.get(r.bounty);
      if (b.statement_hash !== r.statement_hash) continue;
      const st = ctx.statements.get(r.statement_hash), pfr = st?.preflight ? ctx.recordBy.get(st.preflight) : null, pf = pfr ? textOf(pfr) : null;
      if (!st || !pf || pf.result !== "ok" || pf.statement_hash !== r.statement_hash) continue; // proven, of a statement with no ok preflight: not shown as a property
      seen.add(r.statement_hash);
      const flags = Array.isArray(pf.flags) ? pf.flags : [], build = buildOf(st);
      // a slot is the checker's tag, with the level it signed: what the slot is applied to (§9.4). "bytecode": the
      // pinned build; "source": a Lean source (the build a package pins beside it is compared with the chain and
      // proves nothing); "model". A tagged record without a level fills no slot.
      // The level is honoured for any tagged record, of the standard in force or of another (so that a source-level
      // statement of a superseded standard is never shown as bytecode); only the standard in force fills slots. A
      // statement of a standard this one superseded is named as such: a custom property, never a slot.
      const tagged = typeof pf.standard === "string" && ["bytecode", "source", "model"].includes(pf.level);
      const slot = ctx.standard && tagged && pf.standard === ctx.standard.id && slotNames.includes(pf.slot) ? pf.slot : null;
      const old = !slot && tagged && ctx.standard?.superseded?.[pf.standard]?.slots?.[pf.slot] ? ctx.standard.superseded[pf.standard] : null;
      const pinsBuild = !flags.includes("MODEL_LEVEL") && !!build;
      const subject = tagged ? (pf.level === "bytecode" && pinsBuild ? "bytecode" : pf.level === "source" ? "source" : "model") : pinsBuild && !st.directory ? "bytecode" : "model";
      const prop = { statement_hash: r.statement_hash, standard: slot ? ctx.standard.id : null, slot, title: slot ? ctx.standard.slots[slot].title : old ? `${pf.slot} ${old.slots[pf.slot].title} (${old.title})` : st.title || "A custom property",
        superseded: old ? { standard: pf.standard, slot: pf.slot, title: old.title } : null,
        sponsor_title: st.title || null, subject, flags: flags.filter((x) => x !== "MODEL_LEVEL"), record: r.hash, preflight: pfr.hash, bounty: r.bounty, index: r.index,
        build_hash: subject === "bytecode" || (subject === "source" && build) ? st.buildHash : null,
        build: subject === "bytecode" || (subject === "source" && build) ? buildVerdict(f?.code, build) ?? "stale" : null, proven_at: r.at ?? null,
        // the instantiation: its hash as the checker signed it (standard statements), and the files the sponsor wrote
        adapter: slot && typeof pf.adapter === "string" && /^[0-9a-f]{64}$/.test(pf.adapter) ? pf.adapter : null, files: statementFiles(st) };
      // a statement of a superseded standard stays in the record log and on the page, folded; it is no evidence
      // for the row (it counts for nothing: the standard in force replaced what it says)
      properties.push({ ...prop, counts: !old && propertyCounts(prop) });
    }
    // the builds statement packages pin for this program (proven or not), against the chain
    const pinned = new Map();
    for (const b of bounties) { const st = ctx.statements.get(b.statement_hash), d = buildOf(st); if (d && !pinned.has(st.buildHash)) pinned.set(st.buildHash, buildVerdict(f?.code, d)); }
    const proven = properties.filter((x) => x.subject === "bytecode" && !x.superseded);
    const build_match = proven.length ? (proven.every((x) => x.build === "match") ? "match" : "stale")
      : [...pinned.values()].includes("match") ? "match" : pinned.size ? "differs" : "none";
    const t = tierOf({ frozen: f?.program === false ? "unknown" : f?.frozen ?? "unknown", properties: properties.filter((x) => !x.superseded) }, slotNames);
    // what the code depends on from outside (§9.9): the programs its build names, the mints named for it
    const calls = (f?.scan?.names || []).map((a) => {
      const own = facts.get(keyOf(p.cluster, a)), x = own && programs.has(keyOf(p.cluster, a)) ? own : aux.get(`program:${p.cluster}:${a}`);
      return { address: a, known_as: WELL_KNOWN[a] ?? null, listed: programs.has(keyOf(p.cluster, a)), frozen: x ? (x.program === false ? "unknown" : x.frozen) : null, authority: x?.authority ?? null, read_at: x?.read_at ?? null };
    });
    const named = (mints.get(key) || []).map((m) => { const x = aux.get(`mint:${p.cluster}:${m}`); return { address: m, read_at: x?.read_at ?? null, ...(x?.mint ? { ...x.mint, risky_extensions: x.mint.extensions.filter((e) => RISKY_EXTENSIONS.includes(e)) } : { program: null }) }; });
    // red flags decided from the chain alone; they are shown on the row and do not move the tier (§9.9)
    const warnings = [];
    if (calls.some((c) => c.frozen === "upgradeable")) warnings.push("names_upgradeable_program");
    if (calls.some((c) => c.frozen === "unknown" || c.frozen === "closed")) warnings.push("names_program_of_unknown_state");
    if (t.adapters_differ) warnings.push("slots_with_different_adapters");
    const open = bounties.filter((b) => b.state === "open");
    // the vaults of each slot of the standard in force (§10): this program's open bounties whose statement the
    // checker's preflight tagged with the slot, the canonical one first, then the larger; a superseded market
    // program's bounties are left out (nothing new is funded there)
    const slot_vaults = Object.fromEntries(slotNames.map((n) => [n, []]));
    if (ctx.standard) for (const b of open) {
      if (b.superseded) continue;
      const st = ctx.statements.get(b.statement_hash), pfr = st?.preflight ? ctx.recordBy.get(st.preflight) : null, pf = pfr ? textOf(pfr) : null;
      if (!pf || pf.result !== "ok" || pf.standard !== ctx.standard.id || !slot_vaults[pf.slot]) continue;
      slot_vaults[pf.slot].push({ address: b.address, kind: b.kind, reward: b.reward, canonical: !!b.canonical, receipts: b.receipts ?? 0, expiry: b.expiry, refund_at: b.refund_at ?? null, statement_hash: b.statement_hash, level: pf.level ?? null });
    }
    for (const l of Object.values(slot_vaults)) l.sort((x, y) => (x.canonical !== y.canonical ? (x.canonical ? -1 : 1) : BigInt(y.reward || 0) > BigInt(x.reward || 0) ? 1 : -1));
    const sum = (kind) => open.filter((b) => b.kind === kind).reduce((n, b) => n + BigInt(b.reward || 0), 0n).toString();
    const s = sets.get(key) || {};
    const proofs = ctx.freeProofs && p.cluster===ctx.cluster ? ctx.freeProofs(p.address) : null;
    const extra = proofs && new Set(proofs.map(r=>r.statement_hash).filter(h=>!seen.has(h)));
    return {
      ...(proofs ? {free_count:extra.size,free_total:proofs.length,free_proofs:proofs} : {}),
      address: p.address, cluster: p.cluster, name: s.name !== undefined ? s.name : p.name, url: s.url !== undefined ? s.url : p.url, description: s.description !== undefined ? s.description : p.description,
      listed_at: p.listed_at, records_here: here,
      facts: f && { loader: f.loader, frozen: f.program === false ? "unknown" : f.frozen, authority: f.authority, last_deploy_slot: f.last_deploy_slot, programdata: f.programdata,
        note: f.program === false ? `no longer a program: ${f.note}` : f.note, code_sha256: f.code?.sha256 ?? null, code_length: f.code?.length ?? null, code_changed_at: f.code_changed_at ?? null, read_at: f.read_at, read_slot: f.read_slot },
      build_match, builds: [...pinned].map(([build_hash, verdict]) => ({ build_hash, verdict })),
      depends: f ? { cpi: f.scan ? f.scan.cpi : null, calls, mints: named } : null, warnings, adapter: t.adapter, adapters_differ: t.adapters_differ,
      tier: t.tier, tier_rank: t.rank, slots: Object.fromEntries(slotNames.map((n) => [n, t.slots[n] ? { level: t.slots[n], ...(({ statement_hash, record, bounty }) => ({ statement_hash, record, bounty }))(properties.find((x) => x.counts && x.slot === n && x.subject === t.slots[n])) } : null])),
      counts: { ...t.counts, properties: properties.filter((x) => !x.superseded).length, superseded: properties.filter((x) => x.superseded).length }, open_bounties: open.length, escrow: { sol: sum("sol"), lean: sum("lean") },
      properties, slot_vaults, bounties: bounties.map((b) => ({ address: b.address, state: b.state, kind: b.kind, reward: b.reward, title: b.statement?.title ?? null, subject: b.statement?.subject ?? null, expiry: b.expiry,
        canonical: !!b.canonical, receipts: b.receipts ?? 0, superseded: !!b.superseded })),
    };
  }

  /** A statement's Lean files that the sponsor wrote (the adapter and whatever else is not the standard's own or
   * generated), each with its text when it is small: shown in full on the program page. */
  function statementFiles(st) {
    const std = new Set(ctx.standard?.paths || []);
    return (st.files || []).filter((x) => x.path.endsWith(".lean") && !std.has(x.path) && x.path !== "Bounty/Built.lean").map((x) => {
      const b = x.size <= 64 << 10 ? ctx.fileBytes(x.sha256) : null;
      return { path: x.path, sha256: x.sha256, size: x.size, text: b ? b.toString("utf8") : null };
    });
  }

  const shown = () => [...programs.values()].filter((p) => !sets.get(keyOf(p.cluster, p.address))?.hidden);
  const meta = () => ({ cluster: ctx.cluster, clusters: CLUSTERS.filter((c) => ctx.rpcs[c]), standard: ctx.standard, read_every: Math.round(refreshMs / 1000) });
  function list() {
    const all = ctx.bounties();
    const rows = shown().map((p) => derive(p, all)).sort(compareRows).map(({ properties, bounties, free_proofs: _fp, slot_vaults: _v, builds: _b, depends: _d, ...row }) => row);
    return { programs: rows, ...meta() };
  }
  /** One program by address (and cluster, when it is listed on both). */
  function get(address, cluster = null) {
    const found = shown().filter((p) => p.address === address && (!cluster || p.cluster === cluster));
    if (!found.length) return null;
    found.sort((a, b) => CLUSTERS.indexOf(a.cluster) - CLUSTERS.indexOf(b.cluster));
    return { program: derive(found[0], ctx.bounties()), also: found.slice(1).map((p) => p.cluster), ...meta() };
  }

  /** A listing: the address must be an executable program on that cluster, read now. */
  async function post(body) {
    const refuse = (status, message) => Object.assign(new Error(message), { status, visitor: true });
    if (!body || typeof body !== "object" || Array.isArray(body)) throw refuse(400, "a JSON object: { address, cluster, name, url, description }");
    const { address, cluster } = body;
    if (!ctx.isKey(address)) throw refuse(400, "address: a program's base58 address");
    if (!CLUSTERS.includes(cluster) || !ctx.rpcs[cluster]) throw refuse(400, `cluster: ${CLUSTERS.filter((c) => ctx.rpcs[c]).join(" or ")}`);
    const key = keyOf(cluster, address);
    if (sets.get(key)?.hidden) throw refuse(403, "this address was taken off the directory");
    if (programs.has(key)) return { ...get(address, cluster), already: true };
    let texts; try { texts = listingTexts(body); } catch (e) { throw refuse(400, e.message); }
    if (programs.size >= maxPrograms) throw refuse(503, "the directory is full for now");
    let f; try { f = await read(cluster, address, { dry: true }); } catch { throw refuse(503, `the ${cluster} node did not answer: try again in a moment`); }
    if (!f.program) throw refuse(400, `not an executable program on ${cluster}: ${f.note}`);
    if (!programs.has(key)) { ctx.record({ t: "prog", p: { address, cluster, ...texts, listed_at: ctx.now() } }); keep(key, f); }
    return { ...get(address, cluster), already: false };
  }
  /** Names a token mint for a listed program (anyone may: the facts shown are the mint's own, read from the chain;
   * that the program uses this mint is the namer's word and is labelled so). At most eight per program. */
  async function addMint(address, body) {
    const refuse = (status, message) => Object.assign(new Error(message), { status, visitor: true });
    const { cluster, mint } = body || {}, key = keyOf(cluster, address);
    if (!programs.has(key) || sets.get(key)?.hidden) throw refuse(404, "not listed");
    if (!ctx.isKey(mint)) throw refuse(400, "mint: a token mint's base58 address");
    const have = mints.get(key) || [];
    if (have.includes(mint)) return { ...get(address, cluster), already: true };
    if (have.length >= 8) throw refuse(400, "eight mints are named for this program already");
    let m; try { m = await readMint(cluster, mint); } catch { throw refuse(503, `the ${cluster} node did not answer: try again in a moment`); }
    if (!m) { aux.delete(`mint:${cluster}:${mint}`); throw refuse(400, `not a token mint on ${cluster}`); }
    ctx.record({ t: "pmint", key, mint });
    return { ...get(address, cluster), already: false };
  }
  /** The owner's hand (internal route): hide or show a row, or replace its texts. */
  function set(body) {
    const { address, cluster } = body || {}, key = keyOf(cluster, address);
    if (!programs.has(key)) throw Object.assign(new Error("no such listing"), { status: 404, visitor: true });
    const change = {};
    if (typeof body.hidden === "boolean") change.hidden = body.hidden;
    for (const [k, max] of [["name", 48], ["description", 280]]) if (k in body) change[k] = sanitise(body[k], max);
    if ("url" in body) change.url = body.url ? listingTexts({ url: body.url }).url : null;
    if (ctx.isKey(body.remove_mint)) ctx.record({ t: "pmint", key, mint: body.remove_mint, off: true });
    ctx.record({ t: "progset", key, set: change });
    return { ok: true, ...change };
  }

  return { apply, list, get, post, addMint, set, read, tick, start, size: () => programs.size };
}
