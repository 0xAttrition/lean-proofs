// A cacheable projection of public Directory records. No wallet parameter,
// proof source, arbitrary upstream paths, or user-controlled network.
import {ACTIVE_VAULT as release} from "../src/vaultRelease.js";

const origin=new Set(["https://leanclient.app","https://amm.leanclient.app"]);
const address=s=>typeof s==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const sig=s=>typeof s==="string"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s);
const hash=s=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const title=s=>typeof s==="string"?s.replace(/[\p{Cc}\p{Cf}]/gu," ").trim().slice(0,110):"";
const chain="mainnet-beta";
const demand=b=>{if(!b)throw Error("Incomplete activity")};
const time=s=>Number.isSafeInteger(s)&&s>0?s:0;

async function get(path,signal) {
  const response=await fetch(release.api+"/api/"+path,{signal,credentials:"omit",redirect:"error"});
  demand(response.ok&&response.body);
  const chunks=[];let size=0;
  for await (const b of response.body){
    size+=b.length;demand(size<=4*1024*1024);
    chunks.push(b);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export async function publicActivity(read=get){
  const signal=AbortSignal.timeout(9500), items=[],jobs=[],seen=new Set();
  let partial=false,success=0;
  const add=(key,row)=>{if(!seen.has(key)){seen.add(key);items.push(row)}};
  const paid=async()=>{
    const result=await read("bounties",signal);
    demand(Array.isArray(result.bounties));
    for(const b of result.bounties){
      if(b.market!==release.market||b.kind!=="sol"||!b.submissions)continue;
      demand(address(b.address));
      jobs.push(async()=>{
        const v=await read("bounties/"+b.address,signal);
        demand(v.address===b.address&&v.market===release.market&&v.kind==="sol"&&
          v.statement?.cluster===chain&&Array.isArray(v.submission_list));
        for(const x of v.submission_list){
          demand(address(x.prover)&&address(x.payee)&&Number.isSafeInteger(x.index)&&x.index>=0);
          const row={kind:"vault",id:v.address,index:x.index,title:title(v.statement.title),prover:x.prover,
            time:time(x.time),status:/^[a-z_]{1,25}$/.test(x.status)?x.status:"submitted"};
          const c=v.closed;
          if(x.status==="paid"){
            const releaseEvent=v.events?.find(e=>e.name==="Release"&&e.sig===c?.sig&&e.paid===c?.paid);
            if(v.state==="closed"&&c?.how==="released"&&sig(c.sig)&&v.award_index===x.index&&
               v.winner===x.payee&&releaseEvent&&typeof c.paid==="string"&&/^[1-9]\d{0,19}$/.test(c.paid)){
              row.payout={to:x.payee,lamports:c.paid,signature:c.sig};
            } else {partial=true;row.status="unconfirmed";}
          }
          add("b"+b.address+"/"+x.index,row);
        }
      });
    }
    success++;
  };
  const free=async()=>{
    const result=await read("programs?cluster="+chain,signal);
    demand(result.cluster===chain&&Array.isArray(result.programs));
    for(const p of result.programs){
      if(!p.free_count)continue;
      demand(p.cluster===chain&&address(p.address));
      jobs.push(async()=>{
        const {program}=await read("programs/"+p.address+"?cluster="+chain,signal);
        demand(program?.cluster===chain&&program.address===p.address&&Array.isArray(program.free_proofs));
        for(const f of program.free_proofs){
          if(f.state!=="accepted")continue;
          demand(f.program===p.address&&address(f.prover)&&hash(f.id)&&hash(f.statement_hash));
          add("f"+f.id,{kind:"free",id:f.id,program:p.address,prover:f.prover,time:time(f.created),status:"accepted",title:title(f.title)});
        }
      });
    }
    success++;
  };
  const guard=async job=>{try{await job()}catch{partial=true}};
  await Promise.all([guard(paid),guard(free)]);
  demand(success>0);
  if(jobs.length>40){partial=true;jobs.length=40;}
  const worker=async()=>{while(jobs.length)await guard(jobs.shift())};
  await Promise.all([worker(),worker(),worker(),worker()]);
  items.sort((a,b)=>b.time-a.time);
  return {cluster:chain,market:release.market,partial:partial||items.length>1000,items:items.slice(0,1000)};
}

export default async function handler(req,res){
  res.setHeader("Vary","Origin");
  res.setHeader("Cache-Control","no-store");
  if(req.headers.origin){
    if(!origin.has(req.headers.origin))return res.status(403).end();
    res.setHeader("Access-Control-Allow-Origin",req.headers.origin);
  }
  if(req.method!=="GET"||Object.keys(req.query||{}).length)return res.status(400).end();
  try{
    const data=await publicActivity();
    res.setHeader("Cache-Control","public, max-age=20, s-maxage=45");
    return res.status(200).json(data);
  }catch{return res.status(503).json({error:"Activity unavailable"})}
}
