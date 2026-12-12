// The build worker sees only the inputs to its own leased jobs and can
// upload an export. Only the independent signer publishes a verdict.
import { timingSafeEqual } from "node:crypto";
import { isKey } from "../web/src/market.js";

const matches = (h, token) => {
  if (!token || typeof h !== "string") return false;
  const got = Buffer.from(h), want = Buffer.from("Bearer " + token);
  return got.length === want.length && timingSafeEqual(got,want);
};

export function workerAccess(env, cluster, market, config) {
  const legacy = env.CHECKER_TOKEN || "", build = env.CHECKER_BUILD_TOKEN, sign = env.CHECKER_SIGN_TOKEN;
  const offhost = env.LPM_PROFILE === "offhost-mainnet";
  if (env.LPM_PROFILE==="devnet-archive") {
    if (cluster!=="devnet" || build || sign) throw Error("The archive profile is limited to devnet.");
    return { archived:true, scoped:false, identify:h=>matches(h,legacy)?"archive":null };
  }
  if (env.LPM_PROFILE && !offhost) throw Error("Unsupported API profile.");
  if (!offhost) {
    if (build || sign || (cluster === "mainnet-beta" && (market || config || legacy)))
      throw Error("Mainnet worker access needs the offhost-mainnet profile and separate role credentials.");
    return { identify: h => matches(h,legacy) ? "legacy" : null, scoped:false };
  }
  if (cluster !== "mainnet-beta" || !isKey(market) || !isKey(config) || market === config ||
      env.ALLOW_LIST !== "open" || legacy || build === sign || env.BUYBACK_KEY || env.CRANK_KEY || env.CHECKER_KEY ||
      env.MARKET_SUPERSEDED || ![build,sign].every(t => typeof t === "string" && /^[A-Za-z0-9_-]{43,192}$/.test(t)))
    throw Error("Invalid off-host market, access policy or role credentials.");
  return { scoped:true, identify: h => {
    const b = matches(h,build), s = matches(h,sign);
    return b ? "build" : s ? "sign" : null;
  } };
}

export function workerRoute(role, method, url, jobs, statements) {
  if (role === "archive") return ["/internal/programs","/internal/faucet"].includes(url.pathname);
  if (role === "legacy") return url.pathname !== "/internal/role";
  if (role !== "build" && role !== "sign") return false;
  const path = url.pathname;
  if (method === "GET") {
    if (path === "/internal/role") return true;
    if (path === "/internal/jobs") return url.searchParams.get("role") === role;
    const sha = /^\/internal\/files\/([a-f0-9]{64})$/.exec(path)?.[1];
    if (!sha) return false;
    for (const j of jobs.values()) {
      if (j.role !== role || j.state !== "taken") continue;
      if (sha === j.archive_sha256 || sha === (j.package_sha256 ?? statements.get(j.statement_hash)?.packageSha256)) return true;
      if (role === "sign" && (sha === j.export_sha256 || sha === j.log_sha256)) return true;
    }
    return false;
  }
  if (method !== "POST") return false;
  const post = /^\/internal\/jobs\/([a-f0-9]{16})\/(export|result)$/.exec(path);
  if (!post || post[2] !== (role === "build" ? "export" : "result")) return false;
  const job = jobs.get(post[1]);
  return job?.role === role && (job.state === "taken" || (role === "sign" && job.state === "done"));
}
