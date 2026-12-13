// The caller can only choose a listed program and pin its indexed code hash.
// All label text comes from fixed vocabulary, validated keys and integers.
import {listedProgram,mainnetAddress} from "../src/directoryRead.js";
import {coverage,digest} from "../src/directoryCoverage.js";

export function badgeState(p,pin,now) {
  if (!p || !digest(pin)) return ["Unavailable","#455367"];
  if (p.facts?.frozen==="closed") return ["Closed","#91400d"];
  if (digest(p.facts?.code_sha256) && p.facts.code_sha256!==pin) return ["Code changed","#91400d"];
  const c=coverage(p,now);
  if (!c.usable) return ["Check pending","#455367"];
  if (c.review) return ["Review build","#91400d"];
  if (!c.level) return ["No receipts","#455367"];
  return [c.strongest+" "+c.level.toLowerCase()+" claim"+(c.strongest===1?"":"s"),"#224aca"];
}
export function badgeSvg(address,state) {
  const [label,fill]=state, id=mainnetAddress(address)?address.slice(0,5)+"…"+address.slice(-4):"";
  const left="Lean Client"+(id?" · "+id:"");
  const w=left.length*7+24, width=w+label.length*7+24;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="28" viewBox="0 0 ${width} 28" role="img">
  <title>${left} · ${label} · Directory snapshot on Solana mainnet</title>
  <clipPath id="c"><rect width="${width}" height="28" rx="6"/></clipPath>
  <g clip-path="url(#c)"><rect width="${width}" height="28" fill="#172337"/><rect x="${w}" width="${width-w}" height="28" fill="${fill}"/></g>
  <g font-family="Verdana,Arial,sans-serif" font-size="12" font-weight="600" text-anchor="middle" fill="white">
  <text x="${w/2}" y="18">${left}</text><text x="${(w+width)/2}" y="18">${label}</text></g></svg>`;
}
export default async function badge(req,res) {
  res.setHeader("Content-Type","image/svg+xml; charset=utf-8");
  res.setHeader("Content-Security-Policy","default-src 'none'; sandbox");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Cache-Control","no-store");
  const {program,build}=req.query || {};
  const send=(status,state)=>res.status(status).end(badgeSvg(program,state));
  if(!["GET","HEAD"].includes(req.method)){res.setHeader("Allow","GET, HEAD");return send(405,badgeState(null));}
  if(!mainnetAddress(program)||!digest(build))return send(400,badgeState(null));
  try {
    const p=await listedProgram(program);
    if(!p)return send(404, badgeState(null));
    const state=badgeState(p,build);
    res.setHeader("Cache-Control","public, max-age=60, s-maxage=120, must-revalidate");
    return send(200,state);
  } catch { return send(200,badgeState(null)); }
}
