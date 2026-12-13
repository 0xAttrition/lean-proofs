import assert from "node:assert/strict";
import { PublicKey, SystemInstruction } from "@solana/web3.js";
import * as L from "../src/launch.js";
import * as V from "../src/launchverify.js";
import * as M from "../src/market.js";
import { gateCappedDraft } from "../src/launchpage.js";
import { addLaunch } from "../../server/test/launchworld.mjs";
import { addr, newWorld, setAccount, setProgram } from "../../server/test/world.mjs";

const w = newWorld(), program = addr("capped"), wallet = addr("owner"), uncapped = addr("existing");
const read = async keys => keys.map(k=>w.accounts.get(k)||null);
const now = Math.floor(Date.now()/1000), sol = 1000000000n, cap = 5n*sol+7n;
const so = Buffer.from("Local capped program fixture"), build = M.hex(M.sha256(so));
setProgram(w,program,{so,authority:null});
const pins = { "mainnet-beta": {amm:{program:uncapped},capped:{amm:{program,build,size:so.length}}} };
const pin = V.pinnedLaunches(pins,"mainnet-beta");
assert.equal(V.capProgram(pin,V.AMM).program,program);
assert.equal(V.capProgram(pin,V.CPMM),null);
assert.equal(V.capProgram(V.pinnedLaunches({devnet:{capped:{amm:{program}}}},"devnet"),V.AMM),null);
assert.throws(()=>V.pinnedLaunches({devnet:{amm:{program},capped:pins["mainnet-beta"].capped}},"devnet"),/Duplicate/);

// Exercise the wizard before token creation. Keep this fixture independent
// of the immutable program cache used by the contribution tests below.
const draftProgram = addr("draft capped");
const draftPin = V.pinnedLaunches({"mainnet-beta":{
  amm:{program:uncapped}, capped:{amm:{program:draftProgram,build,size:so.length}}
}}, "mainnet-beta");
const draft = {pin:draftPin,read,venue:V.AMM,limited:true};
await gateCappedDraft({...draft,limited:false,read:assert.fail});
await assert.rejects(gateCappedDraft({...draft,venue:V.CPMM}),/no active wallet-limit/);
await assert.rejects(gateCappedDraft({...draft,venue:null}),/no active wallet-limit/);
await assert.rejects(gateCappedDraft({...draft,read:async()=>{throw Error("provider detail");}}),
  e => /Could not verify/.test(e.message) && !e.message.includes("provider detail"));
for (const fixture of [{so,authority:wallet},{so:Buffer.from("different bytes")},{so,closed:true}]) {
  setProgram(w,draftProgram,fixture);
  await assert.rejects(gateCappedDraft(draft),/Could not verify.*Lean AMM/);
}
setProgram(w,draftProgram,{so});
await gateCappedDraft(draft);

setAccount(w, "SysvarRent111111111111111111111111111111111",{owner:"Sysvar1111111111111111111111111111111111111",lamports:1,data:Buffer.from("DwoAAAAAAAAAAAAAAADwPzI=","base64")});
setAccount(w,wallet,{owner:M.SYSTEM,lamports:50n*sol});
const sale = addLaunch(w,{program,name:"Limit",token:{name:"Limit",symbol:"LIM",decimals:6},
  receipts:[{contributor:wallet,amount:5n*sol}],l:{announced:now-90000,start:now-600,end:now+900,deadline:now+2000,
    soft:5n*sol,hard:10n*sol,raised:5n*sol,poolBps:9500,venue:1,
    table:[{kind:1,amount:100_000_000_000n},{kind:2,amount:95_000_000_000n}]}});
const address = sale.launch, a = w.accounts.get(address);
const d = Buffer.from(a.data);
d.writeUInt32LE(Number(cap&0xffffffffn),356);
d.writeUInt32LE(Number(cap>>32n),372);
a.data = d;
assert.equal(V.decode(d,address).walletCap,cap);
const base = {read,pin,address,wallet};
await assert.rejects(V.readLaunch({...base,pin:{...pin,programs:[{program,venue:1}]}}),/wallet limit/);
const account = V.walletReceipt(address,wallet,program);
assert.equal((await L.walletReceipt(address,wallet,program)).toBase58(),account);
assert.notEqual(V.walletReceipt(address,addr("other"),program),account);
assert.notEqual(V.walletReceipt(addr("another sale"),wallet,program),account);
for(let i=0;i<40;i++) {
  const key=addr("fixture"+i);
  const seed=Buffer.from(new PublicKey(key).toBytes()).map(b=>48+(b&63)).toString("ascii");
  assert.equal(L.walletSeed(key),seed);
  assert.equal(V.walletReceipt(key,wallet,program),String(await PublicKey.createWithSeed(new PublicKey(wallet),seed,new PublicKey(program))));
}
const rent = await V.rentOf(read,L.RECEIPT_SIZE);
const tx = amount=>V.contributeTx({...base,amount});
for (const initial of [null,1n,rent-1n,rent,rent+1n]) {
  if(initial!=null)setAccount(w,account,{owner:M.SYSTEM,lamports:initial,data:Buffer.alloc(0)});
  const built=await tx(sol), need=rent-(initial||0n);
  assert.equal(built.receipt,account);
  assert.equal(built.receiptDeposit,need>0n?need:0n);
  assert.equal(built.remaining,cap-sol);
  assert.equal(built.ixs.length,need>0n?3:2);
  if (need>0n) {
    const x=SystemInstruction.decodeTransfer(built.ixs[0]);
    assert.equal(x.lamports,need);
    assert.equal(String(x.toPubkey),account);
  }
  const alloc=SystemInstruction.decodeAllocateWithSeed(built.ixs.at(-2));
  assert.equal(String(alloc.accountPubkey),account);
  assert.equal(String(alloc.basePubkey),wallet);
  assert.equal(String(alloc.programId),program);
  assert.equal(alloc.seed,L.walletSeed(address));
  assert.equal(alloc.space,80);
  assert(built.ixs.flatMap(x=>x.keys).filter(k=>k.isSigner).every(k=>String(k.pubkey)===wallet));
}
await assert.rejects(V.contributeTx({...base,amount:sol,receipt:addr("wrong")}),/single receipt/);
await assert.rejects(tx(cap+1n));
setAccount(w,account,{owner:uncapped,lamports:rent,data:Buffer.alloc(80)});
await assert.rejects(tx(sol),/does not match/);
const bound=w.accounts.get(sale.receipts[0]);
assert(bound);
w.accounts.set(account,bound);
assert.equal((await V.readLaunch(base)).receipts[0].r.amount,5n*sol);
const last=await tx(7n);
assert.equal(last.ixs.length,1);
assert.equal(last.receiptDeposit,0n);
assert.equal(last.remaining,0n);
await assert.rejects(tx(6n));
await assert.rejects(tx(sol));
const topped=Buffer.from(bound.data); topped.writeBigUInt64LE(cap,72);
w.accounts.set(account,{...bound,data:topped});
await assert.rejects(tx(sol));
for(const quote of [0,1])for(const fill of [0,1]) {
  const min=quote?L.MIN_USDC:L.MIN_SOL, hard=10n*sol, limit=3n*sol;
  for(const space of [0n,7n,min,2n*sol,hard])for(const old of [0n,limit-7n,limit-min,limit])for(const request of [1n,7n,min,sol,limit,hard]) {
    const l={quote,walletCap:limit,terms:{fill},hard,raised:hard-space};
    const got=V.previewDeposit(l,request,old), take=fill&&space<request?space:request;
    const ok=(request>=min||request===limit-old)&&take>0n&&take<=limit-old;
    assert.equal(got.accepted,ok?take:0n);
    assert.equal(got.remainingAfter,limit-old-got.accepted);
  }
}
console.log("Capped presales passed pre-mint verification, pinning, fee balances, seeded setup, top-ups, cap exhaustion and 480 fill previews.");
