// Local-only research. Address, RPC result and evidence links never enter
// a draft, the announce plan or any protocol handover field.
import { isKey, SYSTEM } from "./market.js";
import { checkProtocol } from "./launchverify.js";

const valid=value=>typeof value==="string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && value!==SYSTEM && isKey(value);
const origin="https://leanclient.app";
export function evidenceLinks(address) {
  if(!valid(address)) return "";
  return `<div class="wg-links">${[
    ["Directory","/p/"+address+"/mainnet-beta"],
    ["Submit proof","/directory/submit?program="+address],
    ["Post bounty","/bounties/post?program="+address],
  ].map(([name,path])=>`<a href="${origin}${path}" target="_blank" rel="noopener noreferrer">${name} ↗</a>`).join("")}</div>`;
}

export function presaleGuide() {
  let open=false, typed="", revision=0, result=null, active="";
  const html=`<details class="wadv" id="wResearch">
    <summary>Check a program · optional</summary>
    <p class="note">Look up a related protocol or the Fair Launch program. This read-only check grants no authority. Protocol handover is a separate choice in step 3.</p>
    <div class="field"><label for="wResearchAddress">Program address · mainnet</label>
      <input id="wResearchAddress" maxlength="44" spellcheck="false" autocomplete="off" placeholder="Paste a program address">
    </div>
    <div id="wResearchDefault"></div>
    <button type="button" id="wResearchCheck" class="ec-jump">Check program</button>
    <p id="wResearchStatus" role="status" class="note"></p>
    <div id="wResearchLinks"></div>
    <small class="hint">Proofs cover individual claims. Links open in a new tab.</small>
  </details>`;
  function bind(root,{read,suggestion,program}) {
    if(!root) return;
    const el=id=>root.querySelector("#wResearch"+id);
    const field=el("Address"),check=el("Check"),status=el("Status");
    root.open=open;
    root.ontoggle=()=>{if(root.isConnected) open=root.open;};
    field.value=typed;
    const fallback=valid(suggestion)?suggestion:valid(program)?program:"";
    function update() {
      const address=field.value.trim()||fallback;
      if(address!==active) {active=address;revision++;result=null;}
      el("Default").textContent=field.value.trim()||!fallback ? "" :
        (address===suggestion?"Related program · ":"Fair Launch program · ")+fallback;
      el("Links").innerHTML=evidenceLinks(address);
      check.disabled=!valid(address)||!!result?.busy;
      status.textContent=result?.text || (!address?"Choose a venue or enter a program address.":
        valid(address)?"Check its upgrade authority and code hash.":"Enter a valid program address.");
    }
    field.oninput=()=>{typed=field.value;update();};
    check.onclick=async()=>{
      const address=active, seq=++revision;
      result={busy:true,text:"Reading mainnet…"};
      update();
      const k=await checkProtocol({read,program:address}).catch(()=>null);
      if(revision!==seq) return;
      result={text:!k || k.problem || !k.size?
        "Could not verify this mainnet program. Check the address and network. Only Solana’s upgradeable loader is supported.":
        (k.frozen?"No upgrade authority":"Upgradeable")+" · SHA-256 of the full allocation, including padding · "+k.hash};
      // A change to another field can redraw the wizard while awaiting RPC.
      if(root.isConnected) update();
      else refresh?.();
    };
    refresh=update;
    update();
  }
  let refresh;
  function reset() {open=false;typed=active="";result=refresh=null;revision++;}
  return {html,bind,reset};
}
