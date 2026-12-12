// Local generated data only. No job or signing key is required.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync,
  mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { vaultJournal } from "../journal.mjs";

const temp=mkdtempSync(join(tmpdir(),"vault-log-"));
try {
  const file=join(temp,"state.jsonl"),scope={program:"test",config:"fixture"};
  const rows=[],journal=vaultJournal(temp,scope,null,r=>rows.push(r));
  assert(!journal.healthy());journal.replay();
  const batch=[{t:"rec",id:10},{t:"job",id:11,amount:10n}];
  journal.record(batch);
  const decoded=JSON.parse(JSON.stringify(batch,(_,v)=>typeof v==="bigint"?String(v):v));
  assert.deepEqual(rows,decoded);
  const second=[];
  const api=vaultJournal(temp,scope,"funded",r=>second.push(r));
  api.replay();
  assert(api.healthy());assert.deepEqual(second,decoded);
  api.record([{t:"job",id:12}]);
  const third=[];
  vaultJournal(temp,scope,"funded",r=>third.push(r)).replay();
  assert.deepEqual(third,[...decoded,{t:"job",id:12}]);
  for (const p of [null,"other"]) assert.throws(()=>vaultJournal(temp,scope,p,()=>{}).replay());
  assert.throws(()=>vaultJournal(temp,{program:"other"},"funded",()=>{}).replay());
  const original=readFileSync(file,"utf8");
  for(const broken of ["",original.slice(0,-1),original+"oops\n",original.replace('"id":11','"id":44'),
      original.split("\n").filter((_,i)=>i!==1).join("\n"),original+"\n"]) {
    writeFileSync(file,broken);
    const replay=vaultJournal(temp,scope,"funded",()=>{});
    assert.throws(()=>replay.replay());
    assert(!replay.healthy());
  }
  writeFileSync(file,original);
  const dst=join(temp,"asset"),bytes=Buffer.from("inert test data");
  api.put(dst,bytes);api.put(dst,bytes);
  assert.deepEqual(readFileSync(dst),bytes);
  const src=join(temp,"tmp");
  writeFileSync(src,"export fixture");
  api.publish(src,join(temp,"target"));
  assert.equal(readFileSync(join(temp,"target"),"utf8"),"export fixture");
  // A failed append must not affect visible state or allow later writes.
  renameSync(file,file+".original");mkdirSync(file);
  assert.throws(()=>api.record([{t:"job",id:99}]));
  assert(!api.healthy());assert(!second.some(e=>e.id===99));
  assert.throws(()=>api.put(dst,bytes));
  assert.throws(()=>api.record([{t:"job",id:100}]));
  console.log("Durable event batches, enrollment, restart, file publication and write failure checks passed");
} finally { rmSync(temp,{force:true,recursive:true}); }
