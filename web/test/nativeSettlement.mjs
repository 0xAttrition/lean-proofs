// Offline. Optional native ELF run uses the local replay artifacts from
// LEAN_LAUNCH_NATIVE/{build,tests/fixtures}. No RPC, mainnet signer or funds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { newWorld, addr, setProgram, setAccount } from "../../server/test/world.mjs";
import { tokenAccountBytes } from "../../server/test/farmworld.mjs";
import { addLaunch, namedMint } from "../../server/test/launchworld.mjs";
import * as L from "../src/launch.js";
import * as LV from "../src/launchverify.js";
import * as M from "../src/market.js";
import { rpcReader } from "../src/verify.js";
import { readDraft } from "../src/draft.js";
import { V2_GENESIS } from "../src/ammV2.js";
import { recoverSigners, reconcile, signStep, sendStep } from "../src/nativeSettlement.js";

const window = {};
runInNewContext(readFileSync(new URL("../config.js",import.meta.url),"utf8"),{window});
const cluster = "mainnet-beta", pin = LV.pinnedLaunches(window.LPM.launches,cluster);
const root = process.env.LEAN_LAUNCH_NATIVE, net = LV.scheduledNet();
const me = Keypair.generate(), payer = String(me.publicKey);
const sign = async bytes => ed25519.sign(bytes, me.secretKey.slice(0,32));
const identity = {program:LV.scheduledProgram(pin,4)?.program,launch:addr("fixture sale"),payer};
test("native pins replace creation, retain v1 sales and never downgrade partial releases",async()=>{
  assert.ok(identity.program);
  assert.deepEqual(LV.creationVenues(pin),[4,2,3]);
  assert.equal(pin.programs.length,16);
  assert.equal(pin.programs.filter(p=>p.configurableFees).length,2);
  assert.equal(LV.scheduledProgram(pin,4,true).configurableFees,true);
  assert.equal(LV.scheduledProgram(pin,4,false).configurableFees,true);
  assert.equal(pin.programs.filter(p=>p.venue===4 && !p.configurableFees).length,2);
  assert.ok(LV.scheduledProgram(pin,1).program !== identity.program);
  assert.equal(LV.nativeRelease(pin,identity.program).walletCaps,false);
  assert.throws(()=>LV.nativeRelease(pin,LV.scheduledProgram(pin,1).program));
  const partial = await LV.deployed({read:async keys=>keys.map(k=>k===identity.program?{owner:String(L.LOADER_UPG)}:null), pin});
  assert.deepEqual(LV.creationVenues(partial),[4,2,3]);
  assert.equal(LV.scheduledProgram(partial,4,true),null);
  await assert.rejects(LV.announceTx({pin:partial,venue:4,t:{walletCap:L.MIN_SOL,quote:0,hard:L.MIN_SOL}}));
  await assert.rejects(LV.announceTx({pin,venue:1,t:{quote:0}}),/Unsupported settlement/);
  const missing = await LV.deployed({read:async keys=>keys.map(()=>null), pin});
  assert.deepEqual(LV.creationVenues(missing),[4,2,3]);
});
test("native links preserve quote, cap, timing and LP choice while refusing burn or a different release",()=>{
  const d={v:4,cluster,venue:4,quote:1,lp:0,lpTo:"me",lpOther:"",tier:null,start:1900000000,end:1900010000,
    teamPct:"0",team:"",soft:"4",hard:"9",walletCap:"2",dfee:"1",anti:false,dyn:false,qOnly:false,aStart:"1",aMin:"0",fill:1,mint:addr("mint")};
  const decode = extra=>readDraft("#draft="+Buffer.from(JSON.stringify({...d,...extra})).toString("base64url"),cluster);
  assert.equal(decode({}).walletCap,"2");
  assert.equal(decode({quote:0,fill:0,lp:1}).venue,4);
  for (const extra of [{lp:2},{quote:2},{cluster:"devnet"},{tier:identity.program},{soft:"0.1"},{v:3},{venue:1}])
    assert.throws(()=>decode(extra));
});
test("reader uses finalized account queries and rejects network disagreement",async()=>{
  const nodes=["a","b"];
  let second=V2_GENESIS.devnet;
  const read=rpcReader(nodes,async (node,opts)=>{
    const {method,params}=JSON.parse(opts.body);
    if (method==="getGenesisHash") return {json:async()=>({result:node==="a"?V2_GENESIS.mainnet:second})};
    assert.equal(params[1].commitment,"finalized");
    return {json:async()=>({result:{value:[null]}})};
  });
  await assert.rejects(read.genesisHash(),/confirm/);
  second=V2_GENESIS.mainnet;
  assert.equal(await read.genesisHash(),second);
  assert.deepEqual(await read.finalized([LV.CLOCK]),[null]);
});
test("local message signatures regenerate distinct payer- and sale-specific signers after reload",async()=>{
  const a=await recoverSigners(identity,sign,true), b=await recoverSigners(identity,sign,false);
  const different=await recoverSigners({...identity,launch:addr("other sale")},sign,false);
  assert.equal(new Set(Object.values(a).map(k=>String(k.publicKey))).size,4);
  for (const role of Object.keys(a)) {
    assert.equal(String(a[role].publicKey),String(b[role].publicKey));
    assert.notEqual(String(a[role].publicKey),String(different[role].publicKey));
  }
  await assert.rejects(recoverSigners({...identity,payer:addr("different wallet")},sign,true));
});
for (const stage of ["prepare","finalize"]) for (const currency of ["SOL","USDC"]) test(stage+" "+currency+" checks the signed message and saves the signature before sending", async()=>{
  const signers=await recoverSigners(identity,sign,false);
  const roles=stage==="prepare"?["pool","position","nft",...currency==="SOL"?["wsol"]:[]]:["pool","position"];
  const ixs=roles.map(k=>SystemProgram.createAccount({fromPubkey:me.publicKey,newAccountPubkey:signers[k].publicKey,
    space:82,lamports:1000000,programId:L.TOKEN}));
  const message=new TransactionMessage({payerKey:me.publicKey,recentBlockhash:addr("fixture block"),instructions:ixs}).compileToV0Message();
  const recovery={checksum:"9".repeat(64),lastValidBlockHeight:101,stage};
  const plan={stage,quote:{currency},recovery,transaction:new VersionedTransaction(message)};
  const wallet=mutate=>async raw=>{
    const tx=VersionedTransaction.deserialize(raw);
    assert(tx.signatures.every(s=>!s.some(Boolean)));
    if(mutate)tx.message.recentBlockhash=addr("changed block");
    tx.sign([me]);
    return tx.serialize();
  };
  await assert.rejects(signStep(plan,payer,signers,wallet(true)),/changed/);
  const signed=await signStep(plan,payer,signers,wallet(false));
  const data=new Map(), storage={getItem:key=>data.get(key),setItem:(key,v)=>data.set(key,v)};
  let sent=0;
  const connection={getBlockHeight:async()=>100,sendRawTransaction:async wire=>{
    assert.ok([...data.values()].includes(signed.signature));
    assert.deepEqual(wire,signed.wire);sent++;return signed.signature;
  }};
  const params={plan,signed,journal:{load:async()=>recovery},storage,connection,active:()=>true};
  await assert.rejects(sendStep({...params,storage:{getItem:()=>null,setItem:()=>{}}}),/save/);
  assert.equal(sent,0);
  assert.equal(await sendStep(params),signed.signature);
  await assert.rejects(sendStep(params),/Another tab/);
  assert.equal(sent,1);
  await assert.rejects(reconcile(connection,null,storage),/without its journal/);
  const missing = {getItem:k=>k.includes(".signature.")?null:storage.getItem(k)};
  await assert.rejects(reconcile(connection,recovery,missing),/signature is missing/);
  let result=null;
  connection.getSignatureStatuses=async()=>({value:[result]});
  await assert.rejects(reconcile(connection,recovery,storage),/still land/);
  result={confirmationStatus:"confirmed",err:null};
  await assert.rejects(reconcile(connection,recovery,storage),/confirming/);
  result.confirmationStatus="finalized";
  if(stage==="prepare") assert.equal(await reconcile(connection,recovery,storage),"prepared");
  else await assert.rejects(reconcile(connection,recovery,storage),/already landed/);
});
for(const custom of [false,true]) for (const limited of [false,true]) for (const quote of [0,1]) for(const fill of [0,1])
test("native Announce and contribution against mainnet artifacts "+[custom,limited,quote,fill].join(" "),{skip:!root},async()=>{
  const pin = LV.pinnedLaunches(window.LPM.launches,cluster);
  if (!custom) {
    pin.programs=pin.programs.filter(p=>!p.configurableFees);
    delete pin.custom;
  }
  const w=newWorld(), now=Math.floor(Date.now()/1000), read=async keys=>keys.map(k=>w.accounts.get(k)??null);
  read.finalized=read;
  read.genesisHash=async()=>V2_GENESIS.mainnet;
  const {program,build}=LV.scheduledProgram(pin,4,limited);
  const loader=(program,so,pad=0)=>{
    const old=setProgram(w,program,{so,pad}), pd=String(L.programData(program));
    w.accounts.get(program).data.set(M.key(pd),4);
    w.accounts.set(pd,w.accounts.get(old));
  };
  const binary=readFileSync(root+"/build/lean_launch_"+(custom?"creator":"amm_v2")+(limited?"_capped":"")+".so");
  assert.equal(M.hex(M.sha256(binary)),build);
  loader(program,binary);
  const amm=readFileSync(root+"/tests/fixtures/lean_amm_v2.so");
  loader(LV.NATIVE_AMM,amm,amm.length);
  const account=(key,owner,data)=>setAccount(w,key,{owner,data,lamports:10000000000n});
  const clock=Buffer.alloc(40); clock.writeBigUInt64LE(10n,0);clock.writeBigInt64LE(BigInt(now),32);
  account(LV.CLOCK,"Sysvar1111111111111111111111111111111111111",clock);
  const u=quote?1000000n:1000000000n, supply=19500000000n;
  const mint=addr("sale token"),cap=limited?2n*u:0n;
  account(payer,M.SYSTEM,Buffer.alloc(0));
  for(const owner of [net.treasury,net.buyback,payer])
    account(M.ataAddress(owner,net.usdc,M.TOKEN),M.TOKEN,tokenAccountBytes({owner,mint:net.usdc,amount:10n*u}));
  account(mint,M.TOKEN_2022,namedMint({mint,decimals:6,name:"Example",symbol:"EX",supply}));
  account(M.ataAddress(payer,mint,M.TOKEN_2022),M.TOKEN_2022,tokenAccountBytes({owner:payer,mint,token2022:true,amount:supply}));
  const terms={lpLock:fill,lpDest:payer,fill}, table=[[1,10000000000n],[2,9500000000n]];
  if (custom) terms.ammV2Fees={cliff:3_000_000n};
  const t={quote,terms,table,team:LV.NO_TEAM,start:now+90000,end:now+100000,soft:4n*u,hard:10n*u,bps:9500,walletCap:cap};
  const ann=await LV.announceTx({read,pin,launcher:payer,launch:identity.launch,mint,t,now,venue:4});
  assert.equal(ann.program,program);
  assert.equal(ann.ixs.at(-1).data[0],quote);
  assert.equal(ann.ixs.at(-1).data.length,limited?312:304);
  assert.ok(LV.txSize(ann.ixs,payer)<=1232);
  const sale=addLaunch(w,{program,net,name:"fixture",usdc:quote?net.usdc:null,token:{name:"Test",symbol:"T",decimals:6},
    l:{venue:4,terms,announced:now-100000,start:now-1000,end:now+500,deadline:now+173300,soft:t.soft,hard:t.hard,raised:5n*u,
      poolBps:9500,table:table.map(([kind,amount])=>({kind,amount}))}});
  const d=w.accounts.get(sale.launch).data;
  if(custom) d.set(ann.ixs.at(-1).data.subarray(196,272),600);
  d.writeUInt32LE(Number(cap & 0xffffffffn),356);d.writeUInt32LE(Number(cap>>32n),372);
  const ask={read,pin,address:sale.launch,wallet:payer};
  const tx=await LV.contributeTx({...ask,amount:u,receipt:limited?null:addr("receipt")});
  assert.equal(tx.read.l.scheduled,true);
  assert.equal(String(tx.ixs.at(-1).programId),program);
  assert.equal(LV.phase({...tx.read.l, raw:{...tx.read.l.raw,raised:t.hard}},now),fill?"filled":"open");
  const bad=w.accounts.get(String(L.programData(LV.NATIVE_AMM))).data;
  bad[90]^=1;
  await assert.rejects(LV.contributeTx({...ask,amount:u,receipt:limited?null:addr("receipt")}),/Wrong v2/);
  bad[90]^=1;
  clock.writeBigInt64LE(BigInt(now+500),32); account(LV.CLOCK,"Sysvar1111111111111111111111111111111111111",clock);
  await assert.rejects(LV.finalizeTx(ask),/two-step/);
});
