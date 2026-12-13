import test from "node:test";
import assert from "node:assert/strict";
import { addr } from "../../server/test/world.mjs";
import { emptyProject } from "../src/projectForm.js";
import { draftKey, saveDraft, loadDraft, personalOutcomes, mintIndex, similarMints, follows, toggleFollow, openingEvent } from "../src/presaleTools.js";

const SOL = 1000000000n, cluster = "mainnet-beta", wallet = addr("buyer");
const sale = { state: 1, raised: SOL, soft: 5n*SOL, hard: 10n*SOL, quote: 0, walletCap: 0n,
  terms: { fill: 0 }, tPresale: 10_000_000_000n };
const rc = amount => ({r:{amount}});
const data = new Map();
global.localStorage = {getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};

test("minimum, current and maximum demand use integer receipts and model full refunds", () => {
  const p = personalOutcomes(sale, [], SOL);
  assert.deepEqual(p.rows.map(r => [r.demand, r.tokens, r.back]), [
    [5n*SOL, 2n*SOL, 0n], [2n*SOL, 0n, SOL], [10n*SOL, SOL, 0n], [125n*SOL/10n, 8n*SOL/10n, SOL/5n],
  ]);
  const over = personalOutcomes({...sale, raised: 11n*SOL}, [rc(SOL), rc(SOL)], SOL);
  assert.equal(over.rows[0].passed, true);
  assert.equal(over.rows[2].passed, true);
  assert.equal(over.rows[1].tokens, 2499999999n);
  assert.equal(over.rows[1].back, 499999999n);
  assert.equal(over.total, 3n*SOL);
  assert.equal(personalOutcomes(sale, [], 1n << 64n).error, 3);
});

test("strict fill clips before allowance, and only the exact small wallet residue can be added", () => {
  const strict = {...sale, terms:{fill:1}, walletCap:2n*SOL, raised:9n*SOL};
  const p = personalOutcomes(strict, [rc(SOL)], 4n*SOL);
  assert.equal(p.retained, 3n*SOL);
  assert.equal(p.remainingAfter, 0n);
  assert.equal(p.rows.length, 3);
  assert.equal(p.rows[1].back, 0n);
  assert.equal(personalOutcomes(strict, [rc(2n*SOL)], SOL).error, 23);
  assert.equal(personalOutcomes(strict, [rc(2n*SOL-7n)], 6n).error, 8);
  assert.equal(personalOutcomes(strict, [rc(2n*SOL-7n)], 7n).accepted, 7n);
  assert.equal(personalOutcomes(strict, [rc(2n*SOL)], 0n).total, 2n*SOL);
  assert.equal(personalOutcomes({...sale,quote:1}, [], 999999n).error, 8);
});

test("ticker and name comparisons ignore case, cosmetic differences and repeat listings of the same mint", () => {
  const a = { address: addr("a"), name:{name:"Café",symbol:"$COIN"}, l:{mint:addr("one")} };
  const b = { address: addr("b"), name:{name:"cafe\u0301",symbol:"co\u200bin"}, l:{mint:addr("two")} };
  const c = { address: addr("c"), name:{name:"Other",symbol:"ＣＯＩＮ"}, l:{mint:addr("three")} };
  const d = { ...a, address:addr("d") };
  const result = similarMints(mintIndex([a,b,c,d]), a);
  assert.deepEqual(result.labels, ["ticker","name"]);
  assert.equal(result.others.length, 2);
  assert.equal(similarMints(mintIndex([a,d]), a).others.length, 0);
  assert.equal(similarMints(mintIndex([a]), {...b,name:null}).others.length, 0);
});

test("following is per network and emits an importable UTC alarm without calendar property injection", () => {
  const r = { address: addr("sale"), name:{ name:"月".repeat(45)+",;\r\nEND:VEVENT\r\nURL:wrong" }, l:{mint:addr("coin"),start:2000000000} };
  assert(toggleFollow(cluster,r.address));
  assert(follows(cluster).has(r.address));
  assert(!follows("devnet").has(r.address));
  assert.equal(toggleFollow(cluster,r.address),false);
  assert.throws(()=>toggleFollow(cluster,"bad"));
  const event = openingEvent(r,cluster,r.l.start-1000);
  assert(event.split("\r\n").every(line => Buffer.byteLength(line) <= 75));
  const raw = event.replaceAll("\r\n ","");
  assert.equal(raw.match(/\r\nEND:VEVENT\r\n/g).length,1);
  assert.equal(raw.match(/\r\nURL:/g).length,1);
  assert(raw.includes("/"+r.address+"/"+cluster));
  assert(raw.includes(r.l.mint));
  assert(raw.includes("TRIGGER:-PT10M"));
  assert(raw.includes("DTSTART:20330518T033320Z"));
  assert(openingEvent(r, cluster, r.l.start-1).includes("TRIGGER:PT0S"));
  assert.throws(()=>openingEvent(r,cluster,r.l.start));
});

test("wizard saves editable fields only, isolates wallets and always reopens an existing mint safely", () => {
  const local = t => new Date((t-new Date(t*1000).getTimezoneOffset()*60)*1000).toISOString().slice(0,19);
  const w = { cluster, step:3, ack:true, wallet, mint:"", quote:0, venue:2, lp:0, lpTo:"me", lpOther:"", mintMode:0, fill:0,
    pp:"",phash:"",seed:"",protoPct:"0",bps:"9000",handover:false,soft:"5",hard:"10",walletCap:"0.7",team:"",teamPct:"0",
    dfee:"1",aStart:"25",aMin:"10",tier:null,anti:false,dyn:false,qOnly:true,start:local(1900000000),end:local(1900500000),
    tm:{name:"Forecast",symbol:"FC",mode:"new",lock:true,decimals:"6",supply:"100000",uri:"",program:"2022"},
    newProject:{...emptyProject(),description:"Some details",saved:{uri:"never store"},checked:{},image:"data:image/png;base64,YQ=="},
    saleProject:emptyProject(), tok:{}, pcheck:{}, accounts:["never store"] };
  saveDraft(w,wallet,1800000000);
  const key = draftKey(cluster,wallet), encoded = data.get(key);
  assert(!encoded.includes("never store"));
  assert.equal(loadDraft(cluster,addr("another"),local),null);
  assert.equal(loadDraft("devnet",wallet,local),null);
  const form = loadDraft(cluster,wallet,local).form;
  assert.equal(form.newProject.description,w.newProject.description);
  assert.equal(form.newProject.image,w.newProject.image);
  assert.equal(form.walletCap,"0.7");
  // A saved percentage, even an out-of-range legacy value, remains editable as entered.
  assert.equal(form.bps,"9000");
  saveDraft({...w,handover:true,bps:"87.25"},wallet,1800000000);
  assert.equal(loadDraft(cluster,wallet,local).form.bps,"87.25");
  assert.equal(form.start,w.start);
  for (const excluded of ["ack","step","pcheck","tok","wallet","accounts"]) assert(!(excluded in form));
  const native = { ...w, venue:4, quote:1, walletCap:"1", lp:0 };
  saveDraft(native,wallet,1800000001);
  const restored = loadDraft(cluster,wallet,local).form;
  assert.deepEqual([restored.venue,restored.lp,restored.quote,restored.walletCap],[4,0,1,"1"]);
  assert.throws(()=>saveDraft({...native,cluster:"devnet"},wallet,1800000002));
  assert.throws(()=>saveDraft({...native,lp:2},wallet,1800000002));
  w.tm.made = w.mint = addr("already made");
  saveDraft(w,wallet,1800000001);
  assert.equal(loadDraft(cluster,wallet,local).form.tm.mode,"old");
  const invalid = JSON.parse(encoded);
  invalid.form.newProject.image = "data:image/svg+xml;base64,YQ==";
  data.set(key,JSON.stringify(invalid));
  assert.throws(()=>loadDraft(cluster,wallet,local));
  invalid.form.newProject.image = "";
  invalid.form.venue = 999;
  data.set(key,JSON.stringify(invalid));
  assert.throws(()=>loadDraft(cluster,wallet,local));
});
