// Dedicated mainnet volume. A single backend replica owns this journal.
// Related changes share one flushed record. Detect damaged or misplaced rows
// on replay. A hash chain cannot detect restoration of an entire old backup.
import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync,
  renameSync, statSync, writeFileSync } from "node:fs";
import { join,dirname } from "node:path";
import { createHash,randomBytes } from "node:crypto";

const encode = x=>JSON.stringify(x,(_,v)=>typeof v==="bigint" ? v.toString() : v);
const digest = x=>createHash("sha256").update(x).digest("hex");
function flush(path) {
  const fd=openSync(path,"r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function check(ok) { if (!ok) throw Error("Invalid vault state."); }

export function vaultJournal(directory,identity,post,apply) {
  const file=join(directory,"state.jsonl");
  const scope=digest(encode(identity));
  let bytesWritten=0,failed=false,loaded=false,index=0,last="0".repeat(64),funded=null;
  function protectedWrite(fn) {
    if (failed) throw Error("Vault storage is unavailable.");
    try { return fn(); }
    catch {
      failed=true;
      throw Error("Vault storage validation failed. Pause the API and inspect the original volume.");
    }
  }
  function consume(row) {
    const {data,hash}=row;
    check(data.v===1 && data.scope===scope && data.index===index && data.prev===last &&
      digest(encode(data))===hash && Array.isArray(data.events) &&
      (data.post===null || data.post===post) && (!funded || data.post===funded));
    if (index===0) check(data.events.length===0);
    for(const event of data.events) {
      check(event && typeof event.t==="string" && event.t.length>0);
      apply(event);
    }
    funded=data.post;
    last=hash;
    index++;
  }
  function append(events) {
    const data={v:1,scope,post,index,prev:last,events};
    const row={data,hash:digest(encode(data))};
    const line=encode(row);
    if (index) check(statSync(file).size===bytesWritten);
    appendFileSync(file,line+"\n",{mode:0o600,flush:true,flag:index?"a":"wx"});
    bytesWritten+=Buffer.byteLength(line)+1;
    if (index===0) flush(directory);
    // Apply the exact bytes read on restart, after the write succeeds.
    consume(JSON.parse(line));
  }
  function replay() {
    return protectedWrite(()=>{
      check(!loaded);
      if (existsSync(file)) {
        const raw=readFileSync(file,"utf8");
        bytesWritten=Buffer.byteLength(raw);
        check(raw.length>0 && raw.endsWith("\n"));
        for(const line of raw.slice(0,-1).split("\n")) consume(JSON.parse(line));
      }
      if (!index || (post && !funded)) append([]);
      loaded=true;
      return index;
    });
  }
  function record(events) {
    return protectedWrite(()=>{
      check(loaded && Array.isArray(events) && events.length>0);
      append(events);
    });
  }
  function move(from,to) {
    check(loaded && dirname(from)===dirname(to) && statSync(from).isFile());
    flush(from);
    renameSync(from,to);
    flush(dirname(to));
  }
  function put(path,bytes) {
    return protectedWrite(()=>{
      check(loaded);
      if (existsSync(path)) {
        check(readFileSync(path).equals(bytes));
        return;
      }
      const tmp=path+"."+randomBytes(12).toString("hex")+".part";
      writeFileSync(tmp,bytes,{flag:"wx",mode:0o600});
      move(tmp,path);
    });
  }
  return { replay,record,put,publish:(from,to)=>protectedWrite(()=>move(from,to)),
    healthy:()=>loaded && !failed };
}
