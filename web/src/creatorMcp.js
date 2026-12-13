// Exact MCP inputs and readbacks shared by Fair Launch plans and announcements.
import { validateV2Fees, endingV2Fee, protocolV2Rate, FIXED_V2_FEES } from "./ammV2Fees.js";
import { extensionProblems } from "./launchmint.js";

const text = description => ({ type:"string", description });
const uint = (maximum, description, minimum = 0) => ({ type:"integer", minimum, maximum, description });
const fields = (properties, required, description) => ({ type:"object", properties, required, additionalProperties:false, description });
const choice = (values, description) => ({ type:"string", enum:values, description });
const collections = ["output", "quote", "compound"];
const schedules = ["fixed", "linear", "exponential"];
const raw = description => ({...text(description), pattern:"^[0-9]{1,20}$"});
const pct = description => ({...text(description), pattern:"^(?:[0-9]{1,2}(?:[.][0-9]{1,7})?|[.][0-9]{1,7})$"});
export const poolSchema = fields({
  opening_pct:pct("Total opening base fee, 0.05 through 89 percent. Example \"0.3\" for 0.30%."),
  collection:choice(collections,"Default output. Quote collects in SOL or USDC. Compound reinvests part of LP fees."),
  compound_bps:uint(10000,"Share of the LP fees to reinvest. Use only with compound collection."),
  clock:choice(["slots","seconds"],"Clock for activation delay and fee periods. Default slots."),
  activation_delay:raw("Delay from settlement in the selected clock. Maximum 6696000 slots or 2678400 seconds."),
  schedule:choice(schedules,"Default fixed. Linear subtracts step_pct and exponential reduces by reduction_bps each period."),
  periods:uint(65535,"Number of reductions.",1),
  frequency:raw("Slots or seconds per reduction. Required for linear and exponential."),
  step_pct:pct("Linear only. Percentage points subtracted each period."),
  reduction_bps:uint(9999,"Exponential only. Relative reduction per period in basis points.",1),
  dynamic:fields({
    filter_seconds:uint(65535,"Minimum reference update interval."),
    decay_seconds:uint(65535,"Volatility reset interval, greater than filter_seconds.",1),
    reduction_bps:uint(9999,"Volatility reduction parameter."),
    max_volatility:uint(16777215,"Volatility accumulator cap."),
    control:uint(16777215,"Dynamic surcharge coefficient.")
  },["filter_seconds","decay_seconds","reduction_bps","max_volatility","control"],"Omit to disable volatility-based swap fees."),
  virtual_token_units:raw("Virtual base reserve in raw token units. Default zero."),
  virtual_quote_units:raw("Virtual quote reserve in lamports or USDC base units. Default zero."),
  adjustable:{type:"boolean",description:"Allows an unlocked sole position holder to move the price. Default false."}
},["opening_pct"],"Lean AMM v2 pool terms. Requires a configurable program for the chosen wallet limit. Omission uses a fixed 1% swap fee and no virtual reserves.");

export const protocolSchema = fields({
  program:text("Reviewed frozen program on Solana. Its upgrade authority must be revoked."),
  program_data_sha256:{...text("Reviewed SHA-256 of all ProgramData bytes after the 45-byte loader header, including trailing zeros."),pattern:"^[0-9a-f]{64}$"},
  destination:text("Reviewed canonical program address derived from the seed. Receives the protocol allocations at settlement."),
  seed_hex:{...text("A single PDA seed, 0 through 32 bytes encoded as hex."),pattern:"^(?:[0-9a-fA-F]{2}){0,32}$"},
  token_bps:uint(9999,"Basis points of deposited tokens allocated to the protocol, before rounding."),
  pool_bps:uint(9500,"Basis points of accepted funds to the opening pool. The protocol receives the remainder after the 5% launch fee.",1)
},["program","program_data_sha256","destination","seed_hex","token_bps","pool_bps"],
"Optional handover on Lean AMM v2. Review the program, its exact hash and destination independently. No shareable draft. Set mint_authority or lp_to to protocol for those additional rights.");

export const extensionsSchema = fields({
  freeze_authority:text("Wallet or program address able to freeze token accounts. Omit for none."),
  permanent_delegate:text("Token-2022 address with transfer and burn powers over all token accounts."),
  transfer_hook:text("Token-2022 program invoked on transfers. Hook compatibility is checked separately."),
  transfer_hook_authority:text("Address allowed to change the hook program."),
  transfer_fee:fields({
    bps:uint(10000,"Token transfer tax in basis points."),
    max_fee_units:raw("Maximum tax per transfer in token base units."),
    authority:text("Address allowed to change the tax. Omit for no authority."),
    withdraw_authority:text("Address allowed to collect withheld tokens. Omit for no collector.")
  },["bps","max_fee_units"],"Optional Token-2022 transfer tax, separate from pool and launch fees.")
},[],"Mint settings. A Fair Launch with these powers requires custom_token and a compatible release.");

function requireValue(ok, message) {
  if (!ok) throw Error(message);
}
function rawAmount(v) {
  requireValue(typeof v === "string" && /^\d{1,20}$/.test(v) && BigInt(v) < (1n<<64n), "Use a u64 decimal string for raw units.");
  return BigInt(v);
}
function percent(v) {
  requireValue(typeof v === "string" && /^(?:\d{1,2}(?:\.\d{1,7})?|\.\d{1,7})$/.test(v),
    "Use a percentage string with at most seven decimal places.");
  const [whole, part=""] = v.split(".");
  return BigInt(whole + part.padEnd(7,"0"));
}
function formatPct(ppb) {
  const raw = ppb.toString().padStart(8,"0");
  return (raw.slice(0,-7) + "." + raw.slice(-7)).replace(/\.?0+$/,"");
}

export function parsePool(a) {
  if (a === undefined) return FIXED_V2_FEES;
  const schedule = schedules.indexOf(a.schedule ?? "fixed");
  requireValue(schedule === 1 || a.step_pct === undefined, "Use step_pct only for a linear schedule.");
  requireValue(schedule === 2 || a.reduction_bps === undefined, "Use reduction_bps only for exponential decay.");
  requireValue(schedule ? a.periods && a.frequency && (schedule === 1 ? a.step_pct : a.reduction_bps)
    : a.periods === undefined && a.frequency === undefined, "A changing fee requires periods, frequency and a matching reduction.");
  const mode = collections.indexOf(a.collection ?? "output");
  requireValue(mode === 2 || a.compound_bps === undefined, "Select compound before setting compound_bps.");
  const v = a.dynamic;
  return validateV2Fees({
    mode, cliff:percent(a.opening_pct), byTime:a.clock === "seconds", schedule,
    periods:BigInt(a.periods ?? 0), frequency:rawAmount(a.frequency ?? "0"),
    reduction:schedule === 1 ? percent(a.step_pct) : BigInt(a.reduction_bps ?? 0),
    compound:a.compound_bps ?? 0,
    ...(v ? {dynamic:true, filter:v.filter_seconds, decay:v.decay_seconds, dynamicReduction:v.reduction_bps,
      maxVolatility:v.max_volatility, control:v.control} : {}),
    adjustable:a.adjustable ?? false, activationDelay:rawAmount(a.activation_delay ?? "0"),
    virtualA:rawAmount(a.virtual_token_units ?? "0"), virtualB:rawAmount(a.virtual_quote_units ?? "0")
  });
}

export function parseExtensions(x, program = "2022") {
  const f=x.transfer_fee;
  const extensions = {
    freezeAuthority:x.freeze_authority, permanentDelegate:x.permanent_delegate,
    transferHook:x.transfer_hook, transferHookAuthority:x.transfer_hook_authority,
    ...(f ? {transferFee:{authority:f.authority,withdrawAuthority:f.withdraw_authority,bps:f.bps,maxFee:rawAmount(f.max_fee_units)}} : {})
  };
  const errors = extensionProblems(extensions, program);
  requireValue(!errors.length,errors.join(" "));
  return extensions;
}

// The opening split uses the base fee. Later dynamic fees, decay, and token
// rounding can change both portions. Never present this as a live quote.
export function describePool(settings) {
  const t = settings ?? FIXED_V2_FEES, protocol = protocolV2Rate(t.cliff);
  const opening = formatPct(t.cliff), ending = formatPct(endingV2Fee(t));
  const lp = formatPct(t.cliff - protocol), cut = formatPct(protocol);
  const terms = {
    opening_pct:opening, collection:collections[t.mode], ...(t.mode === 2 ? {compound_bps:t.compound} : {}),
    clock:t.byTime ? "seconds" : "slots", activation_delay:String(t.activationDelay),
    schedule:schedules[t.schedule],
    ...(t.schedule ? {periods:Number(t.periods),frequency:String(t.frequency),
      ...t.schedule === 1 ? {step_pct:formatPct(t.reduction)} : {reduction_bps:Number(t.reduction)}} : {}),
    ...(t.dynamic ? {dynamic:{filter_seconds:t.filter,decay_seconds:t.decay,reduction_bps:t.dynamicReduction,
      max_volatility:t.maxVolatility,control:t.control}} : {}),
    adjustable:t.adjustable,virtual_token_units:String(t.virtualA),virtual_quote_units:String(t.virtualB)
  };
  const label = opening + "%" + (t.schedule ? " to " + ending + "% (" + terms.schedule + ")" : "") +
    (t.dynamic ? " plus a volatility fee" : "");
  return {configurable_at_announce:settings != null, settings:terms, opening_lp_pct:lp, opening_protocol_pct:cut,
    ending_base_pct:ending, label,
    note:"Opening base fee " + opening + "% total, " + lp + "% to LPs and " + cut + "% to the protocol before rounding. " +
      "Swaps pay fees separately from the 5% launch fee."};
}

export function poolWarnings(t, lock) {
  if (!t) return [];
  const warnings=[];
  if (t.adjustable) warnings.push(lock === 1 ?
    "The sole unlocked position holder can change reserves and move the price." :
    "Adjustable mode limits this pool to one position. It can adjust reserves only while fully unlocked.");
  if (t.activationDelay) warnings.push("Trading opens " + t.activationDelay + (t.byTime ? " seconds" : " slots") + " after settlement.");
  if (t.virtualA || t.virtualB) warnings.push("Virtual reserves change the opening pool price. The launch sale price can differ.");
  if (t.dynamic) warnings.push("The volatility surcharge can increase the total swap fee up to 89%.");
  return warnings;
}

export function tokenWarnings(x) {
  if (!x) return [];
  const result=[];
  if (x.freezeAuthority) result.push("The freeze authority can freeze token accounts, including vaults.");
  if (x.permanentDelegate) result.push("A permanent delegate can transfer or burn tokens from any account, including vaults.");
  if (x.transferHook || x.transferHookAuthority) result.push("The transfer hook can add checks or block transfers, including deposits and claims.");
  if (x.transferFee) result.push("Transfers can incur a token tax on the initial deposit, pool funding and claims. Allocations are gross before outgoing tax.");
  return result;
}
