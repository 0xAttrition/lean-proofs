// Read-only evidence for the exact executable. Directory and market tier
// data never feed this check or receive a new score as a result.
import { PublicKey } from "@solana/web3.js";
import { Buffer } from "buffer";
import { ammEvidence as e } from "./ammEvidence.js";

export const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const program = new PublicKey(e.program);
export const dataAddress = PublicKey.findProgramAddressSync([program.toBuffer()],loader)[0].toBase58();
const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const expectedAuthority = "FPgQsNzM9kyPYP9bVM5513mDJNbqKGLkAtirSGC9h37F";
const keyAt=(bytes,offset)=>new PublicKey(bytes.subarray(offset,offset+32)).toBase58();
const failed=status=>({status});

export async function inspectRelease([p,d]) {
  if (p===null && d===null) return failed("absent");
  if (!p || !d || p.owner!==loader.toBase58() || d.owner!==p.owner ||
    p.executable!==true || d.executable!==false) return failed("invalid");
  const bytes=Buffer.from(p.data), data=Buffer.from(d.data);
  if (bytes.length!==36 || bytes.readUInt32LE()!==2 || keyAt(bytes,4)!==dataAddress ||
      data.length<45 || data.readUInt32LE()!==3 || data[12]>1) return failed("invalid");
  const slot=String(data.readBigUInt64LE(4));
  const authority=data[12]===1 ? keyAt(data,13) : null;
  const capacity=data.length-45;
  if (capacity<e.size || data.subarray(45+e.size).some(Boolean)) return {status:"mismatch",slot,authority,capacity};
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",data.subarray(45,45+e.size))).toString("hex");
  const status=hash!==e.sha256?"mismatch":authority===null?"frozen":authority!==expectedAuthority?"authority":"match";
  return {status,hash,slot,capacity,authority};
}

async function single(endpoint,fetchFn) {
  const rpc=async (method,params=[])=>{
    const res=await fetchFn(endpoint,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),signal:AbortSignal.timeout(10000),cache:"no-store"});
    if (!res.ok) throw Error("Reader unavailable");
    const j=await res.json();
    if (j.error || !j.result) throw Error("Missing result");
    return j.result;
  };
  if (await rpc("getGenesisHash")!==genesis) return failed("cluster");
  const rows=await rpc("getMultipleAccounts", [[e.program,dataAddress],{commitment:"finalized",encoding:"base64"}]);
  if (!Array.isArray(rows.value) || rows.value.length!==2 || !Number.isSafeInteger(rows.context?.slot)) throw Error("Incomplete snapshot");
  const accounts=rows.value.map(a=>{
    if (a===null) return null;
    if (!Array.isArray(a?.data) || a.data[1]!=="base64" || typeof a.data[0]!=="string") throw Error("Incomplete account");
    const data=Buffer.from(a.data[0],"base64");
    if (data.toString("base64")!==a.data[0]) throw Error("Invalid account");
    return {owner:a.owner,executable:a.executable,data};
  });
  const result=await inspectRelease(accounts);
  return {result,slot:rows.context.slot,accounts};
}
export async function checkRelease(urls,fetchFn=fetch) {
  const answers=await Promise.allSettled([...new Set(urls||[])].map(u=>single(u,fetchFn)));
  const ok=answers.filter(x=>x.status==="fulfilled").map(x=>x.value);
  if (ok.some(x=>x.status==="cluster")) return failed("cluster");
  if (ok.length<2) return {status:"incomplete",count:ok.length,observation:ok[0]?.result?.status};
  const [first]=ok;
  const equal=(a,b)=>a===b || (a && b && a.owner===b.owner && a.executable===b.executable && a.data.equals(b.data));
  if (!ok.every(x=>x.accounts.every((acc,i)=>equal(acc,first.accounts[i])))) return failed("disagree");
  return {...first.result,count:ok.length,observed:Math.min(...ok.map(x=>x.slot))};
}
