// Distinguish launch terms, observed state and the separate source proof.
import {ANNOUNCED, FINALIZED, RECLAIMED} from "./launch.js";
import {CPMM, AMM_V2} from "./launchverify.js";

export function liquidityState(l) {
  if(l.state===RECLAIMED)return ["none","Reclaimed","The creator took back the sale tokens. No liquidity was opened by this Fair Launch."];
  const type=l.terms.lpLock;
  if(![0,1,2].includes(type)||![ANNOUNCED,FINALIZED].includes(l.state))return ["none","Unknown","The account does not identify a supported lock."];
  if(type===1)return ["bad","Unlocked","The LP recipient can withdraw liquidity after receiving the position."];
  if(l.state!==FINALIZED)return ["none",type===2?"Burn at launch":"Lock at launch",
    "This is an announced term. The pool has not opened. Check the launch record again after settlement."];
  if(l.venue===CPMM&&!l.raw.lpDone&&type!==2)
    return ["warn","Lock pending","The pool exists. The extra step that locks its liquidity has not completed."];
  return ["good",type===2?"Burn recorded":"Lock recorded",
    "The finalized launch records this outcome. The current state and upgrade authority of the external venue need a separate check."];
}

export function verificationRows(r,source,limit){
  const {l,mint:m,facts:f}=r,match=f?.match===true&&f.frozen===true&&!f.problem;
  const build=!f||f.problem?["none","Unavailable","The program read failed. Refresh before continuing."]:
    !f.frozen?["bad","Upgradeable","The upgrade authority can change the launch rules."]:
    match?["good","Frozen · build matches","The loader reports no upgrade authority. The executable matches the published SHA-256 with only zero padding after it."]:
    ["warn",f.match===false?"Build differs":"Build unconfirmed","This deployment could not be linked to the published executable."];
  const authority=(value,off,on)=>value===null?["good","Revoked",off]:
    value?["bad","Active",on]:["none","Unknown","The mint could not be read."];
  const lock=liquidityState(l);
  const qualified=match&&source;
  const out=[
    ["Launch program",...build,"program"],
    ["Mint authority",...authority(m.mintAuthority,"This mint cannot issue more units under the current token rules.",
      "More tokens can be issued. Review who controls the mint and any declared protocol."),"mint"],
    ["Freeze authority",...authority(m.freezeAuthority,"The mint has no authority to freeze an individual token account.",
      "The freeze authority can restrict token transfers."),"mint"],
    ["Pool liquidity",...lock,"sale"],
    ["Team allocation",l.tTeam?"warn":"none",l.tTeam?"Vested share":"None declared",
      (l.tTeam?"The announced team allocation vests over 182.5 days.":"No tokens are assigned to the team allocation.")+
      " This does not identify purchases from related wallets or the beneficial owners of other allocations.","sale"],
    ["Wallet limit","none",l.walletCap?limit:"No limit",
      l.walletCap?"Applies to gross contributions for each wallet before refunds. One person can control several wallets.":
      "There is no per-wallet ceiling. The sale’s maximum applies to the total amount accepted.","sale"],
    [l.scheduled && l.venue!==AMM_V2?"Timing and deposits":"Settlement rules",qualified?"scope":"none",qualified?"Source proofs":"Unconfirmed",
      qualified && (source.scheduled || l.venue===AMM_V2) ? source.status+" "+source.limits :
      qualified?"The published Lean proofs cover selected rules for successful calls, including allocation, settlement and refunds under account and funding assumptions. They do not establish compiler equivalence, future prices or the behavior of external venues.":
      "The page could not match this program to a reviewed source release. Check the exact deployment and its build.","source"],
  ];
  if(l.protocol)out.splice(4,0,["Receiving protocol","warn","Separate program","The Fair Launch proofs do not establish what the receiving program will do with tokens or authority.","protocol"]);
  return out;
}
