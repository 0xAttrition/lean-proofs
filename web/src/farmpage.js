// Reference metadata retained for existing positions and the program directory.
import * as FV from "./farmverify.js";

/** Mints this page names: mainnet's by these addresses and nothing else; every other mint is shown by its address
 * and marked unverified (a token's own name is whatever its maker wrote). */
export const VERIFIED = { "mainnet-beta": { B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111: "$LEAN", LSoLDHpfdqaM4DSe76EX5Yj72ZT14UgLQFb7964QCib: "lSOL",
  So11111111111111111111111111111111111111112: "SOL", EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC" } };
/** The clusters the reference farm is on, mainnet first: [{ cluster, program, superseded, token2022, demo, stake_mint,
 * reward_mint, faucet }]. The programs are the ones pinned in config.js (`pins`, FV.pinnedFarm); of the backend's
 * /api/config `farm` only hints are taken (the demo farm, devnet's test mints, the faucet), only on devnet, and only
 * when the backend names the pinned program. */
export function farmClusters(pins, api) {
  return Object.keys(pins || {}).map((cluster) => {
    const p = FV.pinnedFarm(pins, cluster, api);
    if (!p.program) return null;
    const named = api?.farm?.clusters?.[cluster], hints = cluster !== "mainnet-beta" && named?.program === p.program ? { demo: named.demo || null, stake_mint: named.stake_mint || null, reward_mint: named.reward_mint || null, faucet: !!named.faucet } : {};
    return { cluster, ...hints, program: p.program, superseded: p.superseded, token2022: p.token2022, problem: p.problem };
  }).filter(Boolean).sort((a, b) => (b.cluster === "mainnet-beta") - (a.cluster === "mainnet-beta"));
}
/** A mint's name for the page: [text, verified]. */
export function nameOf(mint, cluster, cfg) {
  if (!mint) return ["–", false];
  const v = VERIFIED[cluster]?.[mint];
  if (v) return [v, true];
  if (cfg && mint === cfg.stake_mint) return ["test stake token", true];
  if (cfg && mint === cfg.reward_mint) return ["test reward token", true];
  return [`${mint.slice(0, 4)}…${mint.slice(-4)} (unverified)`, false];
}
