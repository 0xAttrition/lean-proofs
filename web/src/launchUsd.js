// Display-only FX. Neither the price feed nor the USD amounts are read by
// settlement, wallet prompts, local draft storage or the transaction builder.
import { formatRatio, quoteAmount } from "./presaleEconomics.js";

const pairs = {
  SOL: ["So11111111111111111111111111111111111111112", 9],
  USDC: ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6],
};
const maxAge=180000;
export function quoteRate(feed, currency, now=Date.now()) {
  if (!Object.hasOwn(pairs,currency) || !Number.isSafeInteger(feed?.observed) ||
      feed.observed<=now-maxAge || feed.observed>now+30000) return null;
  const [mint,decimals]=pairs[currency], row=feed.quotes?.[mint];
  return row?.decimals===decimals && Number.isFinite(row.usd) && row.usd>0 ? row.usd : null;
}

const dollars=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:2});
const large=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0});
const compact=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact",maximumSignificantDigits:4});
function usd(n) {
  if (!(n>0) || !Number.isFinite(n)) return null;
  if (n<0.01) return "<$0.01";
  return (n>=1e9?compact:n>=1000 || Number.isInteger(Math.round(n*100)/100)?large:dollars).format(n);
}
export function dollarRange(low,high,rate) {
  const a=usd(low*rate),b=usd(high*rate);
  return a && b ? "≈ "+(a===b?a:a+" – "+b) : null;
}

let feed, next=0, refreshing=false, timer, expiry, listening=false;
const rateDigits=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:5});
function rateText(currency) {
  const rate=quoteRate(feed,currency);
  if (!rate) return next ? "Current "+currency+"/USD unavailable. Values are in "+currency+"." : "USD estimates use current market rates.";
  const stamp=new Date(feed.observed).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit"});
  return "USD estimates use "+rateDigits.format(rate)+" per "+currency+" from Lean Markets at "+stamp+" local time.";
}
function hint(native,currency,live) {
  return "Full supply at the displayed price. "+native+(live ? " at current "+currency+"/USD." : ". Current USD rate unavailable.");
}
function update() {
  for (const node of document.querySelectorAll("#launch [data-fx]")) {
    const {fx,low,high,native}=node.dataset;
    const rate=quoteRate(feed,fx);
    const value=low ? dollarRange(Number(low),Number(high),rate) : null;
    const text=low ? value || native : rateText(fx);
    if (node.textContent!==text) node.textContent=text;
    if (low) node.title=hint(native,fx,value);
  }
}
function visible() {
  return !document.hidden && document.querySelector("#launch")?.getClientRects().length && document.querySelector("#launch [data-fx]");
}
async function refresh() {
  clearTimeout(timer);
  timer=null;
  if (refreshing || !visible()) return;
  update();
  if (Date.now()>=next) {
    refreshing=true;
    try {
      const res=await fetch("https://leanclient.app/api/market?feed=prices",{
        credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",cache:"no-store",signal:AbortSignal.timeout(7000)
      });
      if (res.ok) {
        const data=await res.json();
        if (quoteRate(data,"SOL") || quoteRate(data,"USDC")) {
          feed=data;
          clearTimeout(expiry);
          expiry=setTimeout(update,feed.observed+maxAge-Date.now()+1);
        }
      }
    } catch { /* The native ratios remain usable without a market feed. */ }
    refreshing=false;
    next=Date.now()+60000;
    update();
  }
  timer=setTimeout(refresh,Math.max(1,next-Date.now()));
}
function listen() {
  if (typeof document==="undefined" || refreshing) return;
  if (!listening) {
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("pageshow",refresh);
    listening=true;
  }
  // Defer until the launch panel has been inserted. A list of cards shares
  // one request and FX changes update text without replacing focused inputs.
  if (!timer) timer=setTimeout(refresh,0);
}
export function valuationText(currency,cluster,pair,end=pair) {
  if (!pair || !end) return "—";
  const a=formatRatio(pair,6),b=formatRatio(end,6);
  const native=(a===b?a:a+" – "+b)+" "+currency;
  if (cluster!=="mainnet-beta" || !Object.hasOwn(pairs,currency)) return native;
  listen();
  const low=quoteAmount(pair), high=quoteAmount(end);
  const value=dollarRange(low,high,quoteRate(feed,currency));
  return `<span class="fl-fdv" data-fx="${currency}" data-low="${low}" data-high="${high}" data-native="${native}" title="${hint(native,currency,value)}">${value||native}</span>`;
}
export function rateNote(currency,cluster) {
  if (cluster!=="mainnet-beta" || !Object.hasOwn(pairs,currency)) return "";
  return ` <span data-fx="${currency}">${rateText(currency)}</span>`;
}
