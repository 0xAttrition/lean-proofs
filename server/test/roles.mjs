// Only the fixture server and loopback mock RPC see these requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIRST } from "../../web/src/firstVault.js";
import { randomBytes } from "node:crypto";
import { workerAccess, workerRoute } from "../roles.mjs";
import { boot, api, gz, TOKEN } from "./harness.mjs";
import { addr } from "./world.mjs";
import { toyStatement, pkgTar } from "./tar.mjs";
import { award, decodeIx } from "../../web/src/market.js";

const build = randomBytes(32).toString("hex"), sign = randomBytes(32).toString("hex");
const env = { CLUSTER:"mainnet-beta", DEVNET_RPC_URL:"http://127.0.0.1:1", ALLOW_LIST:"open",
  LPM_PROFILE:"offhost-mainnet", CHECKER_TOKEN:"", CHECKER_BUILD_TOKEN:build, CHECKER_SIGN_TOKEN:sign };
const auth = value => ({headers:{authorization:"Bearer " + value}});
const market = addr("market"), config = addr("config");
const access = patch => workerAccess({...env,...patch},"mainnet-beta",market,config);
for (const patch of [{CHECKER_SIGN_TOKEN:build},{CHECKER_BUILD_TOKEN:undefined},{CHECKER_SIGN_TOKEN:"x"},
  {CHECKER_TOKEN:sign},{ALLOW_LIST:""},{LPM_PROFILE:""},{CRANK_KEY:"unset"},{BUYBACK_KEY:"unset"},
  {CHECKER_KEY:market},{CHECKER_BUILD_TOKEN:".".repeat(50)},{MARKET_SUPERSEDED:"x"}]) assert.throws(() => access(patch));
assert.throws(() => workerAccess(env,"devnet",market,config));
const roles = access();
assert.equal(roles.identify(null),null);
assert.equal(roles.identify("Bearer " + build),"build");
assert.equal(roles.identify("Bearer " + sign),"sign");
const id = "4e60a8772abbe473", file = "f".repeat(64), blob = "b".repeat(64);
const job = {role:"build",state:"taken",archive_sha256:file,export_sha256:blob};
const request = (role,method,path) => workerRoute(role,method,new URL(path,"https://example.invalid"),
  new Map([[id,job]]),new Map());
for (const role of ["build","sign"]) {
  for (const path of ["allow","faucet","programs"]) for (const method of ["GET","POST","PUT"])
    assert(!request(role,method,"/internal/" + path));
  assert.equal(request(role,"GET","/internal/files/"+file),role === "build");
  assert(!request(role,"GET","/internal/files/"+blob));
  assert.equal(request(role,"POST","/internal/jobs/"+id+"/export"),role === "build");
  assert(!request(role,"POST","/internal/jobs/"+id+"/result"));
}
job.role = "sign";
assert(request("sign","GET","/internal/files/"+blob));
assert(request("sign","POST","/internal/jobs/"+id+"/result"));
job.state = "done";
assert(!request("sign","GET","/internal/files/"+blob));
const fields = { market,config,checker:addr("checker"),bounty:addr("bounty"),payee:addr("payee"),
  index:5,commitment:file,verdictHash:blob };
for (const expectedExpiry of [undefined,1876612220]) {
  const ix = award({...fields,expectedExpiry});
  const keys = ix.keys.map(k=>k.pubkey), decoded = decodeIx(ix.data,keys);
  assert.equal(ix.data.length,expectedExpiry ? 77 : 69);
  assert.equal(decoded.name,"Award");
  assert.equal(decoded.expectedExpiry,expectedExpiry);
  assert.equal(decoded.accounts.payee,fields.payee);
  assert.equal(decoded.commitment,file);
  assert.equal(decodeIx(ix.data.slice(0,-1),keys),null);
}
for (const expectedExpiry of [0,-1,0.3,NaN,"",null,Number.MAX_SAFE_INTEGER+1]) assert.throws(() => award({...fields,expectedExpiry}));
const h = await boot({env,port:18831});
try {
  const who = "/internal/role";
  assert.equal((await api(h,who)).status,404);
  for (const [role,t] of [["build",build],["sign",sign]]) {
    const resp = await api(h,who,auth(t));
    assert.equal(resp.status,200);
    assert.deepEqual(resp.json,{role,cluster:env.CLUSTER,market_program:h.market,config:h.config});
    assert.equal((await api(h,"/internal/jobs?role="+(role === "build" ? "sign" : "build"),auth(t))).status,404);
    assert.equal((await api(h,"/internal/programs",{...auth(t),method:"PUT"})).status,404);
  }
  const statement = toyStatement();
  statement["bounty.json"] = JSON.stringify({...JSON.parse(statement["bounty.json"]),cluster:env.CLUSTER});
  assert.equal((await api(h,"/api/statements",gz(pkgTar(statement)))).status,403);
  const pkg = readFileSync(new URL("../../market-challenges/RequireSolvent.tar.gz",import.meta.url));
  const {instant}=(await api(h,"/api/config")).json;
  assert.equal(instant.package_sha256,FIRST.archiveSha256);
  assert.equal(instant.submission_enabled,false);
  assert.equal((await api(h,"/api/submissions/"+instant.bounty+"/0/archive",gz(Buffer.alloc(0)))).status,403);
  const r = await api(h,"/api/statements",gz(pkg));
  assert.equal(r.status,200);
  const j = (await api(h,"/internal/jobs?role=sign&limit=20",auth(sign))).json.jobs.find(j=>j.type==="preflight");
  assert.equal(j?.statement_file,FIRST.archiveSha256);
  assert.equal(j?.statement_hash,FIRST.statementHash);
  const path = "/internal/files/" + j.statement_file;
  assert.equal((await api(h,path,auth(build))).status,404);
  const accepted = await fetch(h.base+path,auth(sign));
  assert.deepEqual(Buffer.from(await accepted.arrayBuffer()),pkg);
  assert.equal((await api(h,"/internal/jobs/"+j.id+"/result",{...auth(build),method:"POST"})).status,404);
  console.log("Worker role checks, leased files, API isolation and both Award encodings passed");
} finally { h.stop(); }
const old = await boot({env:{LPM_PROFILE:"devnet-archive"},port:18832});
try {
  const c = (await api(old,"/api/config")).json;
  assert(c.archived && c.checking==="allow-list");
  for (const path of ["/api/statements","/api/submissions/"+market+"/0/archive","/api/programs","/api/faucet","/api/proofs/"+"0".repeat(64)]) {
    assert.equal((await api(old,path,gz(Buffer.alloc(0)))).status,403);
  }
  for (const role of ["build","sign"]) {
    assert.equal((await api(old,"/internal/jobs?role="+role,auth(TOKEN))).status,404);
  }
  assert.equal((await api(old,"/api/bounties?state=closed")).status,200);
  console.log("Read-only archive blocks direct uploads and job leases while retaining public history");
} finally { old.stop(); }
