// Validate the public settings against the same pinned identities used at runtime.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACTIVE_VAULT, resolveVault, publicPin } from "../src/vaultRelease.js";

const read = name => readFileSync(new URL("../"+name,import.meta.url),"utf8");
const w = {};
new Function("window",read("config.js"))(w);
const cfg = w.LPM;
const pin = publicPin(resolveVault(ACTIVE_VAULT,cfg.api));
assert.equal(cfg.api,"https://leanclient.app");
assert.equal(cfg.cluster,"mainnet-beta");
assert.equal(cfg.markets.devnet,null);
assert.deepEqual(cfg.markets[cfg.cluster],{program:pin.market,config:pin.config,mint:pin.mint});
for(const name of ["index.html","proof-agents.html"]) assert(read(name).includes(cfg.api+"/api/config"));
const {rewrites}=JSON.parse(read("vercel.json"));
for (const path of ["/api/config","/api/bounties","/api/bounties/:address"]) {
  const rule=rewrites.find(r=>r.source===path);
  assert.deepEqual(rule.has,[{type:"host",value:"proofs.leanclient.app"}]);
  assert.equal(rule.destination,cfg.api+path);
}
console.log("Browser, mainnet vault and proof host discovery settings agree.");
