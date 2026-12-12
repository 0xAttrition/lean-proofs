// The initial public SOL challenge. These public pins are reviewed with the release.
// The environment's published image digest is supplied separately at enrollment.
import { SOL, SYSTEM, isKey, canonicalBounty } from "./market.js";

export const FIRST = Object.freeze({
  environment: "lean-4.36.0-kit-0.2.0",
  programId: "E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs",
  statementHash: "3b30e16d30e8e47036c5ce97c11a7d020ccb9f45f27d843a92abc11c108f461f",
  archiveSha256: "4ed26ce295fdf02d8fd1a7db87f3144ffb3049ce2dee0f9d5c02ff28e2130e03",
  marketSha256: "75df0a68b74f59f6d97d6bc7b9f6d530d66362be63840eb53251f362946405f4",
  marketBytes: 28696,
  leanMint: "B2HU7PEkoKmhkMhfZa5tFN3YJdwLeLq6Fg85saoo111",
  gross: 1000000000n
});

export function firstVault(market,config,envHash) {
  if (![market,config].every(k=>typeof k==="string" && isKey(k) && k!==SYSTEM) || market===config ||
      typeof envHash!=="string" || !/^[0-9a-f]{64}$/.test(envHash) || /^0+$/.test(envHash))
    throw Error("Missing deployment pins for the SOL vault.");
  const statement = { market,config,kind:SOL,programId:FIRST.programId,buildHash:null,statementHash:FIRST.statementHash,envHash };
  return Object.freeze({ ...statement,...canonicalBounty(statement) });
}

export function matchesVault(p,b) {
  return !!p && !!b && p.address===b.address && b.config===p.config && b.programId===FIRST.programId &&
    b.buildHash===null && b.statementHash===FIRST.statementHash && b.envHash===p.envHash && b.kind===SOL &&
    b.delay===0 && !b.v1 && !b.v2 && Number.isSafeInteger(b.expiry) && b.expiry>0;
}
