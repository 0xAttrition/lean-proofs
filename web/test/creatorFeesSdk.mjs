// Offline synthetic mints and local build snapshots, never a live cluster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import * as L from '../src/launch.js';
import * as LV from '../src/launchverify.js';
import { V2_GENESIS } from '../src/ammV2.js';
import { validateV2Fees } from '../src/ammV2Fees.js';

const id = n => String(new PublicKey(Buffer.alloc(32,n)));
const root = process.env.LEAN_LAUNCH_CREATOR;
const cluster = 'mainnet-beta';
const owner = id(1), mint = id(2), launcher = id(3), launch = id(4);
const program = id(5), programCapped = id(6), spl = String(L.TOKEN_2022);
const slot = 18n;
const now = Math.floor(Date.now()/1000);

function testWorld() {
  const acct = new Map();
  const put = (address,owner,data) => acct.set(String(address),{owner:String(owner),data,lamports:1_000_000_000n,executable:false});
  const token = Buffer.alloc(278);
  token.writeUInt32LE(1);
  token.set(new PublicKey(owner).toBytes(),4);
  token.writeBigUInt64LE(20_000_000n,36);
  token[44]=6; token[45]=1; token[165]=1;
  token.writeUInt16LE(1,166);
  token.writeUInt16LE(108,168);
  // Prior epoch 1%, current epoch 2.5%.
  for(const [at,epoch,rate] of [[242,0n,100],[260,8n,250]]) {
    token.writeBigUInt64LE(epoch,at);
    token.writeBigUInt64LE(500_000n,at+8);
    token.writeUInt16LE(rate,at+16);
  }
  put(mint,spl,token);
  const held = Buffer.alloc(182);
  held.set(new PublicKey(mint).toBytes());
  held.set(new PublicKey(launcher).toBytes(),32);
  held.writeBigUInt64LE(20_000_000n,64);
  held[108]=1; held[165]=2; held[166]=7; held[170]=2; held[172]=8;
  put(L.ata(launcher,mint,spl),spl,held);
  const clock = Buffer.alloc(40);
  clock.writeBigUInt64LE(slot);
  clock.writeBigUInt64LE(8n,16);
  clock.writeBigInt64LE(BigInt(now),32);
  put(LV.CLOCK,'Sysvar1111111111111111111111111111111111111',clock);
  const read = async keys => keys.map(k=>acct.get(String(k))??null);
  read.finalized = read;
  read.genesisHash = async ()=>V2_GENESIS.mainnet;
  return {read,put,token,clock,acct,held};
}

test('preview without a connected wallet keeps incompatible mint errors and custom eligibility',async()=>{
  const {read,token,clock,held} = testWorld();
  const blocked = await LV.readToken({mint,read});
  assert(blocked.unread && blocked.problems.some(p=>p.includes('transfer fee')));
  const request = {mint,read,mintMode:2,customToken:true};
  const unlocked = await LV.readToken(request);
  assert.deepEqual(unlocked.problems,[]);
  assert.equal(unlocked.netSupply,19_500_000n);
  assert.equal(unlocked.creatorMint.mintAuthority,owner);
  const signed = await LV.readToken({...request,launcher});
  assert.deepEqual(signed.fixes,[]);
  assert.equal(signed.held,20_000_000n);
  held[108] = 2;
  assert((await LV.readToken({...request,launcher})).problems.some(p=>p.includes('frozen')));
  held[108] = 1;
  clock.writeBigUInt64LE(7n,16);
  assert.equal((await LV.readToken(request)).netSupply,19_800_000n);
  token.writeUInt32LE(0);
  assert((await LV.readToken(request)).problems.length);
  held.writeBigUInt64LE(15_000_000n,64);
  assert((await LV.readToken({...request,launcher,mintMode:0})).problems.some(p=>p.includes('whole supply')));
  const blockedMint = Buffer.concat([token,Buffer.from([9,0,0,0])]);
  const nontransferable = await LV.readToken({mint,customToken:true,read:async keys=>keys[0]===mint ?
    [{owner:spl,data:blockedMint}] : read(keys)});
  assert(nontransferable.problems.some(p=>p.includes('non-transferable')));
});

test('a site flag alone cannot relabel the legacy release as configurable',()=>{
  const bad = {program,build:'a'.repeat(64),size:100};
  const pins = scheduled => LV.pinnedLaunches({[cluster]:{scheduled}},cluster);
  assert.throws(()=>pins({ammV2Fees:bad}), /Unrecognized/);
  assert.throws(()=>pins({ammV2:{...bad,configurableFees:true}}), /disagree/);
  assert.throws(()=>pins({capped:{ammV2Fees:bad}}), /Unrecognized/);
});

for (const capped of [false,true]) test('creator program pins, token tax and launch terms '+(capped?'capped':'regular'),{skip:!root},async()=>{
  const {read,put,acct,clock} = testWorld();
  function loader(address,file,double=false) {
    const elf = readFileSync(root+'/'+file);
    const header = Buffer.alloc(36);
    header.writeUInt32LE(2);
    const pd = L.programData(address);
    header.set(pd.toBytes(),4);
    const data = Buffer.alloc(45+elf.length*(double?2:1));
    data.writeUInt32LE(3);
    data.writeBigUInt64LE(1n,4);
    data.set(elf,45);
    put(address,L.LOADER_UPG,header);
    acct.get(address).executable=true;
    put(pd,L.LOADER_UPG,data);
    return {program:address,build:createHash('sha256').update(elf).digest('hex'),size:elf.length};
  }
  const legacy = loader(id(7),'build/lean_launch_amm_v2.so');
  const regular = loader(program,'build/lean_launch_creator.so');
  const limited = loader(programCapped,'build/lean_launch_creator_capped.so');
  loader(LV.NATIVE_AMM,'tests/fixtures/lean_amm_v2.so',true);
  for (const destination of [L.NETS.mainnet.treasury,L.NETS.mainnet.buyback])
    put(destination,L.SYSTEM,Buffer.alloc(0));
  const pin = LV.pinnedLaunches({[cluster]:{scheduled:{
    ammV2:legacy,ammV2Fees:regular,capped:{ammV2Fees:limited}
  }}},cluster);
  const release = LV.scheduledProgram(pin,4,capped);
  assert.equal(release.program,capped?programCapped:program);
  assert.equal(LV.nativeRelease(pin,release.program).configurableFees,true);
  assert(!LV.nativeRelease(pin,legacy.program).configurableFees);
  const partial = await LV.deployed({pin,read:async keys=>keys.map(k=>k===legacy.program?acct.get(k):null)});
  assert.equal(LV.scheduledProgram(partial,4),null);
  assert(!LV.nativeRelease(partial,legacy.program).configurableFees);
  const fees = validateV2Fees({cliff:2900000n,virtualA:10n,virtualB:3n,schedule:1,periods:10n,frequency:500n,reduction:5000n});
  const terms = {lpLock:1,lpDest:launcher,fill:1,ammV2Fees:fees};
  const t = {quote:0,team:LV.NO_TEAM,start:now+90000,end:now+100000,soft:1000000000n,hard:5000000000n,
    bps:9500,walletCap:capped ? 1000000000n : 0n,mintMode:2,customToken:true,
    terms,table:[[1,10000000n],[2,9500000n]]};
  const build = async extra => LV.announceTx({read,pin,launcher,launch,mint,t:{...t,...extra},now,venue:4});
  const announced = await build();
  const bytes = announced.ixs.at(-1).data;
  assert.equal(announced.program,release.program);
  assert.equal(announced.epoch,8n);
  assert.equal(announced.creatorMint.transferFee.newer.bps,250);
  assert.equal(bytes.length,capped?312:304);
  assert.deepEqual([...bytes.slice(42,44)],[2,1]);
  assert.deepEqual(L.decodeTerms(bytes.slice(196,304),4).ammV2Fees,fees);
  assert(LV.txSize(announced.ixs,launcher)<=1232);
  const dynamic = await build({walletCap:0n,walletCapBps:200});
  assert.equal(dynamic.program,programCapped);
  assert.equal(dynamic.ixs.at(-1).data.length,314);
  assert.equal(dynamic.ixs.at(-1).data.readUInt16LE(312),200);
  await assert.rejects(build({walletCap:10_000_000n,walletCapBps:200}));
  await assert.rejects(build({walletCap:0n,walletCapBps:1.2}));
  if (capped) {
    const record = Buffer.alloc(L.LAUNCH_SIZE), ann = dynamic.ixs.at(-1).data;
    record.write('LLAUNCH1');
    record.set([ann[1],0,4,L.ANNOUNCED,6,9],8);
    record.writeUInt16LE(200,14);
    const addressAt = (data,off,address) => data.set(new PublicKey(address).toBytes(),off);
    addressAt(record,16,mint);
    addressAt(record,48,dynamic.vault);
    addressAt(record,112,launcher);
    for (const [off,x] of [[184,now-100],[192,now+100],[200,now+172900],[208,t.soft],[216,t.hard],
      [224,10000000n],[232,9500000n],[256,t.soft],[448,9500n]])
      record.writeBigUInt64LE(BigInt(x),off);
    record.writeUInt32LE(20_000_000,356);
    record.set(ann.slice(42,44),464);
    record.set(ann.slice(196,272),600);
    record.writeUInt32LE(10,388); record.writeUInt32LE(3,420);
    put(launch,programCapped,record);
    const vault = Buffer.alloc(182);
    addressAt(vault,0,mint); addressAt(vault,32,dynamic.auth);
    vault.writeBigUInt64LE(19_500_000n,64);
    vault[108]=1; vault[165]=2;
    put(dynamic.vault,spl,vault);
    const wallet = id(15), receipt = Buffer.alloc(80);
    put(wallet,L.SYSTEM,Buffer.alloc(0));
    receipt.write('LLRCPT01');
    addressAt(receipt,8,launch); addressAt(receipt,40,wallet);
    receipt.writeBigUInt64LE(20_000_000n,72);
    put(LV.walletReceipt(launch,wallet,programCapped),programCapped,receipt);
    const request = {read,pin,wallet,address:launch};
    const {l:shown} = await LV.readLaunch(request);
    assert.equal(shown.walletCap,20_000_000n);
    assert.equal(shown.walletCapBps,200);
    await assert.rejects(LV.contributeTx({...request,shown,amount:10_000_000n}),/limit/);
    // Other wallets have doubled the gross since the review. Only the
    // allowance changed. A changed policy still invalidates that review.
    record.writeBigUInt64LE(2n*t.soft,256);
    const tx = await LV.contributeTx({...request,shown,amount:10_000_000n});
    assert.equal(tx.amount,10_000_000n);
    assert.equal(tx.remaining,10_200_000n);
    record.writeUInt16LE(100,14);
    record.writeUInt32LE(10_000_000,356);
    await assert.rejects(LV.contributeTx({...request,shown,amount:10_000_000n}),/walletCapBps/);
  }
  await assert.rejects(build({terms:{lpLock:1,lpDest:launcher,fill:1}}));
  await assert.rejects(build({customToken:false}));
  clock.writeBigUInt64LE(7n,16);
  await assert.rejects(build(),/terms/);
});
