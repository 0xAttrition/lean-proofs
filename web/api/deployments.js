// A bounded public history of finalized top-level loader instructions.
// Read only the ProgramData address derived for a listed mainnet program.
import {readFileSync} from "node:fs";
import {listedProgram,mainnetAddress} from "../src/directoryRead.js";
import {b58decode,b58encode,findProgramAddress,key} from "../src/market.js";

const loader="BPFLoaderUpgradeab1e11111111111111111111111";
const win={};
new Function("window",readFileSync(new URL("../config.js",import.meta.url),"utf8"))(win);
const nodes=win.LPM.verify["mainnet-beta"].filter(x=>x.startsWith("https://"));
const limit=10;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const validSig=s=>{
  try { return typeof s==="string" && s.length<=88 && b58decode(s).length===64 && b58encode(b58decode(s))===s; }
  catch { return false; }
};
const programData=p=>findProgramAddress([key(p)],loader)[0];
export function decodeEvents(tx,entry,program) {
  const msg=tx?.transaction?.message;
  if(!positive(entry?.slot)||entry.slot!==tx?.slot||entry.err!==null||tx.meta?.err!==null||
      !validSig(entry.signature)||entry.signature!==tx.transaction?.signatures?.[0]||
      !Array.isArray(msg?.accountKeys)||!Array.isArray(msg.instructions)) throw Error("Unconfirmed transaction");
  const keys=[...msg.accountKeys,...tx.meta.loadedAddresses?.writable||[],...tx.meta.loadedAddresses?.readonly||[]];
  const pd=programData(program), events=[];
  for (const ix of msg.instructions) {
    if(keys[ix.programIdIndex]!==loader || !Array.isArray(ix.accounts) || typeof ix.data!=="string" || ix.data.length>20)continue;
    const b=Buffer.from(b58decode(ix.data));
    if(b.length<4)continue;
    const tag=b.readUInt32LE(), a=ix.accounts.map(i=>keys[i]);
    let type=null;
    if(tag===2 && b.length===12 && a[1]===pd && a[2]===program)type="deploy";
    if(b.length===4 && a[0]===pd){
      if(tag===3 && a[1]===program)type="upgrade";
      if(tag===4 || tag===7)type="authority";
      if(tag===5 && a[3]===program)type="close";
    }
    if(type)events.push({type,slot:tx.slot,signature:entry.signature,at:positive(tx.blockTime)?tx.blockTime:null});
  }
  return events;
}
export async function getHistory(p,call) {
  const program=p.address, pd=programData(program);
  if(p.facts?.programdata!==pd)throw Error("Missing ProgramData");
  const entries=await call("getSignaturesForAddress",[pd,{commitment:"finalized",limit:limit+1}]);
  if(!Array.isArray(entries))throw Error("Missing history");
  let partial=entries.length>limit;
  const events=[], seen=new Set();
  const rows=entries.slice(0,limit).filter(x=>x?.err===null && validSig(x.signature));
  for(let i=0;i<rows.length;i+=3){
    const batch=await Promise.all(rows.slice(i,i+3).map(async entry=>{
      try {
        const tx=await call("getTransaction",[entry.signature,{commitment:"finalized",encoding:"json",maxSupportedTransactionVersion:0}]);
        const found=decodeEvents(tx,entry,program);
        if(!found.length)partial=true;
        return found;
      } catch {partial=true;return [];}
    }));
    for(const event of batch.flat()) {
      const id=event.signature+event.type;
      if(!seen.has(id))events.push(event);
      seen.add(id);
    }
  }
  if(!events.some(e=>e.type==="deploy"))partial=true;
  return {program,cluster:"mainnet-beta",events,partial};
}
export default async function history(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Access-Control-Allow-Origin","https://leanclient.app");
  res.setHeader("X-Content-Type-Options","nosniff");
  const fail=n=>res.status(n).json({error:"Deployment history unavailable."});
  if(req.method!=="GET"){res.setHeader("Allow","GET");return fail(405);}
  const program=req.query?.program;
  if(!mainnetAddress(program))return fail(400);
  try {
    const p=await listedProgram(program);
    if(!p)return fail(404);
    const timeout=AbortSignal.timeout(9000);
    const call=async(method,params)=>{
      for(const node of nodes)try {
        const r=await fetch(node,{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),redirect:"error",credentials:"omit",signal:timeout});
        if(!r.ok)continue;
        const j=await r.json();
        if(j?.id===1&&!j.error&&j.result!=null)return j.result;
      }catch{}
      throw Error("No history response");
    };
    const result=await getHistory(p,call);
    res.setHeader("Cache-Control","public, max-age=120, s-maxage=300, must-revalidate");
    return res.status(200).json(result);
  } catch {return fail(503);}
}
