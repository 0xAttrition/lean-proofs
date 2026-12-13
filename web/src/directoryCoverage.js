// Directory receipts and independently published release archives are separate.
// The index already deduplicates statements across sponsored and free submissions.
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
export const digest = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
export function coverage(p, now = Date.now()/1000) {
  const f = p.facts, c = p.counts;
  const model = count(c?.model) + count(p.free_count);
  const source = count(c?.source), bytecode = count(c?.bytecode);
  const mismatch = ["differs","stale"].includes(p.build_match) || count(c?.stale) > 0;
  const usable = p.cluster === "mainnet-beta" && p.records_here === true &&
    ["upgradeable","frozen"].includes(f?.frozen) && digest(f.code_sha256) &&
    count(f.read_slot) > 0 && count(f.read_at) > 0 && f.read_at <= now + 60 &&
    now - f.read_at <= 45 * 60 && c && ["bytecode","source","model","stale","flagged"].every(k=>count(c[k])===c[k]) &&
    count(p.free_count ?? 0) === (p.free_count ?? 0) && Number.isSafeInteger(model+source+bytecode);
  // A mixed set can include both matching and outdated builds. Require review
  // before awarding a rank or exporting a positive statement in that case.
  const review = mismatch || (bytecode>0 && p.build_match!=="match");
  const eligible = usable && !review;
  const level = !eligible ? "" : bytecode ? "Bytecode" : source ? "Source" : model ? "Model" : "";
  const values = eligible ? [bytecode,source,model] : [0,0,0];
  return {usable:!!usable, review, level, values, total:bytecode+source+model, strongest:values.find(Boolean)||0};
}
const compare = (a,b) => b[0]-a[0] || b[1]-a[1] || b[2]-a[2];
export function rankPrograms(rows, sort, now = Date.now()/1000, pending = ()=>false) {
  const all = rows.map(p=>{
    const c=coverage(p,now);
    return pending(p) ? {p,...c,review:true,level:"",values:[0,0,0]} : {p,...c};
  });
  all.sort((a,b) => compare(a.values,b.values) ||
    a.p.address.localeCompare(b.p.address,"en"));
  let previous;
  for(const [i,r] of all.entries()) {
    r.rank = !r.level ? null : previous && !compare(previous.values,r.values) ? previous.rank : i+1;
    previous = r;
  }
  const field = {listed:p=>p.listed_at,deploy:p=>p.facts?.last_deploy_slot,open:p=>p.open_bounties}[sort];
  if(["listed","deploy","open"].includes(sort))all.sort((a,b)=>count(field(b.p))-count(field(a.p)));
  return all;
}
