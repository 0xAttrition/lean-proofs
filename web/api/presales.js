import { tools, containsEndpoint } from "../src/hostedLaunch.js";

// No input, connected wallet, or caller-supplied network. Only the public
// summary is cacheable. Leave errors out of both the cache and the response.
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "https://leanclient.app");
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  try {
    const data = await tools.previewPresales();
    if (containsEndpoint(JSON.stringify(data))) throw Error();
    res.setHeader("Cache-Control", "public, max-age=10, s-maxage=30");
    return res.status(200).json(data);
  } catch {
    return res.status(503).json({ error: "Presale data unavailable" });
  }
}
