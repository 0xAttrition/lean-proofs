import { tools, containsEndpoint } from "../src/hostedLaunch.js";

// Only two fixed public views. No user addresses or provider selection.
// Concurrent cache misses on one instance share the same discovery scan.
let inFlight;
const directory = () => inFlight ??= tools.browsePresales().finally(()=>{inFlight=null;});
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "https://leanclient.app");
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  try {
    const index=req.query?.view==="index";
    const data = index ? await directory() : await tools.previewPresales();
    if (containsEndpoint(JSON.stringify(data))) throw Error();
    res.setHeader("Cache-Control", index ? "public, max-age=8, s-maxage=15, stale-while-revalidate=20" : "public, max-age=10, s-maxage=30");
    return res.status(200).json(data);
  } catch {
    return res.status(503).json({ error: "Presale data unavailable" });
  }
}
