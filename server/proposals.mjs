// Use the same signed, preflighted statement, journal and vault as a normal bounty.
// A proposal never starts a worker, posts a transaction or grants proof credit.
import { invariantFields, invariantMessage } from "../web/src/invariantMessage.js";
import { target } from "./directory-vault.mjs";
import { verify58 } from "./chain.mjs";
import { b58decode, isKey } from "../web/src/market.js";

function fail(status,message) { throw Object.assign(Error(message),{status,visitor:true}); }
const valid=h=>typeof h==="string" && /^[a-f0-9]{64}$/.test(h);
export function proposals({S,free,pins,allowed,record,now,visible,available}) {
  const known = new Map();
  function apply(s) {
    if(s.proposal) known.set(s.statementHash,s.proposal);
  }
  function view(p) {
    const st=S.statements.get(p.statement_hash);
    const {address}=target(pins,st);
    const b=S.bounties.get(address);
    const receipt=free.accepted(p.program).find(x=>x.statement_hash===st.statementHash);
    const live=!!(b && visible(b));
    const state=receipt || b?.closed?.how==="released" ? "solved" :
      b?.closed ? "closed" : live ? "funded" :
      b?.post || b?.account || st.preflight!==p.preflight_hash ? "review" : "proposed";
    return {...p, state, proof:receipt?.id??null, vault:live || b?.closed ? address : null};
  }
  function post(p) {
    if(!p || typeof p!=="object" || Array.isArray(p) || !valid(p.statement_hash) ||
       Object.keys(p).some(k=>!["program","author","statement_hash","preflight_hash","signature",...invariantFields].includes(k)))
      fail(400,"Invalid proposal fields.");
    let message;
    try {message=invariantMessage(p);} catch(e) {fail(400,e.message);}
    const st=S.statements.get(p.statement_hash);
    if(!st?.directory || st.meta.program!==p.program || !isKey(p.author) ||
       Object.keys(st.auth??{})[0]!==p.author || !allowed(p.author))
      fail(403,"Use the wallet that first uploaded this statement.");
    let sig;
    try { if(typeof p.signature==="string" && p.signature.length<=88) sig=b58decode(p.signature); } catch {}
    if(sig?.length!==64 || !verify58(p.author,message,sig)) fail(403,"Sign this exact proposal with the author wallet.");
    if(st.proposal) {
      if(st.proposal.signature!==p.signature) fail(409,"This statement already has a proposal.");
      return view(st.proposal);
    }
    if(!available()) fail(503,"The Directory is catching up. Please retry shortly.");
    if(!free.ready(st) || st.preflight!==p.preflight_hash) fail(409,"Wait for a current, unflagged statement check.");
    if(view(p).state!=="proposed") fail(409,"This statement already has a vault or proof.");
    // Store one immutable signed object in the existing statement journal.
    const proposal={...p,created:now()};
    record({t:"stmt",s:{statementHash:st.statementHash,proposal}});
    return view(proposal);
  }
  function list(q) {
    const hash=q.get("statement"), program=q.get("program"), after=q.get("after");
    if([...q.keys()].some(k=>!["statement","program","after"].includes(k)||q.getAll(k).length!==1) ||
      (hash!==null && !valid(hash)) || (program!==null && (program.length>44||!isKey(program))) ||
      (after!==null && (!valid(after) || !known.has(after)))) fail(400,"Invalid proposal filter.");
    const rows=[];
    let skip=after!==null;
    for (const item of [...known.values()].reverse()) {
      if(skip){ if(item.statement_hash===after) skip=false; continue; }
      if((!hash || item.statement_hash===hash) && (!program || item.program===program)) rows.push(item);
      if(rows.length>25)break;
    }
    return {cluster:"mainnet-beta",proposals:rows.slice(0,25).map(view),
      next:rows.length>25?rows[24].statement_hash:null};
  }
  return {list,post,apply};
}
