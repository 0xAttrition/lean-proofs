// The site's addresses. Pages are real paths (the History API; vercel.json rewrites them to the one page):
//   /                                   the directory (/#read, /#assumptions, /#list: places on it)
//   /p/<address>[/<cluster>]            a program
//   /directory/submit, /proofs/<id>     free publication and signed receipt
//   /farms and /farms/open are retired. Existing positions live under My activity.
//   /bounties, /bounties/<address>, /bounties/post, /bounties/mine
//   /checker, /treasury
//   /launch, /launch/new[/<cluster>], /launch/<launch>[/<cluster>]   the fair-presale launches (launchpage.js)
// Until 2026-12-09 they were hash routes (#p/…, #farm/…, #b/…, #bounties, #post, #mine, #checker, #treasury), and
// links to those were posted: `pathOfHash` gives the path each of them now is.

/** An old hash route (without its `#`) → the path it is now; null: not a route (a place on the front page, or nothing). */
export function pathOfHash(h) {
  h = String(h || "").replace(/\/+$/, "");
  if (!/^[A-Za-z0-9/-]+$/.test(h) || h.includes("//")) return null;
  if (h.startsWith("b/")) return `/bounties/${h.slice(2)}`;
  if (h.startsWith("p/")) return `/${h}`;
  if (h === "farm" || h === "farm/open" || h.startsWith("farm/open/")) return "/";
  if (h.startsWith("farm/")) return "/bounties/mine";
  return { bounties: "/bounties", post: "/bounties/post", mine: "/bounties/mine", checker: "/checker", treasury: "/treasury" }[h] || null;
}

/** A path (and the hash beside it, without `#`) → [view, argument]. On the launch app's own host (launch.leanclient.app,
 * `launchHost`) every path is a launch page: `/`, `/new`, `/mine`, `/check`, `/<launch>`; an old `/launch/…` link too. */
export function viewOfPath(pathname, hash = "", launchHost = false) {
  const p = String(pathname || "/").replace(/\/+$/, "").slice(1), [head, ...rest] = p.split("/"), arg = rest.join("/");
  if (launchHost) return ["launch", head === "launch" || head === "presales" ? arg : p];
  if (head === "amm-v2" && !arg) return ["amm",null];
  if (head === "p" && arg) return ["program", arg];
  if (p === "invariants") return ["invariants",null];
  if (p === "directory/submit") return ["free", null];
  if (head === "proofs" && /^[0-9a-f]{64}$/.test(arg)) return ["free", arg];
  if (head === "farms" && arg && rest[0] !== "open") return ["mine", null];
  if (head === "launch") return ["launch", arg];
  if (head === "bounties") return !arg ? ["browse", null] : arg === "post" || arg === "mine" ? [arg, null] : ["bounty", arg];
  if ((head === "checker" || head === "treasury") && !arg) return [head, null];
  return ["dir", ["read", "assumptions", "list"].includes(hash) ? hash : null];
}

/** The pages' titles, by view. */
export const TITLES = { amm:"Lean AMM v2 · Lean Proofs", dir: "Lean Proofs · Solana proof directory", program: "Program · Lean Proofs",
  invariants:"Invariant proposals · Lean Proofs",
  free: "Submit a proof · Lean Proofs",
  browse: "Bounties · Lean Proofs", bounty: "Bounty · Lean Proofs", post: "Post a bounty · Lean Proofs", mine: "My activity · Lean Proofs", checker: "Checker · Lean Proofs", treasury: "Treasury · Lean Proofs", launch: "Launches · Lean Proofs" };
/** The launch app's title (launch.leanclient.app). */
export const LAUNCH_TITLE = "Lean Launch · fair presales on Solana";

// On the main site the swap, presales and proof directory have separate page
// entries. Keep History API navigation inside the app which owns the link.
export const clientSite = globalThis.location?.hostname === "leanclient.app";
export const directoryHome = clientSite ? "/proofs" : "/";
export const presalesHome = clientSite ? "/presales" : "https://launch.leanclient.app";
export function ownsPath(path,launch) {
  return launch ? /^\/presales(?:\/|$)/.test(path) :
    /^\/(?:proofs|p|bounties|invariants|checker|treasury|amm-v2|directory\/submit)(?:\/|$)/.test(path);
}
