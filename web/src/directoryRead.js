import {ACTIVE_VAULT as release} from "./vaultRelease.js";
import {validAddress} from "./sponsor.js";
import {SYSTEM} from "./market.js";

export const mainnetAddress = a => validAddress(a) && a !== SYSTEM;
export async function listedProgram(address, fetcher=fetch) {
  if (!mainnetAddress(address)) return null;
  const r = await fetcher(release.api+"/api/programs/"+address+"?cluster=mainnet-beta", {
    redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(5000)
  });
  if (r.status===404) return null;
  if (!r.ok) throw Error("Index unavailable");
  const {program:p} = await r.json();
  if(p?.address!==address || p.cluster!==release.cluster) throw Error("Index mismatch");
  return p;
}
