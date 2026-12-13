// Local RPC account fixtures only. No network, program creation or wallet access.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as L from '../src/launch.js';
import * as M from '../src/market.js';
import * as LV from '../src/launchverify.js';
import {newWorld, addr, setAccount, setProgram} from '../../server/test/world.mjs';
import {addLaunch, namedMint, usualTerms} from '../../server/test/launchworld.mjs';
import {tokenAccountBytes} from '../../server/test/farmworld.mjs';

const net=LV.scheduledNet(), cluster='mainnet-beta', legacy=L.NETS.mainnet;
const T=1_900_000_000, me=addr('owner'), supply=1_000_000_000_000n;
const table=LV.solveTable(supply,0n,0n,9500);
const entries=[[1,table.presale],[2,table.pool]];
function world() {
  const w=newWorld(), scheduled={capped:{}};
  const read=async keys=>keys.map(k=>w.accounts.get(k)??null);
  const account=(k,owner,data)=>setAccount(w,k,{owner,lamports:5_000_000_000n,data});
  function clock(t) { const d=Buffer.alloc(40);d.writeBigInt64LE(BigInt(t),32);account(LV.CLOCK,'Sysvar1111111111111111111111111111111111111',d); }
  const executable=(name)=>{
    const so=Buffer.from(('fixture-'+name).repeat(60)),program=addr(name);
    setProgram(w,program,{so,authority:null});
    return {program,build:M.hex(M.sha256(so)),size:so.length};
  };
  const config={scheduled,capped:{}};
  for(const key of ['amm','cpmm','damm']){
    config[key]=executable('legacy-'+key);
    config.capped[key]=executable('legacy-capped-'+key);
    scheduled[key]=executable('next-'+key);
    scheduled.capped[key]=executable('next-capped-'+key);
  }
  const pin=LV.pinnedLaunches({[cluster]:config},cluster);
  const token=(owner,mint,amount=0n,token2022=false)=>account(M.ataAddress(owner,mint,token2022?M.TOKEN_2022:M.TOKEN),token2022?M.TOKEN_2022:M.TOKEN,
    tokenAccountBytes({owner,mint,amount,token2022}));
  clock(T);
  account(me,M.SYSTEM,Buffer.alloc(0));
  token(net.treasury,net.usdc); token(net.buyback,net.usdc); token(me,net.usdc,200_000_000n);
  const tier=Buffer.alloc(236);
  Buffer.from('daf42168cbcb2b6f','hex').copy(tier);tier[8]=255;tier.writeBigUInt64LE(2500n,12);
  account(net.cpmmConfig,net.cpmm,tier);
  account('SysvarRent111111111111111111111111111111111','Sysvar1111111111111111111111111111111111111',Buffer.from('DwoAAAAAAAAAAAAAAADwPzI=','base64'));
  const keys=L.altAddresses(legacy), data=Buffer.alloc(56+keys.length*32);
  data.writeUInt32LE(1); data.writeBigUInt64LE((1n<<64n)-1n,4);
  keys.forEach((pk,i)=>data.set(pk.toBytes(),56+32*i));
  account(pin.alt,'AddressLookupTab1e1111111111111111111111111',data);
  return {w,read,clock,account,pin,config,token};
}
test('legacy, scheduled and capped program identities remain distinct',async()=>{
  const {pin,config,read,w}=world();
  assert.equal(pin.programs.length,12);
  assert.equal(LV.capProgram(pin,1).program,config.capped.amm.program);
  assert.equal(LV.scheduledProgram(pin,1,true).program,config.scheduled.capped.amm.program);
  const program=LV.scheduledProgram(pin,1).program;
  await LV.gate({read,pin,program,quote:1});
  w.accounts.get(net.buybackUsdc).data[108]=2;
  await assert.rejects(LV.gate({read,pin,program,quote:1}),/fee accounts/);
  await LV.gate({read,pin,program,quote:0});
  await assert.rejects(LV.gate({read,pin,program:config.amm.program,quote:1}),/SOL launches only/);
  const old=LV.pinnedLaunches({[cluster]:{amm:config.amm}},cluster);
  await assert.rejects(LV.announceTx({read,pin:old,venue:1,t:{quote:0,terms:{fill:1}}}),/early-settling/);
  assert.equal(LV.scheduledProgram(old,1),null);
  const raw={state:L.ANNOUNCED,start:1n,end:100n,deadline:160n,soft:3n,hard:5n,raised:5n,terms:{fill:1}};
  assert.equal(L.phase(raw,99),'finalize');
  assert.equal(L.phase({...raw,scheduled:true},99),'filled');
  assert.equal(L.phase({...raw,scheduled:true},100),'finalize');
  assert.equal(L.phase({...raw,scheduled:true},160),'refund');
});
for (const venue of [1,2,3]) for (const limited of [false,true]) for (const quote of [0,1]) for(const withProtocol of [false,true]) {
  const title=[venue,limited?'limited':'ordinary',quote?'USDC':'SOL',withProtocol?'protocol':'ordinary'].join(' ');
  test(title+' draft, announcement, sellout, wait and settlement',async()=>{
    const {read,pin,clock,account,w,token}=world();
    const program=LV.scheduledProgram(pin,venue,limited).program;
    const u=quote?1_000_000n:1_000_000_000n;
    const mint=addr('new-mint'),hard=20n*u,cap=limited?12n*u:0n;
    account(mint,M.TOKEN_2022,namedMint({name:'Example',symbol:'EX',decimals:6,supply,mint}));
    token(me,mint,supply,true);
    const terms=usualTerms({venue,terms:{fill:1}},me,net);
    const t={quote,start:T+90_000,end:T+180_000,soft:10n*u,hard,walletCap:cap,bps:9500,
      table:entries,team:LV.NO_TEAM,protocol:null,burn:table.burn,terms};
    const ann=await LV.announceTx({read,pin,venue,launcher:me,launch:addr('announce'),mint,t,now:T});
    assert.equal(ann.program,program);
    assert.equal(ann.ixs.at(-1).data[0],quote);
    assert.ok(LV.txSize(ann.ixs,me)<=1232);
    const pr=addr('protocol'), seed=Buffer.from("p"), [,destBump]=M.findProgramAddress([seed],pr);
    const dest=LV.destination(seed,destBump,pr);
    setProgram(w,pr,{so:Buffer.from('protocol'.repeat(100)),authority:null});
    const hash=(await LV.checkProtocol({read,program:pr})).hash;
    const saleTable=LV.solveTable(supply,0n,supply/10n,8000);
    const protocol=withProtocol ? {poolBps:8000, mintMode:1, lpToProtocol:true, terms:{...terms,lpDest:dest,lpLock:1},
      table:[{kind:1,amount:saleTable.presale},{kind:2,amount:saleTable.pool},{kind:4,amount:saleTable.protocol}],
      protocol:{program:pr, hash, seed, destBump, destination:dest}}:{};
    const sale=addLaunch(w,{program,net,name:'filled',token:{name:'Test',symbol:'T',decimals:6},usdc:quote?net.usdc:null,
      l:{venue,terms,announced:T-91000,start:T-500,end:T+1,deadline:T+172801,soft:t.soft,hard,raised:hard,poolBps:9500,
        table:entries.map(([kind,amount])=>({kind,amount})),...protocol}});
    const d=w.accounts.get(sale.launch).data;
    d.writeUInt32LE(Number(cap&0xffffffffn),356);d.writeUInt32LE(Number(cap>>32n),372);
    const inputs={read,pin,address:sale.launch,wallet:me};
    const scans=[];
    const full=await LV.readLaunch({...inputs,receiptsFor:async p=>{scans.push(p);return []}});
    assert.deepEqual(scans,limited?[]:[program]);
    assert.equal(full.l.scheduled,true);
    assert.equal(LV.phase(full.l,T),'filled');
    await assert.rejects(LV.contributeTx({...inputs,amount:u}),/maximum/);
    const alt=await LV.readAlt({read,pin});
    await assert.rejects(LV.finalizeTx({...inputs,alt}),/cannot be finalized/);
    if(venue===1)await assert.rejects(LV.ammPrepareTx(inputs),/cannot be finalized/);
    clock(T+1);
    let prep;
    if(venue===1){
      prep=await LV.ammPrepareTx(inputs);
      account(prep.pool,net.amm,Buffer.alloc(256));account(prep.lpMint,M.TOKEN,Buffer.alloc(82));
      token(sale.auth,prep.lpMint);
    }
    const tx=await LV.finalizeTx({...inputs,alt,prep});
    const ix=tx.ixs.find(x=>String(x.programId)===program&&x.data[0]===4);
    assert.equal(String(ix.keys[10].pubkey),quote?net.treasuryUsdc:net.treasury);
    assert.equal(String(ix.keys[11].pubkey),quote?net.buybackUsdc:net.buyback);
    assert.ok(tx.size<=1232);
    if(tx.later) assert.ok(LV.txSize(tx.later.ixs,me,alt)<=1232);
  });
}
