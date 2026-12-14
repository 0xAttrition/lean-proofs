// Browse-only data. A snapshot can populate public cards while direct
// readers catch up. Never put it in the account reader, deployment cache,
// connected-wallet state, sale details or transaction builders.
import {Buffer} from "buffer";
import * as M from "./market.js";
import * as LV from "./launchverify.js";
import * as LM from "./launchmint.js";
import * as L from "./launch.js";

const mainnet="mainnet-beta", limit=2500, ageMs=90000, maxBytes=800000;
const ensure=x=>{if(!x)throw Error("Fair Launch index unavailable");};
const addressesOf=p=>p.programs.map(v=>v.program).sort();
const current=(obj,now)=>Number.isSafeInteger(obj?.at)&&obj.at<=now+15000&&obj.at>=now-ageMs;
const validAddress=s=>typeof s==="string" && s.length<=44 && M.isKey(s);

// The API scans only fixed launch programs. Include an address for every
// phase, even if a mint or vault couldn't be decoded. The browser retries
// those rows independently. Omit the preview entirely if it would be large.
export async function buildLaunchIndex(pin,addresses,reader) {
  ensure(pin.cluster===mainnet && pin.programs.length && addresses.length<=limit);
  const data={version:1,cluster:mainnet,at:Date.now(),programs:addressesOf(pin),addresses};
  if(!addresses.length || addresses.length>150)return data;
  const accounts=new Map();
  const read=async keys=>{
    const rows=await reader(keys);
    rows.forEach((a,i)=>{if(a)accounts.set(keys[i],a);});
    return rows;
  };
  try {
    const rows=await LV.readLaunches({read,pin,addresses});
    const items=rows.filter(r=>!r.error);
    if(!items.length)return data;
    const keep=new Set([LV.CLOCK]);
    for(const r of items){
      for(const k of [r.address,r.l.mint,r.l.vault,r.l.quoteVault])if(k)keep.add(k);
      r.name=LV.selfName(r.mintData,r.l.mint);
    }
    const packed=[];
    let bytes=0;
    for(const k of keep){
      const a=accounts.get(k);
      if(!a || a.executable || (bytes+=a.data.length)>maxBytes)return data;
      packed.push([k,a.owner,String(a.lamports),Buffer.from(a.data).toString("base64")]);
    }
    await LM.addMetaplexNames(reader,items).catch(()=>{});
    data.preview={accounts:packed,names:items.map(r=>[r.address,r.name?.name||"",r.name?.symbol||""])};
  }catch{ /* A failure to preview must not block address discovery. */ }
  return data;
}

export function indexAddresses(data,pin,now=Date.now()){
  ensure(pin.cluster===mainnet && data?.cluster===mainnet && data.version===1 &&
    current(data,now) && Array.isArray(data.programs) &&
    JSON.stringify(data.programs)===JSON.stringify(addressesOf(pin)));
  const a=data.addresses;
  ensure(Array.isArray(a) && a.length<=limit && a.every(validAddress) && new Set(a).size===a.length);
  return a;
}

export async function previewGroup(data,pin){
  const addresses=indexAddresses(data,pin);
  if(!addresses.length || !data.preview)return null;
  const {accounts,names}=data.preview;
  ensure(addresses.length<=150 && Array.isArray(accounts) && accounts.length<=1+4*addresses.length &&
    Array.isArray(names) && names.length<=addresses.length);
  const byKey=new Map(), labels=new Map();
  let bytes=0;
  for(const [key,owner,lamports,base64] of accounts){
    ensure(validAddress(key) && !byKey.has(key) && validAddress(owner) &&
      typeof base64==="string" && /^\d{1,20}$/.test(lamports));
    const raw=Buffer.from(base64,"base64");
    ensure((bytes+=raw.length)<=maxBytes);
    byKey.set(key,{owner,executable:false,lamports:BigInt(lamports),data:raw});
  }
  for(const [address,name,symbol] of names){
    ensure(typeof name==="string" && typeof symbol==="string");
    if(name||symbol)labels.set(address,{name:name.slice(0,64),symbol:symbol.slice(0,16)});
  }
  const clock=byKey.get(LV.CLOCK);
  ensure(clock?.owner==="Sysvar1111111111111111111111111111111111111" &&
    clock.data.length===40 && Math.abs(data.at/1000-LV.clockTime(clock))<90);
  const rows=await LV.readLaunches({pin,addresses,read:async keys=>keys.map(k=>byKey.get(k)||null)});
  const items=rows.filter(r=>!r.error);
  if(!items.length)return null;
  for(const r of items){
    ensure([L.ANNOUNCED,L.FINALIZED,L.RECLAIMED].includes(r.l.state) &&
      r.l.hard>0n && r.l.soft>0n && r.l.tPresale>0n && r.l.decimals<=255);
    r.name=labels.get(r.address)||null;
  }
  return {cluster:mainnet,items,unread:rows.filter(r=>r.error),preview:true,at:data.at};
}

export async function fetchLaunchIndex(pin,fetchFn=fetch){
  const ctrl=new AbortController();
  // A cold function can take more than three seconds. Let it finish
  // instead of starting another full scan on the visitor's device.
  const timer=setTimeout(()=>ctrl.abort(),8000);
  try{
    const res=await fetchFn("/presales.json?view=index",{signal:ctrl.signal,redirect:"error"});
    ensure(res.ok && res.headers.get("content-type")?.includes("application/json"));
    const body=await res.text();
    ensure(body.length<1800000);
    const data=JSON.parse(body);
    indexAddresses(data,pin);
    return data;
  }finally{clearTimeout(timer);}
}
