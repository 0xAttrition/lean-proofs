// Policy checks are read-only. No wallet, simulation, route builder or transaction
// is available here. The caller must opt into exact statements by hash.
import {Buffer} from "buffer";
import {ammEvidence} from "./ammEvidence.js";
import * as M from "./market.js";
import {ACTIVE_VAULT as release} from "./vaultRelease.js";
import {checkRecord} from "./verify.js";
import {sponsorReader, checkMarket, validAddress, verifyPreflight} from "./sponsor.js";
import {verdict} from "./freeProof.js";

const loader="BPFLoaderUpgradeab1e11111111111111111111111";
const clock="SysvarC1ock11111111111111111111111111111111";
const chain="mainnet-beta";
const site="https://proofs.leanclient.app";
const digest=b=>M.hex(M.sha256(b));
const hash=s=>typeof s==="string" && /^[a-f0-9]{64}$/.test(s);
const pd=a=>M.findProgramAddress([M.key(a)],loader)[0];
const list=(v,max,test)=>Array.isArray(v)&&v.length<=max&&v.every(test)&&new Set(v).size===v.length;
const own=(v,k)=>Object.prototype.hasOwnProperty.call(v,k);
const yes=x=>{if(!x)throw Error("Unavailable");};
const allowed=["address","cluster","require_frozen","code_sha256","statement_hashes","amm_claims"];
export function validPolicy(p) {
  if(!p||typeof p!=="object"||Array.isArray(p)||Object.keys(p).some(k=>!allowed.includes(k))||
      !own(p,"address")||!validAddress(p.address)||p.address===M.SYSTEM||
      own(p,"cluster")&&p.cluster!==chain||
      own(p,"require_frozen")&&typeof p.require_frozen!=="boolean"||
      own(p,"code_sha256")&&!hash(p.code_sha256)||
      own(p,"statement_hashes")&&!list(p.statement_hashes,4,hash)||
      own(p,"amm_claims")&&(!list(p.amm_claims,6,s=>typeof s==="string"&&/^[a-z0-9-]{2,90}$/.test(s))||
        (p.amm_claims.length>0&&p.address!==ammEvidence.program))) return false;
  return p.require_frozen!==false || !!(p.code_sha256||p.statement_hashes?.length||p.amm_claims?.length);
}

export function parseDeployment(address, [p,d], slot) {
  yes(p?.executable===true);
  let code,authority=null,deployed=null;
  if(p.owner===loader) {
    const raw=Buffer.from(p.data);
    yes(raw.length===36 && raw.readUInt32LE()===2 && M.b58encode(raw.subarray(4))===pd(address));
    yes(d?.owner===loader && d.executable===false);
    const bytes=Buffer.from(d.data);
    yes(bytes.length>45 && bytes.readUInt32LE()===3 && bytes[12]<=1);
    deployed=Number(bytes.readBigUInt64LE(4));
    yes(Number.isSafeInteger(deployed)&&deployed<=slot);
    if(bytes[12])authority=M.b58encode(bytes.subarray(13,45));
    code=bytes.subarray(45);
  } else {
    yes(["BPFLoader2111111111111111111111111111111111","BPFLoader1111111111111111111111111111111111"].includes(p.owner));
    code=Buffer.from(p.data);
  }
  yes(code.length>=4 && code.readUInt32LE()===0x464c457f);
  let n=code.length;
  while(n&&code[n-1]===0)n--;
  const releaseMatch=address===ammEvidence.program && code.length>=ammEvidence.size &&
    digest(code.subarray(0,ammEvidence.size))===ammEvidence.sha256 && n<=ammEvidence.size;
  const live={slot,frozen:authority===null,authority,deploy_slot:deployed,
    code_sha256:digest(code.subarray(0,n)),code_length:n,
    amm_release_match:address===ammEvidence.program?releaseMatch:null};
  // Directory hashes strip zero padding. A signed file may end in genuine
  // zero bytes, so use its precise length and separately reject nonzero tails.
  Object.defineProperty(live,"matchesBuild",{value:(size,sha)=>
    Number.isSafeInteger(size)&&size>=n&&size<=code.length&&digest(code.subarray(0,size))===sha});
  return live;
}
export async function inspect(address,nodes,fetcher=fetch) {
  const read=sponsorReader(nodes,fetcher);
  const accounts=await read([release.config,release.market,pd(release.market),clock,address,pd(address)]);
  const runtime=checkMarket(release,accounts);
  const slot=Number(Buffer.from(accounts[3].data).readBigUInt64LE(0));
  yes(Number.isSafeInteger(slot)&&slot>0);
  return {runtime, live:parseDeployment(address,accounts.slice(4),slot)};
}

const item=(name,status,description,detail={})=>({name,status,description,...detail});
const check=(name,ok,description,detail)=>item(name,ok?"met":"unmet",description,detail);
const directory=async path=>{
  const res=await fetch(release.api+"/api/"+path,{redirect:"error",cache:"no-store",credentials:"omit",signal:AbortSignal.timeout(6500)});
  yes(res.ok&&res.body);
  let size=0;const chunks=[];
  for await (const x of res.body) {size+=x.length;yes(size<=4*1024*1024);chunks.push(x);}
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};
export async function signedStatement(row,h,runtime,live,get) {
  const free=row.free_proofs?.find(f=>f?.statement_hash===h && f.state==="accepted" && f.program===row.address);
  const paid=row.properties?.find(f=>f?.statement_hash===h && f.counts===true && !f.superseded && validAddress(f.bounty));
  if(!free&&!paid)return item("statement","unmet","No current receipt for this statement.",{statement_hash:h});
  try {
    const st=await get("statements/"+h);
    yes(st.meta?.cluster===chain&&st.meta?.program===row.address);
    const spec={statementHash:h,programId:row.address,envHash:release.envHash,buildHash:st.build_hash??null};
    const record=verifyPreflight(release,spec,st,runtime);
    const pre={hash:st.preflight.hash};
    if(spec.buildHash!==null) {
      const files=st.files.filter(f=>f.path==="program.so");
      yes(hash(spec.buildHash)&&files.length===1&&files[0].sha256===spec.buildHash&&
        live.matchesBuild(files[0].size,spec.buildHash));
    }
    const common={statement_hash:h,preflight:pre.hash,scope:"signed statement",build_sha256:spec.buildHash,
      sanity_satisfiable:record.sanity?.satisfiable===true,sanity_discriminates:record.sanity?.discriminates===true};
    if(free) {
      yes(free.preflight_hash===pre.hash&&free.build_hash===spec.buildHash);
      verdict(release,free,runtime,row.address,free.id);
      return item("statement","met","Accepted free model proof and signed preflight.",{...common,scope:"model",verdict_sha256:free.verdict.hash,receipt:site+"/proofs/"+free.id});
    }
    yes(hash(paid.record)&&paid.preflight===pre.hash&&Number.isSafeInteger(paid.index)&&paid.index>=0);
    const v=await get("verdicts/"+paid.record);
    yes(v.hash===paid.record && typeof v.record==="string" && digest(Buffer.from(v.record))===v.hash);
    const {record:r,ok}=checkRecord({text:v.record,signature:v.signature,kind:"check",cluster:chain,statementHash:h,onchain:spec,...runtime});
    yes(ok&&r.v===1&&r.config===release.config&&r.market===release.market&&r.bounty===paid.bounty&&r.index===paid.index&&
      r.result==="accepted"&&hash(r.export_sha256)&&hash(r.log_sha256));
    return item("statement","met","Accepted bounty proof and signed preflight.",{...common,verdict_sha256:v.hash,receipt:site+"/bounties/"+r.bounty});
  } catch {return item("statement","unknown","The signatures, preflight or build could not be confirmed.",{statement_hash:h});}
}

export async function assess(p,{nodes=[],get=directory,read=inspect}={}) {
  if(!validPolicy(p))throw new RangeError("Invalid criteria");
  const base={address:p.address,cluster:chain,page:site+"/p/"+p.address,policy:{require_frozen:true,...p},
    limits:["Checks cover the selected criteria at this read. They do not authorize a transaction.",
      "Signed statements can describe a model. Review the proposition and assumptions. Signatures do not repeat the Lean proof.",
      "AMM claims come from the published replay archive. Only selected compiled claims describe executable behavior."]};
  let row,runtime,live;
  try {
    const result=await get("programs/"+p.address+"?cluster="+chain);
    row=result?.program;
    yes(row?.address===p.address && row.cluster===chain && (!result.cluster||result.cluster===chain));
  }catch{return {...base,status:"unknown",checks:[item("directory","unknown","A matching mainnet listing was unavailable.")]};}
  try { ({runtime,live}=await read(p.address,nodes)); }
  catch{return {...base,status:"unknown",checks:[item("deployment","unknown","Two finalized mainnet reads could not confirm the deployment and checker.")]};}
  const checks=[];
  if(p.require_frozen!==false) checks.push(check("immutable",live.frozen,live.frozen?"No upgrade authority.":"The program can be upgraded."));
  if(p.code_sha256) checks.push(check("code_sha256",live.code_sha256===p.code_sha256,"SHA-256 of deployed code with trailing zeros removed."));
  for(const id of p.amm_claims||[]) {
    const c=ammEvidence.claims.find(x=>x.id===id);
    if(!c||!["source","compiled"].includes(c.kind)){
      checks.push(item("amm_claim","unmet","No such Lean proof. Replay examples are excluded.",{id}));
      continue;
    }
    checks.push(check("amm_claim",live.amm_release_match===true,"Published claim and exact release bytes.",{
      id,scope:c.kind,statement:c.statement,assumptions:c.assumptions,limits:c.limits,
      archive_sha256:ammEvidence.archiveSha256,release_sha256:ammEvidence.sha256,
      receipt:site+"/amm-v2?property="+id}));
  }
  checks.push(...await Promise.all((p.statement_hashes||[]).map(h=>signedStatement(row,h,runtime,live,get))));
  const status=checks.some(x=>x.status==="unmet")?"unmet":checks.length&&checks.every(x=>x.status==="met")?"met":"unknown";
  return {...base,status,finalized:live,checked_at:runtime.now,checks};
}
