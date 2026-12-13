// The site's addresses (web/src/routes.js, web/vercel.json, web/theme.js), without a browser:
//   node web/test/routes.mjs          every old hash route and the path it now is; what vercel.json serves and
//                                     redirects on each host (needs web/dist); the hand-over of what the old
//                                     address's browser remembered
//   LIVE=1 node web/test/routes.mjs   also asks the deployed hosts (proofs., farms., the vercel.app name)
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { pathOfHash, viewOfPath } from "../src/routes.js";
import { resolve, dist } from "./site.mjs";
import { ACTIVE_VAULT, resolveVault } from "../src/vaultRelease.js";

let failed = 0;
const check = (what, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${what}${!ok && detail ? ` (${detail})` : ""}`); };
const A = "3njEVuKyErGktSvog5Z8UAa9ivCaCStKPmSRPx9oVw4x", B = "JBCmQsRSeNFewSNagzpv87c3wivAwdqCtGmBHNy5yUMJ";

// old hash route → [new path, view, argument]
const OLD = [
  [`p/${A}`, `/p/${A}`, "program", A], [`p/${A}/devnet`, `/p/${A}/devnet`, "program", `${A}/devnet`], [`p/${A}/mainnet-beta`, `/p/${A}/mainnet-beta`, "program", `${A}/mainnet-beta`],
  ["farm", "/", "dir", null], ["farm/", "/", "dir", null], [`farm/${B}`, "/bounties/mine", "mine", null], [`farm/${B}/devnet`, "/bounties/mine", "mine", null],
  ["farm/open", "/", "dir", null], ["farm/open/mainnet-beta", "/", "dir", null],
  ["bounties", "/bounties", "browse", null], [`b/${B}`, `/bounties/${B}`, "bounty", B], ["post", "/bounties/post", "post", null], ["mine", "/bounties/mine", "mine", null],
  ["checker", "/checker", "checker", null], ["treasury", "/treasury", "treasury", null]];
for (const [h, p, v, a] of OLD) {
  const got = pathOfHash(h), view = got && viewOfPath(got);
  check(`#${h} → ${p} (${v})`, got === p && view[0] === v && view[1] === a, `${got} ${view}`);
}
check("places on the front page are not routes: #read, #assumptions, #list, no hash, and anything else", ["read", "assumptions", "list", "", "nonsense", "p/", "farm/../x", "b/<script>", "farms"].every((h) => pathOfHash(h) === null)
  && ["read", "assumptions", "list"].every((h) => viewOfPath("/", h).join() === `dir,${h}`) && viewOfPath("/", "").join() === "dir," && viewOfPath("/farms/").join() === "dir," && viewOfPath("/bounties/").join() === "browse,"
  && viewOfPath("/", "", true).join() === "launch," && viewOfPath("/new", "", true).join() === "launch,new" && viewOfPath("/mine/", "", true).join() === "launch,mine"
  && viewOfPath("/launch/abc/devnet", "", true).join() === "launch,abc/devnet" && viewOfPath("/farms", "", true)[0] === "launch");

// the launches (added 2026-12-11): /launch, /launch/new[/<cluster>], /launch/<launch>[/<cluster>]
const LAUNCHES = [["/launch", ""], ["/launch/", ""], ["/launch/new", "new"], ["/launch/new/mainnet-beta", "new/mainnet-beta"], [`/launch/${B}`, B], [`/launch/${B}/devnet`, `${B}/devnet`]];
check("the launch pages are paths of their own view, with what follows /launch/ as the argument", LAUNCHES.every(([p, a]) => viewOfPath(p).join() === `launch,${a}`) && pathOfHash("launch") === null);
// what each host answers (vercel.json): redirects, then the build's files, then the rewrites to the one page
const index = path.join(dist, "index.html"), PATHS = ["/", ...new Set(OLD.map((o) => o[1]).filter(p => p !== "/")), "/launch", "/launch/new", `/launch/${B}/devnet`];
for (const host of ["proofs.leanclient.app", "lean-proof-market.vercel.app"])
  check(`${host}: every page's path is the one page, the build's files are themselves, another path is not found, nothing redirects`,
    PATHS.every((p) => resolve(host, p)?.file === index) && ["app.js", "theme.js", "config.js", "logo.svg", "ui.css", "rocket.svg", "layers.svg", "sky.svg"].every((f) => resolve(host, `/${f}`)?.file === path.join(dist, f))
    && resolve(host, "/nothing") === null && resolve(host, "/farm") === null && resolve(host, "/p") === null);
check("launch.leanclient.app: every path is the launch app's one page, and the build's files are themselves",
  ["/", "/new", "/mine", "/check", "/7Xf3aBcDeFgHiJkLmNoPqRsTuVwXyZ123456789ab", "/launch/x/devnet"].every((p) => resolve("launch.leanclient.app", p)?.file === index) && resolve("launch.leanclient.app", "/app.js")?.file === path.join(dist, "app.js"));
check("The old farm browser and creation pages are gone. Old position links land in My activity.",
  ["/farms", "/farms/open", "/farms/open/devnet"].every(p => resolve("proofs.leanclient.app", p)?.redirect === "/")
  && resolve("proofs.leanclient.app", `/farms/${B}/devnet`)?.redirect === "/bounties/mine");
const canonical = "/bounties/" + resolveVault(ACTIVE_VAULT, "").bounty;
check("Only the published short links redirect to the enrolled mainnet vault",
  [canonical.slice(0,-3), "/bounties/solvency"].every(alias =>
    resolve("proofs.leanclient.app", alias)?.redirect === canonical &&
    resolve("launch.leanclient.app", alias)?.file === index) &&
  [canonical, canonical.slice(0,-4)].every(path => resolve("proofs.leanclient.app", path)?.file === index));
check("The AMM shortcut is available from both products", ["launch", "proofs"].every(host =>
  ["/amm", "/amm/"].every(route => resolve(host + ".leanclient.app", route)?.redirect === "https://amm.leanclient.app/")));
check("The AMM proofs page accepts both URL forms", ["/amm-v2", "/amm-v2/"].every(route =>
  resolve("proofs.leanclient.app", route)?.file === index && viewOfPath(route)[0] === "amm"));
check("launch agent guide and assets", resolve("launch.leanclient.app", "/agents")?.file === path.join(dist, "agents.html")
  && ["agents.js", "theme.js", "ui.css", "logo.svg"].every(f => resolve("launch.leanclient.app", "/" + f)?.file === path.join(dist, f)));
check("farms.leanclient.app: every path goes to the same path of proofs.leanclient.app; the front page (whose hash no server sees) is served with its files, and its first script sends the visitor on",
  PATHS.slice(1).concat(["/anything/else", "/x.js", "/p/theme.js"]).every((p) => { const r = resolve("farms.leanclient.app", p); return r?.redirect === `https://proofs.leanclient.app${p}` && r.status === 307; })
  && resolve("farms.leanclient.app", "/")?.file === index && ["app.js", "theme.js", "config.js", "logo.svg", "ui.css", "rocket.svg", "layers.svg", "sky.svg"].every((f) => resolve("farms.leanclient.app", `/${f}`)?.file === path.join(dist, f)));

// theme.js on the old address, then on the new one: where the visitor is sent and what goes along
const themeJs = readFileSync(path.join(dist, "theme.js"), "utf8");
function visit(url, stored) {
  const u = new URL(url), ls = new Map(Object.entries(stored)); let sent = null;
  const location = { hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash, replace: (x) => { sent = x; } };
  const history = { replaceState: (_s, _t, x) => { const n = new URL(x, u); location.pathname = n.pathname; location.hash = n.hash; } };
  const localStorage = { get length() { return ls.size; }, key: (i) => [...ls.keys()][i], getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => void ls.set(k, String(v)) };
  const document = { documentElement: { dataset: {} } };
  vm.runInNewContext(themeJs, { location, history, localStorage, document });
  return { sent, at: location.pathname + location.hash, stored: Object.fromEntries(ls), theme: document.documentElement.dataset.theme };
}
const W = "GDFtTEeHXfpVWEXmMeuJUGm2aKMrJjJK22mckosvH29j", now = Math.floor(Date.now() / 1000), pend = [{ bounty: B, index: 3, sha256: "ab".repeat(32), t: now - 60 }];
const oldStore = { theme: "night", "lpm.wallet": "Phantom", [`farm.positions.mainnet-beta.${W}`]: JSON.stringify([A, B]), [`farm.positions.devnet.${W}`]: JSON.stringify([B]), "lpm.pending": JSON.stringify(pend), other: "not handed over" };
for (const [h, p] of [["", "/"], ...OLD.map((o) => [`#${o[0]}`, o[1]])]) {
  const bare = visit(`https://farms.leanclient.app/${h}`, {}), full = visit(`https://farms.leanclient.app/${h}`, oldStore);
  // arriving: theme.js takes in what was handed over and leaves the old hash; app.js (pathOfHash) makes it the path
  const land = (sent) => { const a = visit(sent, { [`farm.positions.mainnet-beta.${W}`]: JSON.stringify([W]) }), hash = a.at.slice(a.at.indexOf("#") + 1); return { ...a, path: a.at.includes("#") ? pathOfHash(hash) || a.at : a.at }; };
  const a = bare.sent && land(bare.sent), b = full.sent && land(full.sent);
  check(`farms.leanclient.app/${h} → proofs.leanclient.app${p}${h === "" || h === "#farm" ? ", and what the old address remembered goes along (positions kept beside the new address's own, theme, wallet, pending notes; nothing else)" : ""}`,
    bare.sent === `https://proofs.leanclient.app/${h}` && a.path === p && b.path === p && new URL(full.sent).origin === "https://proofs.leanclient.app" && !full.sent.includes("not handed over")
    && b.stored[`farm.positions.mainnet-beta.${W}`] === JSON.stringify([A, B, W]) && b.stored[`farm.positions.devnet.${W}`] === JSON.stringify([B]) && b.stored.theme === "night" && b.theme === "night"
    && b.stored["lpm.wallet"] === "Phantom" && b.stored["lpm.pending"] === JSON.stringify(pend) && !("other" in b.stored), `${bare.sent} ${a?.path} ${b?.path} ${JSON.stringify(b?.stored)}`);
}
{ // what a crafted link can do on arrival: nothing but add well-formed addresses behind the browser's own
  const evil = { theme: "<img>", "lpm.wallet": "x".repeat(200), "farm.positions.mainnet-beta.nonsense": JSON.stringify([A]), [`farm.positions.mainnet-beta.${W}`]: JSON.stringify(["<b>", 7, A, ...Array(80).fill(B)]), "lpm.pending": JSON.stringify([{ bounty: "<x>", index: 1, sha256: "zz", t: now }, { bounty: B, index: 1, sha256: "cd".repeat(32), t: now - 90000 }]), "lpm.other": "1" };
  const own = Array.from({ length: 50 }, (_, i) => `${"1".repeat(31)}${"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[i]}1`);
  const r = visit(`https://proofs.leanclient.app/#farm~h=${encodeURIComponent(JSON.stringify(evil))}`, { theme: "blue", [`farm.positions.mainnet-beta.${W}`]: JSON.stringify(own) });
  check("a crafted hand-over changes no theme, sets no odd key or value, and cannot push out the positions this browser remembers", r.at === "/#farm" && r.stored.theme === "blue" && !("lpm.wallet" in r.stored) && !("lpm.other" in r.stored)
    && !("farm.positions.mainnet-beta.nonsense" in r.stored) && r.stored[`farm.positions.mainnet-beta.${W}`] === JSON.stringify(own) && r.stored["lpm.pending"] === "[]", JSON.stringify(r));
  const junk = visit("https://proofs.leanclient.app/#~h=%7Bnot json", { theme: "night" });
  check("a broken hand-over is dropped and the page opens", junk.at === "/" && junk.theme === "night");
}

if (process.env.LIVE) {
  const ask = async (url) => { const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20000) }); return { status: r.status, to: r.headers.get("location"), csp: r.headers.get("content-security-policy"), type: r.headers.get("content-type") || "", body: r.status === 200 ? await r.text() : "" }; };
  for (const host of ["proofs.leanclient.app", "lean-proof-market.vercel.app"]) {
    const rs = await Promise.all(PATHS.map((p) => ask(`https://${host}${p}`))), nf = await ask(`https://${host}/nothing`);
    check(`live ${host}: every page's path answers 200 with the page (Lean Proofs) and the CSP; another path 404`, rs.every((r) => r.status === 200 && /<title>Lean Proofs/.test(r.body) && /script-src 'self'/.test(r.csp || "") && r.type.includes("text/html")) && nf.status === 404, rs.map((r) => r.status).join());
  }
  const rs = await Promise.all(PATHS.slice(1).map((p) => ask(`https://farms.leanclient.app${p}`))), front = await ask("https://farms.leanclient.app/"), th = await ask("https://farms.leanclient.app/theme.js");
  check("live farms.leanclient.app: every path redirects to the same path of proofs.leanclient.app; the front page and theme.js are served (the hand-over)", rs.every((r, i) => [307, 308].includes(r.status) && r.to === `https://proofs.leanclient.app${PATHS[i + 1]}`)
    && front.status === 200 && /src="\/theme\.js"/.test(front.body) && th.status === 200 && th.body.includes('location.hostname === "farms.leanclient.app"'), rs.map((r) => `${r.status} ${r.to}`).join("; "));
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
