// Fair Launch creator form and disclosures for native AMM v2. Drafts are
// strings in display units. Only the SDK's validated values reach Announce.
import { FIXED_V2_FEES, validateV2Fees, validateV2Reserves, endingV2Fee, protocolV2Rate } from "./ammV2Fees.js";

function decimal(value, digits) {
  const s = String(value).padStart(digits + 1, "0");
  const fraction = s.slice(-digits).replace(/0+$/, "");
  return s.slice(0, -digits) + (fraction ? "." + fraction : "");
}
const percent = n => decimal(n, 7) + "%";
const bps = n => decimal(n, 2);
const clock = t => t.byTime ? "seconds" : "slots";
const interval = (n, t) => String(n) + " " + (n === 1n ? clock(t).slice(0,-1) : clock(t));
const hasVirtual = t => !!(t?.virtualA || t?.virtualB);

// Keep independent values for linear percentage points and relative exponential
// drops. Switching units must never reuse the previous rate with a new meaning.
export function nativeFeeForm(t = FIXED_V2_FEES) {
  return {
    rate: decimal(t.cliff, 7), mode: t.mode, compound: t.mode === 2 ? bps(t.compound) : "50",
    schedule: t.schedule, periods: t.schedule ? String(t.periods) : "5",
    frequency: t.schedule ? String(t.frequency) : "60",
    linear: t.schedule === 1 ? decimal(t.reduction, 7) : "0.01",
    exponential: t.schedule === 2 ? bps(t.reduction) : "10",
    byTime: t.byTime, activationDelay: String(t.activationDelay),
    dynamic: t.dynamic, filter: t.dynamic ? String(t.filter) : "30",
    decay: t.dynamic ? String(t.decay) : "120", retained: t.dynamic ? bps(t.dynamicReduction) : "50",
    maxVolatility: t.dynamic ? String(t.maxVolatility) : "100000", control: t.dynamic ? String(t.control) : "10000",
    adjustable: t.adjustable, virtualA: String(t.virtualA), virtualB: String(t.virtualB),
  };
}

function amount(value, label, digits = 0) {
  const match = typeof value === "string" && value.length <= 32 && /^([0-9]+)(?:\.([0-9]+))?$/.exec(value.trim());
  if (!match || (match[2]?.length || 0) > digits)
    throw Error(`Enter ${label} as ${digits ? "a number with up to " + digits + " decimal places" : "a whole number"}.`);
  return BigInt(match[1] + (match[2] || "").padEnd(digits, "0"));
}

export function readNativeFeeForm(form) {
  const f = form || nativeFeeForm(), linear = f.schedule === 1;
  return validateV2Fees({
    cliff: amount(f.rate, "the base fee", 7), mode: f.mode, byTime: f.byTime, dynamic: f.dynamic,
    adjustable: f.adjustable, activationDelay: amount(f.activationDelay, "the trading delay"),
    virtualA: amount(f.virtualA, "the virtual token reserve"), virtualB: amount(f.virtualB, "the virtual quote reserve"),
    ...(f.mode === 2 ? { compound: Number(amount(f.compound, "the share to reinvest", 2)) } : {}),
    schedule: f.schedule,
    ...(f.schedule ? {
      periods: amount(f.periods, "the number of reductions"),
      frequency: amount(f.frequency, "the interval"),
      reduction: amount(linear ? f.linear : f.exponential, "the reduction", linear ? 7 : 2),
    } : {}),
    ...(f.dynamic ? {
      filter: Number(amount(f.filter, "the filter duration")),
      decay: Number(amount(f.decay, "the decay duration")),
      dynamicReduction: Number(amount(f.retained, "the reference retained", 2)),
      maxVolatility: Number(amount(f.maxVolatility, "the volatility cap")),
      control: Number(amount(f.control, "the control factor")),
    } : {}),
  });
}

export function nativeFeePlan(form, release, poolTokens, hard, poolBps, handover = false) {
  // A saved custom draft must never silently fall back to the legacy rate
  // when wallet limits change the selected program or a release is withdrawn.
  const configurable = release?.configurableFees === true;
  if (!form && !configurable) return { configurable, preview: false };
  const preview = !configurable;
  try {
    const fees = readNativeFeeForm(form);
    if (poolTokens && hard && poolBps) validateV2Reserves(fees, poolTokens, hard, BigInt(poolBps), handover);
    return { configurable, preview, fees };
  } catch (error) {
    return { configurable, preview, error: error.message };
  }
}

export function nativeFeeSummary(t = FIXED_V2_FEES) {
  if (t === null) return "Check pool settings";
  const rate = t.schedule ? `${percent(t.cliff)} → ${percent(endingV2Fee(t))} ${t.schedule === 1 ? "linear" : "exponential"}` : percent(t.cliff);
  return rate + (t.dynamic ? " base + dynamic fee" : t.schedule ? " fee" : " fixed fee");
}

function dynamicMax(t) {
  const extra = (BigInt(t.maxVolatility) ** 2n * BigInt(t.control) + 99999999999n) / 100000000000n;
  return percent(extra + t.cliff > 890000000n ? 890000000n : extra + t.cliff);
}
function split(t) {
  const protocol = protocolV2Rate(t.cliff);
  return `${percent(t.cliff - protocol)} LP · ${percent(protocol)} protocol`;
}

export function nativePoolRows(t = FIXED_V2_FEES, currency, locked) {
  if (t === null) return [];
  const rows = [
    [t.dynamic || t.schedule ? "Starting base split" : "Swap fee split", split(t)],
    ["Fee collection", t.mode ? currency + " only" : "In the output token"],
  ];
  if (t.mode === 2) rows.push(["LP fees reinvested", bps(t.compound) + "%"]);
  if (t.schedule) rows.push(["Base fee reduction",
    (t.schedule === 1 ? decimal(t.reduction,7) + " percentage points" : bps(t.reduction) + "% of the previous rate") +
    ` every ${interval(t.frequency, t)} × ${t.periods}`]);
  if (t.dynamic) rows.push(["Maximum swap fee", dynamicMax(t)],
    ["Volatility settings", `Filter ${t.filter}s · decay ${t.decay}s · retain ${bps(t.dynamicReduction)}% · cap ${t.maxVolatility} · control ${t.control}`]);
  if (t.activationDelay) rows.push(["Trading opens", interval(t.activationDelay, t) + " after settlement"]);
  if (hasVirtual(t)) rows.push(["Virtual reserves", `${t.virtualA} token units · ${t.virtualB} ${currency} units. The pool price can differ from the sale price.`]);
  if (t.adjustable) rows.push(["Adjustable pool", locked ?
    "Single position. The lock prevents repricing under current AMM code." :
    "The unlocked position holder can move the price. No other positions can open."]);
  return rows;
}

export function nativeFeeEditor(plan, form, currency, locked, esc) {
  const { configurable, preview, fees, error } = plan;
  const f = form || nativeFeeForm();
  function field(key, label, numeric = false) {
    return `<div class="field"><label for="nf-${key}">${label}</label>
      <input id="nf-${key}" data-nf-input="${key}" inputmode="${numeric ? "numeric" : "decimal"}" maxlength="32" autocomplete="off" value="${esc(f[key])}"></div>`;
  }
  const choices = (key, label, options) => `<div class="nf-choices"><b>${label}</b><div class="lquick" role="group" aria-label="${label}">
    ${options.map(([v, name]) => `<button type="button" data-nf-pick="${key}:${v}" aria-pressed="${f[key] === v}">${name}</button>`).join("")}</div></div>`;
  const toggle = (key, label, help) => `<label class="check"><input id="nf-${key}" data-nf-toggle="${key}" type="checkbox"${f[key] ? " checked" : ""}>
    <span><b>${label}</b> ${help}</span></label>`;
  const previewBox = t => `<div class="nf-preview" aria-live="polite">
      <div><b>${nativeFeeSummary(t)}</b><span>${split(t)}${t.dynamic || t.schedule ? " at the starting base rate" : ""}</span></div>
      ${t.schedule ? `<p>${t.periods} reductions, one every ${interval(t.frequency,t)} after trading opens.</p>` : ""}
      ${t.dynamic ? `<p>With volatility, the total can reach ${dynamicMax(t)}. The protocol share varies with the total.</p>` : ""}
      ${t.mode === 2 ? `<p>${bps(t.compound)}% of the LP share goes back into the pool.</p>` : ""}
      <p>Swap fees round to token units. The separate 5% launch fee applies once to accepted ${currency}.</p>
    </div>`;
  if (!configurable && !preview) return `<div class="nf-editor">
      ${previewBox(FIXED_V2_FEES)}
      <p class="note">The current Fair Launch program sets this swap fee for every Lean AMM v2 pool it creates. The same rate applies through an agent.</p>
      <button type="button" class="linkbtn" id="nf-preview">Preview custom pool settings →</button>
    </div>`;
  return `<div class="nf-editor">
    ${preview ? `<div class="nf-unavailable"><p>Custom pool settings are in preview. Save this draft or use the current 1% rate to launch.</p>
      <button type="button" id="nf-reset">Use the live 1% rate</button></div>` : ""}
    <div class="nf-rate">
      ${field("rate", f.schedule || f.dynamic ? "Starting base fee, %" : "Swap fee, %")}
      <div class="lquick" role="group" aria-label="Fee presets">${["0.05","0.25","0.5","1","2"].map(v =>
        `<button type="button" data-nf-rate="${v}" aria-pressed="${f.rate === v}">${v}%</button>`).join("")}</div>
      <small class="hint">The base fee must stay between 0.05% and 89%.</small>
    </div>
    ${choices("schedule", "Fee schedule", [[0,"Fixed"], [1,"Linear"], [2,"Exponential"]])}
    ${f.schedule ? `<div class="frow">
        ${field("periods", "Number of reductions", true)}
        ${field("frequency", "Interval in " + clock(f), true)}
      </div>
      ${f.schedule === 1 ? field("linear", "Decrease per interval, percentage points") :
        field("exponential", "Decrease per interval, % of previous rate")}` : ""}
    ${choices("mode", "Collect fees in", [[0,"Output token"],[1,currency + " only"],[2,currency + " + reinvest"]])}
    ${f.mode === 2 ? field("compound", "Share of LP fees to reinvest, %") : ""}
    ${toggle("dynamic","Dynamic fee","Increase the swap fee with volatility.")}
    ${f.dynamic ? `<div class="frow">${field("filter","Filter, seconds",true)}${field("decay","Decay, seconds",true)}
      ${field("retained","Reference retained, %")}${field("maxVolatility","Volatility cap",true)}
      ${field("control","Control factor",true)}</div>` : ""}
    ${fees ? previewBox(fees) : `<p class="msg warn" role="status">${esc(error)}</p>`}
    <details class="wadv" id="nf-advanced">
      <summary>Trading delay, virtual reserves &amp; price control</summary>
      ${choices("byTime", "Delay and schedule units", [[false,"Slots"],[true,"Seconds"]])}
      ${field("activationDelay", "Trading delay after finalization, " + clock(f), true)}
      <small class="hint">Use 0 for immediate trading. The delay can be up to ${f.byTime ? "2,678,400 seconds" : "6,696,000 slots"}. Volatility settings always use seconds.</small>
      <div class="frow">${field("virtualA","Virtual tokens, base units",true)}${field("virtualB","Virtual " + currency + ", base units",true)}</div>
      <small class="hint">Virtual reserves change the pricing curve without adding assets. The opening price can differ from what contributors paid.</small>
      ${toggle("adjustable","Adjustable price","Limit this pool to one position. Its holder can reprice the pool when all liquidity is unlocked.")}
      ${f.adjustable && locked ? `<p class="msg warn">The position will be locked. Under current AMM code the holder cannot reprice it.</p>` : ""}
    </details>
  </div>`;
}

export function wireNativeFees(panel, form, change) {
  const preview = panel.querySelector("#nf-preview"), reset = panel.querySelector("#nf-reset");
  if (preview) preview.onclick = () => change(nativeFeeForm());
  if (reset) reset.onclick = () => change(null);
  if (!panel.querySelector("#nf-rate")) return;
  const draft = form || nativeFeeForm();
  for (const input of panel.querySelectorAll("[data-nf-input]")) input.oninput = event => {
    draft[input.dataset.nfInput] = input.value;
    change(draft, event.isComposing ? -1 : 320);
  };
  for (const button of panel.querySelectorAll("[data-nf-rate]")) button.onclick = () => {
    draft.rate = button.dataset.nfRate;
    change(draft);
  };
  for (const button of panel.querySelectorAll("[data-nf-pick]")) button.onclick = () => {
    const [key,value] = button.dataset.nfPick.split(":");
    draft[key] = key === "byTime" ? value === "true" : Number(value);
    change(draft);
  };
  for (const box of panel.querySelectorAll("[data-nf-toggle]")) box.onchange = () => {
    draft[box.dataset.nfToggle] = box.checked;
    change(draft);
  };
}
