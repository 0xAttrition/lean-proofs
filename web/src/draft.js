import { isKey } from "./market.js";
import { MIN_SOL, MIN_USDC } from "./launch.js";
import { Buffer } from "buffer";
import { decodeV2Fees } from "./ammV2Fees.js";
import { extensionProblems } from "./launchmint.js";

// The planner and draft importer compare integer amounts, including cases
// where a limit differs from the hard cap by only one base unit.
export const CAP_PATTERN = "^(?:[0-9]+(?:[.][0-9]{1,9})?|[.][0-9]{1,9})$";
const decimalPattern = new RegExp(CAP_PATTERN);
export function quoteUnits(text, usdc = false) {
  const places = usdc ? 6 : 9;
  if (typeof text !== "string" || text.length > 32 || !decimalPattern.test(text) || (text.split(".")[1]?.length || 0) > places)
    throw Error(usdc ? "Use a USDC decimal string with at most six fractional digits." : "Use a SOL decimal string with at most nine fractional digits.");
  const [whole, fraction = ""] = text.split(".");
  const value = BigInt((whole || "0") + fraction.padEnd(places, "0"));
  if (value >= (1n << 64n)) throw Error(usdc ? "USDC amount exceeds the base unit limit." : "SOL amount exceeds the lamport limit.");
  return value;
}
export function walletCapLamports(text, hard) {
  const cap = quoteUnits(text);
  if (cap < MIN_SOL || cap > hard) throw Error("The wallet cap must be at least 0.01 SOL and no more than the hard cap.");
  return cap;
}
export function walletCapUsdc(text, hard) {
  const cap = quoteUnits(text, true);
  if (cap < MIN_USDC || cap > hard) throw Error("The wallet cap must be at least 1 USDC and no more than the hard cap.");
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
  // v3 explicitly identifies scheduled mainnet drafts so older clients reject the
  // entire link instead of treating USDC as SOL or allowing early settlement.
  // v4 always uses scheduled Lean AMM v2, even for proportional SOL.
  // v5 requires the full fee record. A legacy importer must reject the link
  // instead of silently creating a fixed-fee or authority-revoking sale.
  const configurable = d?.v === 5, native = configurable || d?.v === 4, preview = native || d?.v === 3, capped = d?.v === 2;
  const extras = configurable ? ["ammV2Fees", "mintMode", "customToken", "walletCapBps"] : [];
  if ((!preview && !capped && d?.v !== 1) ||
      !only(d, preview ? [...fields, "walletCap", "quote", ...extras] : capped ? [...fields, "walletCap"] : fields) ||
      (preview && (cluster !== "mainnet-beta" || ![0,1].includes(d.quote) || (!native && d.quote === 0 && d.fill !== 1))) ||
      d.cluster !== cluster || (native ? d.venue !== 4 || d.lp === 2 || d.tier !== null || d.anti || d.dyn || d.qOnly : ![1,2,3].includes(d.venue)) ||
      ![0,1].includes(d.fill) || ![0,1,2].includes(d.lp) || !["me","other"].includes(d.lpTo) ||
      !time(d.start) || !time(d.end) || d.end <= d.start ||
      ![d.anti,d.dyn,d.qOnly].every(v => typeof v === "boolean") ||
      ![d.teamPct,d.soft,d.hard,d.dfee,d.aStart,d.aMin].every(num) ||
      (d.team !== "" && !addr(d.team)) || (d.lpOther !== "" && !addr(d.lpOther)) ||
      (d.lpTo === "other" && !addr(d.lpOther)) || (d.tier !== null && !addr(d.tier))) throw Error("Invalid terms");
  const { teamPct,team,soft,hard,venue,fill,lp,lpTo,lpOther,tier,dfee,anti,aStart,aMin,dyn,qOnly } = d;
  const out = { teamPct,team,soft,hard,venue,fill,lp,lpTo,lpOther,tier,dfee,anti,aStart,aMin,dyn,qOnly,
    start: local(d.start), end: local(d.end), len: d.end-d.start, openPick: null, lenPick: null };
  if (configurable) {
    if (!str(d.ammV2Fees) || !/^[A-Za-z0-9_-]{99}$/.test(d.ammV2Fees) ||
        ![0, 2].includes(d.mintMode) || typeof d.customToken !== "boolean" || (d.mintMode === 2 && !d.customToken) ||
        !Number.isInteger(d.walletCapBps) || d.walletCapBps < 0 || d.walletCapBps > 10000 ||
        (d.walletCapBps && Object.hasOwn(d,"walletCap")))
      throw Error("Invalid native pool or mint settings");
    const wire = Buffer.from(d.ammV2Fees.replaceAll("-", "+").replaceAll("_", "/"), "base64");
    if (wire.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") !== d.ammV2Fees)
      throw Error("Invalid native pool encoding");
    out.ammV2Fees = decodeV2Fees(wire);
    out.mintMode = d.mintMode;
    out.customToken = d.customToken;
    out.walletCapBps = d.walletCapBps;
  }
  if (preview) {
    out.quote = d.quote;
    const usdc = d.quote === 1;
    const low = quoteUnits(soft, usdc), high = quoteUnits(hard, usdc);
    if (native && low < (usdc ? MIN_USDC : MIN_SOL)) throw Error("Invalid native soft cap");
    if (!low || low > high) throw Error("Invalid preview caps");
  }
  if (capped || (preview && Object.hasOwn(d, "walletCap"))) {
    if (preview && d.quote === 1) walletCapUsdc(d.walletCap, quoteUnits(hard, true));
    else walletCapLamports(d.walletCap, quoteUnits(hard));
    out.walletCap = d.walletCap;
  }
  if (d.tm === undefined && addr(d.mint)) return { ...out, mint: d.mint, tm: { mode: "old" } };
  const { mode,name,symbol,uri,decimals,supply } = d.tm || {};
  if (d.mint !== undefined || !only(d.tm, ["mode","name","symbol","uri","decimals","supply",
      ...(configurable ? ["program","lock"] : []), ...(out.customToken ? ["extensions"] : [])]) ||
      mode !== "new" || ![name,symbol,uri].every(str) || !num(decimals) || !num(supply)) throw Error("Invalid token");
  const tm = { mode,name,symbol,uri,decimals,supply };
  if (configurable) {
    const {program="2022",lock=true}=d.tm;
    if (!["2022","spl"].includes(program) || typeof lock!=="boolean") throw Error("Invalid token program or metadata policy");
    Object.assign(tm,{program,lock});
  }
  if (Object.hasOwn(d.tm, "extensions")) {
    const x = d.tm.extensions;
    if (x?.transferFee != null) {
      if (typeof x.transferFee.maxFee !== "string" || !/^\d{1,20}$/.test(x.transferFee.maxFee))
        throw Error("Invalid transfer fee maximum");
      x.transferFee.maxFee = BigInt(x.transferFee.maxFee);
    }
    if (extensionProblems(x,tm.program).length) throw Error("Invalid mint extensions");
    tm.extensions = x;
  }
  return { ...out, tm };
}
