import { handleMcp } from "../src/mcp.js";
import { tools, containsEndpoint } from "../src/hostedLaunch.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const fail = (status, code, message) => res.status(status).json({ jsonrpc: "2.0", id: null, error: { code, message } });
  if (req.headers.origin && req.headers.origin !== "https://launch.leanclient.app") return fail(403,-32600,"Origin refused");
  if (req.method !== "POST") { res.setHeader("Allow","POST"); return res.status(405).end(); }
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return fail(415,-32600,"Expected JSON");
  let msg = req.body;
  try {
    const raw = typeof msg === "string" ? msg : JSON.stringify(msg);
    if (Buffer.byteLength(raw) > 32768) return fail(413,-32600,"Request too large");
    msg = JSON.parse(raw);
  } catch { return fail(400,-32700,"Invalid JSON"); }
  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
      ("id" in msg && !["string","number"].includes(typeof msg.id))) return fail(400,-32600,"Invalid request");
  try {
    const out = await handleMcp(tools, msg);
    if (!out) return res.status(202).end();
    const body = JSON.stringify(out);
    if (containsEndpoint(body)) return fail(500,-32603,"Node response withheld");
    return res.status(200).json(out);
  } catch { return fail(500,-32603,"Tool unavailable"); }
}
