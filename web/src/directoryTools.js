import {coverage,digest} from "./directoryCoverage.js";
import {validAddress} from "./sponsor.js";
const origin="https://proofs.leanclient.app";

export async function getDeployments(address){
  if(!validAddress(address))throw Error("Invalid program");
  const r=await fetch(origin+"/api/deployments?program="+address,{
    credentials:"omit",cache:"default",redirect:"error",signal:AbortSignal.timeout(17000)});
  if(!r.ok)throw Error("History unavailable");
  const data=await r.json();
  if(data?.program!==address||data.cluster!=="mainnet-beta"||!Array.isArray(data.events))throw Error("Unexpected program");
  return data;
}

export function embedLinks(p) {
  const f=p.facts;
  if(!validAddress(p.address)||p.cluster!=="mainnet-beta"||!digest(f?.code_sha256))return null;
  const url=origin+"/p/"+p.address;
  const badge=origin+"/api/directory-badge?program="+p.address+"&build="+f.code_sha256;
  const label="Lean Client proof directory · "+p.address;
  return {badge,md:`[![${label}](${badge})](${url})`,
    html:`<a href="${url}"><img src="${badge.replace("&","&amp;")}" alt="${label}" height="28"></a>`};
}
export function mountShare(root,p){
  const links=embedLinks(p);
  if(!links)return;
  root.innerHTML=`<details class="pc-drawer dc-share">
    <summary>Share a proof badge <span>Markdown or HTML</span></summary>
    <div class="pc-body">
      <img alt="Directory badge for this program" height="28" referrerpolicy="no-referrer">
      <p>Show the strongest category of current Directory claims for this code snapshot. The badge switches to “Code changed” when the index detects a different hash. Image caches can delay updates. Open the linked page to check the address, build and proof limits.</p>
      <div class="dc-formats"><label>Format <select aria-label="Badge format"><option value="md">Markdown</option><option value="html">HTML</option></select></label>
      <button class="smallbtn" type="button" data-copy="embedCode">Copy badge</button></div>
      <pre id="embedCode" tabindex="0"></pre>
    </div></details>`;
  const choose=root.querySelector("select"),img=root.querySelector("img");
  const update=()=>{root.querySelector("pre").textContent=choose.value==="html"?links.html:links.md;};
  root.querySelector("details").ontoggle=e=>{if(e.target.open&&!img.hasAttribute("src"))img.src=links.badge;};
  choose.onchange=update;
  update();
}
export function markSnapshot(policy,share,p,s) {
  const {usable,review}=coverage(p);
  const changed=s.codeChanged||s.authorityChanged||s.proofsChanged||s.stale||s.changes?.length;
  const historical=changed||s.unavailable||!usable||review;
  const tag=policy.querySelector(".pc-tag"),title=policy.querySelector(".pc-top h2");
  const sum=title.dataset.original??=title.textContent;
  tag.textContent=historical?"Directory snapshot · recheck before use":"Directory evidence";
  title.textContent=historical?sum.replace("current ","recorded "):sum;
  // Stale evidence remains inspectable, but can no longer be exported as
  // current. The policy control itself always runs a fresh, two-reader check.
  share.hidden=!!historical;
  if(changed){
    const result=policy.querySelector(".pc-result");
    if(result&&!result.hidden)result.hidden=true;
  }
}
