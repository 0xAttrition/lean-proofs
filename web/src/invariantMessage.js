// The wallet signs a canonical, readable proposal. This is a second consent,
// distinct from the statement upload and every transaction or proof signature.
const limits = {title:[8,100], source:[8,220], impact:[16,480], violation:[16,480], assumptions:[8,480]};
export const invariantFields = Object.keys(limits);
export function invariantMessage(p) {
  const key = s=>typeof s==="string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
  const hash = s=>typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
  if(!key(p?.program) || !key(p.author) || !hash(p.statement_hash) || !hash(p.preflight_hash))
    throw Error("Invalid statement identity.");
  for(const [field,[min,max]] of Object.entries(limits)){
    const s=p[field];
    if(typeof s!=="string" || s!==s.trim() || s.length<min || s.length>max ||
       /[\p{Cc}\p{Cf}\u2028\u2029<>]|(?:https?|data|javascript):|www\./iu.test(s))
      throw Error("Check "+field+". Use "+min+" to "+max+" characters of plain text on one line, without links.");
  }
  return new TextEncoder().encode(["Lean Proofs (mainnet-beta)","Publish this invariant proposal for public sponsorship.",
    "No transaction, reward or automatic funding.","program: "+p.program,"author: "+p.author,
    "statement: "+p.statement_hash,"preflight: "+p.preflight_hash,...invariantFields.map(k=>k+": "+p[k]),""].join("\n"));
}
