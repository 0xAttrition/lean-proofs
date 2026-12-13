// Offline creator form, sale review and participant estimates.
import {test} from "node:test";
import assert from "node:assert/strict";
import {nativeFeeForm, nativeFeePlan, nativePoolRows, nativeFeeSummary, readNativeFeeForm} from "../src/nativeFeeUI.js";
import {validateV2Fees, encodeV2Fees, decodeV2Fees, FIXED_V2_FEES} from "../src/ammV2Fees.js";
import {tokenForm, tokenPlan, extensionRows, tokenWarnings, tokenDetails} from "../src/creatorTokenUI.js";
import {walletPolicy, capTotal} from "../src/walletCapUI.js";
import {presaleEconomics, poolCurve, formatRatio, openingValuations, quotePoolValuations, quoteValuations} from "../src/presaleEconomics.js";
import {personalOutcomes} from "../src/presaleTools.js";
import {netAmount} from "../src/creatorToken.js";
import {b58encode} from "../src/market.js";
import {contribution, effectiveMinimum} from "../src/launch.js";

const max=(1n<<64n)-1n;
const configurable={configurableFees:true};
const custom=validateV2Fees({
  mode:2, compound:4321, byTime:true, dynamic:true, filter:30, decay:120,
  dynamicReduction:4321, maxVolatility:200000, control:100, schedule:2, periods:5n, frequency:30n, reduction:1000n,
  cliff:6000001n, activationDelay:1n, virtualA:10000000000000000n, virtualB:1n, adjustable:true,
});
const address=n=>b58encode(Uint8Array.from({length:32},()=>n));

test("legacy Fair Launch can only preview an edited draft, and no invalid edit falls back",()=>{
  assert.equal(nativeFeeSummary(),"1% fixed fee");
  assert.equal(nativePoolRows(undefined,"SOL",true)[0][1],"0.75% LP · 0.25% protocol");
  assert.equal(nativeFeePlan(null,{}).fees,undefined);
  assert.deepEqual(nativeFeePlan(null,configurable).fees,FIXED_V2_FEES);
  const f=nativeFeeForm(custom);
  assert.equal(nativeFeePlan(f,{}).preview,true);
  assert.equal(nativeFeePlan(f,configurable).preview,false);
  for (const rate of ["","0.0499999","0.5e1","1.00000001","89.1","0,25","-0.05"]) {
    const plan=nativeFeePlan({...f,rate},configurable);
    assert(plan.error);
    assert.equal(plan.fees,undefined);
  }
  assert.match(nativeFeePlan(f,configurable,max,10000n,9500).error,/overflow/);
});

test("all pool settings round-trip between agent bytes and the editable form",()=>{
  for (const t of [FIXED_V2_FEES,custom,{...custom,schedule:1,reduction:100000n,byTime:false}]) {
    const decoded=decodeV2Fees(encodeV2Fees(t));
    assert.deepEqual(readNativeFeeForm(nativeFeeForm(decoded)),t);
  }
  const rows=Object.fromEntries(nativePoolRows(custom,"USDC",false));
  assert.equal(rows["LP fees reinvested"],"43.21%");
  assert.equal(rows["Fee collection"],"USDC only");
  assert.match(rows["Trading opens"],/1 second after/);
  assert.match(rows["Virtual reserves"],/10000000000000000/);
  assert.match(rows["Adjustable pool"],/move the price/);
  assert.match(nativeFeeSummary(custom),/0\.6000001%/);
  assert.match(nativeFeeSummary({...custom,schedule:1,reduction:100000n}),/0\.5500001%/);
});

test("all token powers survive agent import and appear as full addresses in review",()=>{
  const x={freezeAuthority:address(1),permanentDelegate:address(2),transferHook:address(3),transferHookAuthority:address(4),
    transferFee:{authority:address(5),withdrawAuthority:address(6),bps:105,maxFee:max}};
  const w={tokenOptions:tokenForm(x),tm:{program:"2022"},mintMode:2,customToken:true};
  const plan=tokenPlan(w,true,true);
  assert.deepEqual(plan.problems,[]);
  assert.deepEqual(plan.extensions,x);
  assert(!plan.preview && plan.custom);
  assert(tokenPlan(w,true,false).preview);
  const html=tokenDetails(extensionRows(x),tokenWarnings(x,2),s=>s);
  for(let n=1;n<=6;n++) assert(html.includes(address(n)));
  assert.match(html,/1.05%/);
  assert.match(html,/can move or burn/);
  assert.match(html,/issue more tokens/);
  assert(tokenPlan({...w,tm:{program:"spl"}},true,true).problems.length>0);
  for(const rate of ["-1",".1","0.0001","100.01","4e2"])
    assert(tokenPlan({...w,tokenOptions:{...w.tokenOptions,rate}},true,true).problems.length>0);
  const epoch=(epoch,bps)=>({epoch,bps,maxFee:500n});
  const f={transferFee:{older:epoch(0n,10),newer:epoch(9n,125)}};
  assert.match(Object.fromEntries(extensionRows(f,8n))["From epoch 9"],/1.25%/);
  assert.match(Object.fromEntries(extensionRows(f,9n))["Transfer tax"],/1.25%/);
});

const l={venue:4,quote:1,scheduled:true,quoteDecimals:6,decimals:6,soft:2_000_000n,hard:5_000_000n,
  tPresale:100_000_000n,tPool:95_000_000n,tTeam:5_000_000n,tProtocol:0n,raised:3_000_000n,
  terms:{fill:0,lpLock:0},walletCapBps:200,walletCap:60_000n};
test("wallet modes choose the right release, including tiny percentages",()=>{
  const w={capMode:"auto",walletCap:"",walletCapPct:"2"};
  assert.equal(walletPolicy(w,l.soft,true).bps,200);
  assert.equal(walletPolicy(w,l.soft,false).bps,0);
  assert.equal(walletPolicy({...w,venue:4,capMode:"off"},l.soft,true).limited,false);
  assert.equal(walletPolicy({...w,venue:2,capMode:"off",walletCap:"1"},l.soft,false).limited,true);
  assert.equal(walletPolicy({...w,capMode:"fixed",walletCap:"1"},l.soft,true).limited,true);
  assert.equal(walletPolicy({...w,capMode:"dynamic"},l.soft,false).preview,true);
  assert.equal(walletPolicy({...w,walletCapPct:"0.01"},l.soft,true).opening,200n);
  for(const bad of ["","0","0.001","100.01","1.0e1","2,4"])
    assert.equal(walletPolicy({...w,walletCapPct:bad},l.soft,true).bps,0);
});

test("deposits and cap comparisons use the pre-deposit gross raise and update available room",()=>{
  assert.equal(capTotal(l,0n),40_000n);
  assert.equal(capTotal(l),60_000n);
  assert.equal(effectiveMinimum(l),40_000n);
  assert.equal(contribution(l,60_001n).error,23);
  assert.equal(contribution(l,60_000n).remainingAfter,1_200n);
  const e=presaleEconomics(l);
  assert.equal(e.soft.walletLimit,40_000n);
  assert.equal(e.hard.walletLimit,100_000n);
  assert.equal(e.soft.minWallets,50n);
  assert.equal(e.current.walletLimit,60_000n);
  assert.equal(presaleEconomics({...l,raised:300_000_000n}).walletCap,6_000_000n);
});

test("pricing separates gross sale allocations, taxes and effective pool reserves",()=>{
  const tax={bps:100,maxFee:max};
  const sale={...l,transferFee:tax,grossSupply:205_000_000n,terms:{...l.terms,ammV2Fees:{...custom,virtualA:5_950_000n,virtualB:250_000n}}};
  const s=presaleEconomics(sale).hard;
  assert.equal(s.netPoolTokens,94_050_000n);
  assert.equal(formatRatio(s.price),"0.05");
  assert.equal(formatRatio(s.poolPrice),"0.05");
  assert.equal(formatRatio(s.poolFdv),"10.25");
  const premium={...sale,terms:{...sale.terms,ammV2Fees:{...sale.terms.ammV2Fees,virtualB:1_250_000n}}};
  assert.equal(quoteValuations(premium).hard,10.25);
  assert.equal(quotePoolValuations(premium).hard,12.3);
  assert.equal(formatRatio(openingValuations(premium).hard),"12.3");
  assert.equal(formatRatio(openingValuations(l).hard),"10");
  const curve=poolCurve(sale,l.hard,{maxQuoteIn:1_000_000n});
  assert.equal(curve.points.at(-1).tokensOut,netAmount(100_000_000n/6n,tax));
  const estimate=personalOutcomes(sale,[],60_000n);
  assert.equal(estimate.rows[1].tokens,netAmount(60_000n*l.tPresale/3_060_000n,tax));
  const huge={...sale,terms:{...sale.terms,ammV2Fees:custom}};
  assert.equal(poolCurve(huge,l.hard,{maxQuoteIn:1_000_000n}).supported,false);
  assert.equal(presaleEconomics({...sale,transferFee:{bps:10000,maxFee:max}}).hard.poolFunded,false);
});
