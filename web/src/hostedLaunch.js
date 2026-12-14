import { readFileSync } from "node:fs";
import { launchTools } from "./mcp.js";

const win = {};
new Function("window", readFileSync(new URL("../config.js", import.meta.url), "utf8"))(win);
const { launches: pins, verify } = win.LPM;
const nodes = Object.fromEntries(Object.entries(verify).map(([c, urls]) =>
  [c, urls.filter(u => u.startsWith("https://"))]));
export const containsEndpoint = body => Object.values(nodes).flat().some(url => body.includes(url));

export const tools = launchTools({ pins, verify: nodes, allowCustomRpc: false,
  fetchFn: async (url, opts) => {
    // Provider errors can echo portions of a private endpoint.
    try {
      const r = await fetch(url, { ...opts, redirect: "error", signal: opts.signal || AbortSignal.timeout(12000) });
      if (!r.ok) throw Error();
      const data = await r.json();
      if (data?.error) throw Error();
      return { ok: true, status: r.status, json: async () => data };
    } catch { throw Error("RPC unavailable"); }
  } });
