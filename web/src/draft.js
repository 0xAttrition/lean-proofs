import { isKey } from "./market.js";
import { MIN_SOL } from "./launch.js";
import { Buffer } from "buffer";

// Both entry points use whole lamports. Avoid floating-point comparisons even
// when the chosen limit differs from the hard cap by just one lamport.
export const CAP_PATTERN = "^(?:[0-9]+(?:[.][0-9]{1,9})?|[.][0-9]{1,9})$";
const solPattern = new RegExp(CAP_PATTERN);
function lamports(text) {
  if (typeof text !== "string" || text.length > 32 || !solPattern.test(text)) throw Error("Use a SOL decimal string with at most nine fractional digits.");
  const [whole, fraction = ""] = text.split(".");
  const value = BigInt((whole || "0") + fraction.padEnd(9, "0"));
  if (value >= (1n << 64n)) throw Error("SOL amount exceeds the lamport limit.");
  return value;
}
export function walletCapLamports(text, hard) {
  const cap = lamports(text);
  if (cap < MIN_SOL || cap > hard) throw Error("The wallet cap must be at least 0.01 SOL and no more than the hard cap.");
  return cap;
}

const fields = ["v","cluster","venue","fill","lp","lpTo","lpOther","tier","start","end","teamPct","team",
  "soft","hard","dfee","anti","aStart","aMin","dyn","qOnly","mint","tm"];
const only = (obj, names) => obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every(k => names.includes(k));

// Never merge arbitrary link data into the wizard (especially acknowledgement,
// transaction state, issued mints, wallet, or protocol handover settings).
export function readDraft(hash, cluster) {
  if (!/^#draft=[A-Za-z0-9_-]{1,8192}$/.test(hash)) throw Error("Invalid draft");
  const d = JSON.parse(Buffer.from(hash.slice(7).replaceAll("-", "+").replaceAll("_", "/"), "base64").toString());
  const str = v => typeof v === "string" && v.length <= 512 && !/[\x00-\x1f<>"]/.test(v);
  const addr = v => str(v) && isKey(v);
  const num = v => str(v) && /^\d+(\.\d+)?$/.test(v) && Number.isFinite(+v);
  const time = v => Number.isSafeInteger(v) && v > 0 && v < 4102444800;
  const local = t => {
    const value = new Date((t - new Date(t*1000).getTimezoneOffset()*60)*1000).toISOString().slice(0,19);
    if (new Date(value).getTime() !== t*1000) throw Error("Ambiguous local time");
    return value;
  };
  // A v2 draft must carry a valid wallet cap. An old wizard rejects the whole
  // link instead of quietly announcing those terms without the cap.
  const capped = d?.v === 2;
  if ((!capped && d?.v !== 1) || !only(d, capped ? [...fields, "walletCap"] : fields) ||
      d.cluster !== cluster || ![1,2,3].includes(d.venue) ||
      ![0,1].includes(d.fill) || ![0,1,2].includes(d.lp) || !["me","other"].includes(d.lpTo) ||
      !time(d.start) || !time(d.end) || d.end <= d.start ||
      ![d.anti,d.dyn,d.qOnly].every(v => typeof v === "boolean") ||
      ![d.teamPct,d.soft,d.hard,d.dfee,d.aStart,d.aMin].every(num) ||
      (d.team !== "" && !addr(d.team)) || (d.lpOther !== "" && !addr(d.lpOther)) ||
      (d.lpTo === "other" && !addr(d.lpOther)) || (d.tier !== null && !addr(d.tier))) throw Error("Invalid terms");
  const { teamPct,team,soft,hard,venue,fill,lp,lpTo,lpOther,tier,dfee,anti,aStart,aMin,dyn,qOnly } = d;
  const out = { teamPct,team,soft,hard,venue,fill,lp,lpTo,lpOther,tier,dfee,anti,aStart,aMin,dyn,qOnly,
    start: local(d.start), end: local(d.end), len: d.end-d.start, openPick: null, lenPick: null };
  if (capped) {
    walletCapLamports(d.walletCap, lamports(hard));
    out.walletCap = d.walletCap;
  }
  if (d.tm === undefined && addr(d.mint)) return { ...out, mint: d.mint, tm: { mode: "old" } };
  const { mode,name,symbol,uri,decimals,supply } = d.tm || {};
  if (d.mint !== undefined || !only(d.tm, ["mode","name","symbol","uri","decimals","supply"]) ||
      mode !== "new" || ![name,symbol,uri].every(str) || !num(decimals) || !num(supply)) throw Error("Invalid token");
  return { ...out, tm: { mode,name,symbol,uri,decimals,supply } };
}
