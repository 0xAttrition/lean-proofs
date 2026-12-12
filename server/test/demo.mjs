// A local demo of the whole app on the fixture chain, for screenshots and trying the page by hand: the backend on
// PORT (default 18500), seeded; a fake checker that answers new preflights; the built page (web/dist) on PORT+1,
// pointed at the backend. The fake chain applies the page's own Post and Submit transactions (signatures unchecked).
//   (cd web && npm run build) && node server/test/demo.mjs      then open http://127.0.0.1:18501
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { boot, seed, api, auth } from "./harness.mjs";
import { readTar, checkPackage } from "../../web/src/pkg.js";
import { createHash } from "node:crypto";
import { ENV_HASH, addr, newWorld, setProgram, setAccount, LOADER_V2 } from "./world.mjs";
import { startFakeRpc } from "./fake-rpc.mjs";
import { addFarm, tokenAccountBytes } from "./farmworld.mjs";
import { addLaunch, namedMint } from "./launchworld.mjs";
import * as M from "../../web/src/market.js";
import * as L from "../../web/src/launch.js";
import * as LV from "../../web/src/launchverify.js";
import * as site from "../../web/test/site.mjs";

const PORT = Number(process.env.PORT || 18500);
// the directory's other cluster: a second fake node with a "mainnet" AMM (upgradeable) and an old frozen program
const main = newWorld(), mainRpc = await startFakeRpc(main);
setProgram(main, addr("mainnet-amm"), { so: Buffer.from("the mainnet build of the AMM ".repeat(900)), authority: addr("mainnet-authority"), slot: 381_204_377 });
setProgram(main, addr("old-program"), { so: Buffer.from("an old program ".repeat(300)), loader: LOADER_V2 });
// the reference farm on both clusters: on "mainnet" a frozen farm program with one farm, lSOL (SPL Token, 9 decimals)
// staked for $LEAN (Token-2022 with its two metadata extensions, 6 decimals), and a second farm whose reward token
// is an unknown Token-2022 mint with a transfer fee and a freeze authority; on devnet one farm of two test tokens.
// The test wallet (prover-a) has a position in each.
export const FARMS = { main: addr("mainnet-farm-program"), lean: "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111", lsol: "LSoLDHpfdqaM4DSe76EX5Yj72ZT14UgLQFb7964QCib" };
setProgram(main, FARMS.main, { so: Buffer.from("the mainnet build of the reference farm ".repeat(400)), authority: null, slot: 381_500_000 });
const me = addr("prover-a");
FARMS.mainFarm = addFarm(main, { program: FARMS.main, name: "lsol-lean", stake: { mint: FARMS.lsol, decimals: 9 }, reward: { mint: FARMS.lean, decimals: 6, token2022: true, extensions: [[18, 64], [19, 120]] },
  rate: 2500, start: 299_900_000, end: 301_900_000, total: 7_000_000_000n, positions: [{ owner: me, amount: 7_000_000_000n }] }).farm;
FARMS.riskyFarm = addFarm(main, { program: FARMS.main, name: "risky", stake: { mint: FARMS.lsol, decimals: 9 }, reward: { mint: addr("some-2022-mint"), decimals: 2, token2022: true, extensions: [[1, 108], [19, 80]], freezeAuthority: addr("a-freezer"), mintAuthority: addr("a-minter") },
  rate: 40, start: 299_950_000, end: 300_400_000 }).farm;
const h = await boot({ port: PORT, quiet: true, farm: true, env: { MAINNET_RPC_URL: mainRpc.url, PROGRAMS_REFRESH: "20", PROGRAMS_TICK: "500", FARM_PROGRAM: addr("farm-program"), FARM_PROGRAM_MAINNET: FARMS.main, FARM_TOKEN2022: "mainnet-beta,devnet", FARM_PROGRAM_SUPERSEDED: addr("old-farm-program"),
  FARM_STAKE_MINT: addr("test-stake-mint"), FARM_REWARD_MINT: addr("test-reward-mint") } });
// devnet's earlier farm program (superseded), with one farm the wallet still has a position in
setProgram(h.w, addr("old-farm-program"), { so: Buffer.from("an earlier build of the reference farm ".repeat(300)), authority: null, slot: 299_500_000 });
FARMS.oldFarm = addFarm(h.w, { program: addr("old-farm-program"), name: "old", stake: { mint: addr("old-stake-mint"), decimals: 6 }, reward: { mint: addr("old-reward-mint"), decimals: 6 },
  rate: 10000, start: 299_800_000, end: 304_000_000, total: 250_000_000n, positions: [{ owner: me, amount: 250_000_000n }], legacy: true }).farm;
FARMS.devFarm = addFarm(h.w, { program: h.farmProgram, name: "dev", stake: { mint: addr("test-stake-mint"), decimals: 6, mintAuthority: addr("faucet") }, reward: { mint: addr("test-reward-mint"), decimals: 6 },
  rate: 10000, start: 299_990_000, end: 305_000_000, total: 400_000_000n, positions: [{ owner: me, amount: 400_000_000n }] }).farm;
Object.assign(h.w, { apply: true, market: h.market, configAddr: h.config });
// fair-presale launches (lean-launch): the three devnet builds and a mainnet one, frozen; on devnet a live launch, an
// upcoming one pinning an upgradeable protocol, an oversubscribed USDC one awaiting Finalize, a finalized one that
// handed its protocol (frozen, of the pinned bytes) the mint authority and the LP, one refunding; on "mainnet" an
// upcoming one. The test wallet has a receipt in four. A mint "Nova" whose whole supply it holds, for the wizard.
export const LAUNCH = { amm: addr("launch-amm"), cpmm: addr("launch-cpmm"), damm: addr("launch-damm"), main: addr("mainnet-launch-cpmm"), proto: addr("ember-rebase"), upgProto: addr("tide-protocol") };
const launchSo = (k) => Buffer.from(`the lean_launch_${k} build `.repeat(500)), pinOf = (k) => `{ program: "${LAUNCH[k]}", build: "${createHash("sha256").update(launchSo(k)).digest("hex")}", size: ${launchSo(k).length} }`;
for (const [k, w] of [["amm", h.w], ["cpmm", h.w], ["damm", h.w], ["main", main]]) setProgram(w, LAUNCH[k], { so: launchSo(k), authority: null, slot: 300_100_000 });
const protoSo = Buffer.from("an elastic-supply protocol in Lean ".repeat(200));
setProgram(h.w, LAUNCH.proto, { so: protoSo, authority: null, slot: 300_050_000 });
setProgram(h.w, LAUNCH.upgProto, { so: Buffer.from("a protocol still being written ".repeat(100)), authority: addr("tide-dev"), slot: 300_060_000 });
{
  const T = Math.floor(Date.now() / 1000), SOLU = 1_000_000_000n, USD = 1_000_000n, E6 = 1_000_000n;
  const table = (supply, team, proto = 0n, bps = 9500) => { const t = LV.solveTable(supply, (supply * team) / 1000n, (supply * proto) / 1000n, bps); return [{ kind: 1, amount: t.presale }, { kind: 2, amount: t.pool }, ...(t.team ? [{ kind: 3, amount: t.team }] : []), ...(t.protocol ? [{ kind: 4, amount: t.protocol }] : [])]; };
  const others = (n, each) => Array.from({ length: n }, (_, i) => ({ contributor: addr(`contributor-${i}`), amount: each }));
  const pd = (so) => createHash("sha256").update(Buffer.concat([so, Buffer.alloc(300)])).digest("hex");
  const dest = (seed, prog) => { const [, bump] = M.findProgramAddress([seed], prog); return { seed, destBump: bump, destination: LV.destination(seed, bump, prog) }; };
  LAUNCH.orbit = addLaunch(h.w, { program: LAUNCH.cpmm, name: "orbit", token: { name: "Orbit", symbol: "ORB", decimals: 6 }, receipts: [{ contributor: me, amount: 2_500_000_000n }, ...others(46, 2_826_086_956n)],
    l: { venue: LV.CPMM, announced: T - 3 * 86400, start: T - 86400, end: T + 2 * 86400 + 3600, deadline: T + 2 * 86400 + 4200, soft: 50n * SOLU, hard: 200n * SOLU, raised: 132_500_000_000n, poolBps: 9500, table: table(1_000_000_000n * E6, 50n) } }).launch;
  const tSeed = new TextEncoder().encode("tide"), tide = dest(tSeed, LAUNCH.upgProto);
  LAUNCH.tide = addLaunch(h.w, { program: LAUNCH.amm, name: "tidepool", token: { name: "Tidepool", symbol: "TIDE", decimals: 9 },
    l: { venue: LV.AMM, announced: T - 3600, start: T + 20 * 3600, end: T + 4 * 86400, deadline: T + 4 * 86400 + 600, soft: 20n * SOLU, hard: 80n * SOLU, raised: 0n, poolBps: 8000, mintMode: 1, lpToProtocol: true, table: table(21_000_000n * SOLU, 0n, 100n, 8000),
      protocol: { program: LAUNCH.upgProto, hash: "ab".repeat(32), ...tide } } }).launch;
  LAUNCH.kelp = addLaunch(h.w, { program: LAUNCH.damm, name: "kelp", token: { name: "Kelp", symbol: "KELP", decimals: 6 }, usdc: L.NETS.devnet.usdc, receipts: [{ contributor: me, amount: 2000n * USD }, ...others(311, 443_729_903n)],
    l: { venue: LV.DAMM, announced: T - 5 * 86400, start: T - 3 * 86400, end: T - 120, deadline: T + 480, soft: 25_000n * USD, hard: 100_000n * USD, raised: 140_000n * USD, poolBps: 9500, table: table(100_000_000n * E6, 80n) } }).launch;
  const eSeed = new TextEncoder().encode("treasury"), ember = dest(eSeed, LAUNCH.proto);
  LAUNCH.ember = addLaunch(h.w, { program: LAUNCH.cpmm, name: "ember", token: { name: "Ember", symbol: "EMBR", decimals: 6 }, receipts: [{ contributor: me, amount: 6n * SOLU }, ...others(20, 10n * SOLU)],
    l: { venue: LV.CPMM, state: L.FINALIZED, announced: T - 40 * 86400, start: T - 38 * 86400, end: T - 31 * 86400, deadline: T - 31 * 86400 + 600, soft: 100n * SOLU, hard: 300n * SOLU, raised: 360n * SOLU, used: 300n * SOLU, opened: T - 30 * 86400,
      claimed: 150_000_000n * E6, teamClaimed: 3_000_000n * E6, paidBack: 30n * SOLU, open: 21, pool: addr("ember-pool"), lpDone: 1, lpKey: addr("ember-lp"), poolBps: 7000, mintMode: 1, lpToProtocol: true, team: addr("ember-team"), table: table(1_000_000_000n * E6, 80n, 200n, 7000),
      protocol: { program: LAUNCH.proto, hash: pd(protoSo), ...ember } } }).launch;
  LAUNCH.drift = addLaunch(h.w, { program: LAUNCH.amm, name: "driftwood", token: { name: "Driftwood", symbol: "DRFT", decimals: 6, spl: true }, receipts: [{ contributor: me, amount: 1_200_000_000n }, ...others(8, 1_387_500_000n)],
    l: { venue: LV.AMM, announced: T - 9 * 86400, start: T - 8 * 86400, end: T - 2 * 86400, deadline: T - 2 * 86400 + 600, soft: 40n * SOLU, hard: 120n * SOLU, raised: 12_300_000_000n, poolBps: 9500, table: table(10_000_000n * E6, 0n) } }).launch;
  LAUNCH.lumen = addLaunch(main, { program: LAUNCH.main, name: "lumen", net: L.NETS.mainnet, token: { name: "Lumen", symbol: "LUMEN", decimals: 6 },
    l: { venue: LV.CPMM, announced: T - 1800, start: T + 2 * 86400, end: T + 5 * 86400, deadline: T + 7 * 86400, soft: 500n * SOLU, hard: 2000n * SOLU, raised: 0n, poolBps: 9500, table: table(1_000_000_000n * E6, 100n) } }).launch;
  // a live launch handing a protocol the LP and the mint authority; a tiny one awaiting Finalize whose fee cuts fall
  // below the rent of an empty account (the devnet fee accounts are empty on this fake chain)
  // Existing receipt below the minimum: the estimate should show a refund while the sale is still open.
  LAUNCH.mosaic = addLaunch(h.w, { program: LAUNCH.cpmm, name: "mosaic", token: { name: "Mosaic", symbol: "MOS", decimals: 6 }, receipts: [{ contributor: me, amount: SOLU }],
    l: { venue: LV.CPMM, announced: T - 3 * 86400, start: T - 3600, end: T + 86400, deadline: T + 87000, soft: 20n * SOLU, hard: 40n * SOLU, raised: 12n * SOLU, poolBps: 7500, mintMode: 1, lpToProtocol: true, table: table(100_000_000n * E6, 0n, 150n, 7500),
      protocol: { program: LAUNCH.proto, hash: pd(protoSo), ...ember } } }).launch;
  LAUNCH.pebble = addLaunch(h.w, { program: LAUNCH.cpmm, name: "pebble", token: { name: "Pebble", symbol: "PBL", decimals: 6 },
    l: { venue: LV.CPMM, announced: T - 4 * 86400, start: T - 3 * 86400, end: T - 60, deadline: T + 540, soft: 10_000_000n, hard: 50_000_000n, raised: 12_000_000n, poolBps: 9500, table: table(1_000_000n * E6, 0n) } }).launch;
  // a Lean AMM launch awaiting Finalize, and a pool already opened for it (step 1 done, to check the page resumes);
  // the devnet lookup table every Finalize is sent with: frozen, the builds' fixed addresses
  LAUNCH.reef = addLaunch(h.w, { program: LAUNCH.amm, name: "reef", token: { name: "Reef", symbol: "REEF", decimals: 6, spl: true }, receipts: [{ contributor: me, amount: 4n * SOLU }],
    l: { venue: LV.AMM, announced: T - 4 * 86400, start: T - 3 * 86400, end: T - 60, deadline: T + 540, soft: 20n * SOLU, hard: 60n * SOLU, raised: 44n * SOLU, poolBps: 9500, table: table(50_000_000n * E6, 0n) } }).launch;
  Object.assign(LAUNCH, { reefPool: addr("reef-pool"), reefLp: addr("reef-lp-mint"), alt: addr("devnet-alt"), tier0: L.NETS.devnet.cpmmConfig, lock: L.NETS.devnet.lock });
  setAccount(h.w, LAUNCH.reefPool, { owner: L.NETS.devnet.amm, lamports: 2_672_640, data: Buffer.alloc(256) });
  setAccount(h.w, LAUNCH.reefLp, { owner: M.TOKEN, lamports: 1_461_600, data: Buffer.alloc(82) });
  setAccount(h.w, M.ataAddress(LV.authority(LAUNCH.reef, LAUNCH.amm)[0], LAUNCH.reefLp, M.TOKEN), { owner: M.TOKEN, lamports: 2_039_280, data: tokenAccountBytes({ mint: LAUNCH.reefLp, owner: LV.authority(LAUNCH.reef, LAUNCH.amm)[0], amount: 0n }) });
  { const keys = L.altAddresses(L.NETS.devnet), d = Buffer.alloc(56 + 32 * keys.length); d.writeUInt32LE(1, 0); d.writeBigUInt64LE(2n ** 64n - 1n, 4); keys.forEach((k, i) => d.set(k.toBytes(), 56 + 32 * i));
    setAccount(h.w, LAUNCH.alt, { owner: "AddressLookupTab1e1111111111111111111111111", lamports: 3_000_000, data: d }); }
  // Raydium CPMM's fee tiers on both fake clusters (index 0 at 0.25%, a 1% one, and one closed to new pools)
  const ammConfig = ({ index, fee, closed = 0 }) => { const d = Buffer.alloc(236); Buffer.from("daf42168cbcb2b6f", "hex").copy(d, 0); d[8] = 255; d[9] = closed; d.writeUInt16LE(index, 10); d.writeBigUInt64LE(BigInt(fee), 12); return d; };
  for (const [w, net] of [[h.w, L.NETS.devnet], [main, L.NETS.mainnet]]) {
    setAccount(w, net.cpmmConfig, { owner: net.cpmm, lamports: 2_533_440, data: ammConfig({ index: 0, fee: 2500 }) });
    setAccount(w, addr(`cpmm-tier-1:${net.cpmm}`), { owner: net.cpmm, lamports: 2_533_440, data: ammConfig({ index: 1, fee: 10000 }) });
    setAccount(w, addr(`cpmm-tier-closed:${net.cpmm}`), { owner: net.cpmm, lamports: 2_533_440, data: ammConfig({ index: 9, fee: 5000, closed: 1 }) });
  }
  // v5: a live DAMM v2 launch that stops at its maximum, with an anti-sniper fee and the dynamic fee, its LP locked with
  // the fees to its launcher; a finalized CPMM launch whose LP is locked, and this wallet holds its fee key
  LAUNCH.comet = addLaunch(h.w, { program: LAUNCH.damm, name: "comet", token: { name: "Comet", symbol: "CMT", decimals: 6 }, receipts: [{ contributor: me, amount: 3n * SOLU }, ...others(30, 1_000_000_000n)],
    l: { venue: LV.DAMM, announced: T - 2 * 86400, start: T - 3600, end: T + 86400, deadline: T + 87000, soft: 20n * SOLU, hard: 40n * SOLU, raised: 33n * SOLU, poolBps: 9500, table: table(1_000_000_000n * E6, 0n),
      terms: { fill: 1, cliff: 250_000_000n, periods: 10, period: 60n, reduction: 24_000_000n, collect: 1, dynamicFee: 1, ...L.dynamicFeeTerms(10_000_000n) } } }).launch;
  LAUNCH.sparkKey = addr("spark-fee-key");
  LAUNCH.spark = addLaunch(h.w, { program: LAUNCH.cpmm, name: "spark", token: { name: "Spark", symbol: "SPK", decimals: 6 }, receipts: [{ contributor: me, amount: 2n * SOLU }, ...others(12, 2n * SOLU)],
    l: { venue: LV.CPMM, state: L.FINALIZED, announced: T - 9 * 86400, start: T - 8 * 86400, end: T - 5 * 86400, deadline: T - 3 * 86400, opened: T - 5 * 86400 + 600, soft: 10n * SOLU, hard: 30n * SOLU, raised: 26n * SOLU, used: 26n * SOLU,
      pool: addr("spark-pool"), poolBps: 9500, lpDone: 1, lpKey: LAUNCH.sparkKey, table: table(10_000_000n * E6, 0n), terms: { lpDest: me } } }).launch;
  setAccount(h.w, LAUNCH.sparkKey, { owner: M.TOKEN, lamports: 1_461_600, data: Buffer.alloc(82) });
  setAccount(h.w, M.ataAddress(me, LAUNCH.sparkKey, M.TOKEN), { owner: M.TOKEN, lamports: 2_039_280, data: tokenAccountBytes({ mint: LAUNCH.sparkKey, owner: me, amount: 1n }) });
  // the wizard's token: Token-2022 "Nova", the wallet holds its whole supply and its mint authority
  LAUNCH.nova = addr("nova-mint");
  setAccount(h.w, LAUNCH.nova, { owner: M.TOKEN_2022, lamports: 2_500_000, data: namedMint({ name: "Nova", symbol: "NOVA", decimals: 6, supply: 500_000_000n * E6, mint: LAUNCH.nova, mintAuthority: me }) });
  setAccount(h.w, M.ataAddress(me, LAUNCH.nova, M.TOKEN_2022), { owner: M.TOKEN_2022, lamports: 2_074_080, data: tokenAccountBytes({ mint: LAUNCH.nova, owner: me, amount: 500_000_000n * E6, token2022: true }) });
  setAccount(h.w, me, { owner: M.SYSTEM, lamports: 25_000_000_000 });
}
await seed(h);
for (const b of [{ address: h.farmProgram, cluster: "devnet", name: "Reference farm", url: "https://farms.leanclient.app/", description: "Stake one token, earn another. No owner, no parameters to change, no upgrade key." },
  { address: addr("amm-program"), cluster: "devnet", name: "Lean AMM (devnet)" }, { address: addr("counter-program"), cluster: "devnet", name: "Counter template" },
  { address: FARMS.main, cluster: "mainnet-beta", name: "Lean Proofs reference farm" },
  { address: LAUNCH.cpmm, cluster: "devnet", name: "Lean Launch (CPMM)" }, { address: LAUNCH.amm, cluster: "devnet", name: "Lean Launch (Lean AMM)" }, { address: LAUNCH.damm, cluster: "devnet", name: "Lean Launch (DAMM v2)" },
  { address: LAUNCH.proto, cluster: "devnet", name: "Ember rebase" }, { address: LAUNCH.main, cluster: "mainnet-beta", name: "Lean Launch (CPMM)" },
  { address: addr("mainnet-amm"), cluster: "mainnet-beta", name: "Lean AMM", url: "https://amm.leanclient.app/", description: "A constant-product pool written in Lean." }, { address: addr("old-program"), cluster: "mainnet-beta" }]) {
  const r = await api(h, "/api/programs", { method: "POST", headers: { "Content-Type": "application/json", "X-Real-IP": `203.0.113.${b.address.charCodeAt(1)}` }, body: JSON.stringify(b) });
  if (r.status !== 200) console.log("demo listing:", r.text);
}

{ const r = await api(h, `/api/programs/${h.farmProgram}/mints`, { method: "POST", headers: { "Content-Type": "application/json", "X-Real-IP": "203.0.113.200" }, body: JSON.stringify({ cluster: "devnet", mint: addr("stake-mint") }) }); if (r.status !== 200) console.log("demo mint:", r.text); }
// a second row under the same self-described name as the farm's: another address, another tier
{ const r = await api(h, "/api/programs", { method: "POST", headers: { "Content-Type": "application/json", "X-Real-IP": "203.0.113.201" }, body: JSON.stringify({ address: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", cluster: "devnet", name: "Reference farm" }) }); if (r.status !== 200) console.log("demo listing:", r.text); }

// later preflights: accepted, flagged as the package warrants, with Bounty.Target's source line as the "kernel print"
setInterval(async () => {
  try {
    for (const j of (await api(h, "/internal/jobs?role=sign&limit=5", { headers: auth })).json.jobs) {
      if (j.type !== "preflight") continue;
      const gz = Buffer.from(await (await fetch(`${h.base}/internal/files/${j.statement_file}`, { headers: auth })).arrayBuffer());
      const p = await checkPackage(readTar(gunzipSync(gz)));
      const src = new TextDecoder().decode(p.files.find((f) => f.path === "Bounty.lean").data);
      const line = /def\s+(?:Bounty\.)?Target\s*:\s*Prop\s*:=\s*([\s\S]*?)\n\s*\n|def\s+(?:Bounty\.)?Target\s*:\s*Prop\s*:=\s*(.*)/.exec(src);
      const rec = h.ck.preflight({ statementHash: j.statement_hash, envHash: ENV_HASH, buildHash: p.buildHash, program: p.meta.program, print: `def Bounty.Target : Prop := ${(line?.[1] || line?.[2] || "").trim().replace(/\s+/g, " ")}`,
        flags: [...(p.buildHash ? [] : ["MODEL_LEVEL"]), ...(p.files.some((f) => f.path === "Bounty/Sanity.lean") ? [] : ["NO_SANITY"])], chainMatch: p.buildHash ? "match" : "none", t: Math.floor(Date.now() / 1000) - 40 });
      await api(h, `/internal/jobs/${j.id}/result`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ record: JSON.parse(rec.text), signature: rec.signature }) });
    }
  } catch (e) { console.log("demo checker:", e.message); }
}, 2000);

http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  // (the demo's one node stands in for the nodes asked directly; on "mainnet" its fake node, asked twice; the market,
  // config and mint and the farm programs are pinned as on the site)
  if (u.pathname === "/config.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(`window.LPM = { api: "${h.base}", cluster: "devnet", markets: { devnet: { program: "${h.market}", config: "${h.config}", mint: "${h.leanMint}" } }, farms: { devnet: { program: "${h.farmProgram}", superseded: ["${addr("old-farm-program")}"], token2022: true }, "mainnet-beta": { program: "${FARMS.main}", superseded: [], token2022: true } }, launches: { devnet: { amm: ${pinOf("amm")}, cpmm: ${pinOf("cpmm")}, damm: ${pinOf("damm")}, alt: "${LAUNCH.alt}" }, "mainnet-beta": { cpmm: ${pinOf("main")} } }, verify: { devnet: ["${h.rpc.url}"], "mainnet-beta": ["${mainRpc.url}/a", "${mainRpc.url}/b"] }, verifyMin: { devnet: 1 } };`);
  const r = site.resolve("localhost", u.pathname); // the build's files, and vercel.json's rewrites of the pages' paths
  if (r?.redirect) return res.writeHead(r.status, { Location: r.redirect }).end();
  if (!r?.file) return res.writeHead(404).end("not found");
  res.writeHead(200, { "Content-Type": r.type }).end(readFileSync(r.file));
}).listen(PORT + 1, "127.0.0.1", () => console.log(`demo: backend ${h.base}, page http://127.0.0.1:${PORT + 1} farms ${JSON.stringify(FARMS)} launches ${JSON.stringify(LAUNCH)}`));
// DEMO_UPGRADE=1: twenty seconds in, the devnet AMM is upgraded (its proof goes stale at the next reading)
if (process.env.DEMO_UPGRADE) setTimeout(() => setProgram(h.w, addr("amm-program"), { so: Buffer.from("an upgraded AMM build ".repeat(80)), authority: addr("amm-upgrade-authority"), slot: 300_700_000 }), 20000);
process.on("SIGTERM", () => { h.stop(); process.exit(0); });
process.on("SIGINT", () => { h.stop(); process.exit(0); });
