// An author reward is a separate, voluntary transfer. It never changes a
// canonical Post, bounty, checker decision, payout or program registration.
import * as M from "./market.js";
import {proofAccounts,reviewRecord,validAddress,sol,inspectPackage,requireThat,
  SponsorError,sendSponsorTransaction} from "./sponsor.js";
import {storedArchive} from "./sponsorUI.js";
import {verifyProposal,invariantCredit} from "./invariantCredit.js";

// The public walkthrough used a one-use message signer. Never offer a payment to it.
export const exampleStatement="58224368d73c29aba804041b6a59e0c4596cb4e10b07b44469d7967c8ea3a17b";
export function rewardAmount(input) {
  if(typeof input!=="string")return null;
  const m=/^(0|[1-9]\d{0,6})(?:\.(\d{1,9}))?$/.exec(input.trim());
  if(!m)return null;
  const n=BigInt(m[1])*1000000000n+BigInt((m[2]||"").padEnd(9,"0"));
  return n>0n&&n<=BigInt(Number.MAX_SAFE_INTEGER)?n:null;
}
function canPay(p,wallet) {
  requireThat(verifyProposal(p)&&p.statement_hash!==exampleStatement,"The author could not be verified.");
  requireThat(validAddress(wallet)&&wallet!==M.SYSTEM&&p.author!==wallet&&p.author!==M.SYSTEM,
    "Use a different wallet from the proposal author.");
}
export function rewardIx(p,wallet,amount) {
  canPay(p,wallet);
  requireThat(typeof amount==="bigint"&&amount>0n&&amount<=BigInt(Number.MAX_SAFE_INTEGER),"Enter a positive SOL amount.");
  return M.transfer({from:wallet,to:p.author,lamports:amount});
}
function requireWallet(ctx) {
  requireThat(typeof ctx.signTransaction==="function"&&ctx.canSignTransaction()===true,
    "Use a wallet that can sign mainnet transactions to send a reward.");
}
export async function approveReward({p,amount,wallet,ctx,current,pending,authenticate}) {
  requireWallet(ctx);
  const signature=p.signature;
  const ix=rewardIx(p,wallet,amount);
  const still=()=>current()&&ctx.wallet()===wallet&&ctx.canSignTransaction()===true&&
    p.signature===signature&&verifyProposal(p);
  const verify=async()=>{
    requireThat(still(),"The wallet or proposal changed.");
    const author=await authenticate();
    requireThat(still()&&author===p.author&&author===ix.keys[1].pubkey,"The author or proposal changed.");
  };
  await verify();
  const approved=await ctx.confirm("Reward this author on mainnet?",[
    ["From",wallet],["Author receives",sol(amount)],["Recipient",p.author],["Program",p.program],
    ["Statement SHA-256",p.statement_hash],["Total debit",sol(amount)+" + network fee"]
  ],"One direct SOL payment for the proposal. It is independent of any proof or bounty and cannot be refunded by the protocol. Check the full recipient address.");
  if(approved!==true)return null;
  await verify();
  return sendSponsorTransaction({sponsor:wallet,ixs:[ix],connection:ctx.connection(),
    sign:ctx.signTransaction,current:still,pending});
}
async function verifyAuthor(p,ctx,release,api,signal,pkg) {
  requireThat(release.cluster==="mainnet-beta"&&pkg.statement.statementHash===p.statement_hash&&
    pkg.statement.programId===p.program,"The statement does not match this proposal.");
  const [status,chain,accounts]=await Promise.all([
    api("statements/"+p.statement_hash),proofAccounts(release,ctx.read,pkg),ctx.read([p.author])
  ]);
  requireThat(!signal.aborted && status?.signed_by?.[0]===p.author && status.package_sha256===pkg.archive.sha256 &&
    status.preflight?.hash===p.preflight_hash,"The original author or the statement check changed.");
  const recipient=accounts[0];
  requireThat(recipient===null||recipient?.owner===M.SYSTEM&&recipient.executable===false&&recipient.data?.length===0,
    "This recipient is not a regular SOL wallet.");
  const checked=reviewRecord(release,pkg,p.author,status,chain);
  const credit=await invariantCredit(async path=>{
    const board=await api(path);
    requireThat(board?.proposals?.[0]?.signature===p.signature,"The published proposal changed.");
    return board;
  },pkg.statement,{record:checked,hash:status.preflight.hash});
  return credit?.author;
}
const explorer=sig=>"https://explorer.solana.com/tx/"+sig;
const inFlight=new Set();
const sent=new Map();
const busy="A review is already open. Check the other tab.";
const storageError="Payment history is unavailable. Check your wallet before trying again.";
function previousPayment(key) {
  if(sent.has(key))return sent.get(key);
  let sig;
  try {sig=localStorage.getItem(key);}catch{throw new SponsorError(storageError);}
  if(sig===null)return null;
  requireThat(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(sig)&&M.b58decode(sig).length===64,storageError);
  sent.set(key,sig);
  return sig;
}
// Hold the lock through the final RPC call. A second tab must never queue
// another consent prompt behind the first one.
async function withReviewLock(key,review) {
  if(!navigator.locks?.request)return review();
  return navigator.locks.request(key,{ifAvailable:true},lock=>{
    requireThat(lock,busy);
    return review();
  });
}
export function authorPanel(p,ctx,release,api,signal) {
  const root=document.createElement("details");
  root.className="iv-reward";
  if(p.statement_hash===exampleStatement){
    const note=document.createElement("small");
    note.className="iv-example";
    note.textContent="Example proposal · Its one-use signer cannot receive author rewards.";
    return note;
  }
  root.innerHTML=`<summary>Reward the author</summary>
    <p>Send a one-time SOL payment if you value this rule. Review the failure case and assumptions first. A proposal can earn a reward even if nobody has proved it. A separate wallet approval is required.</p>
    <p>Recipient <code></code></p><div class="iv-pay">
    <label>Reward in SOL<input type="text" inputmode="decimal" autocomplete="off" maxlength="17" placeholder="0.00"></label>
    <button type="button" class="smallbtn">Review payment</button></div>
    <p role="status" aria-live="polite"></p>`;
  root.querySelector("code").textContent=p.author;
  const field=root.querySelector("input"), button=root.querySelector("button"), msg=root.querySelector("[role=status]");
  let running=false;
  const receipt=sig=>{
    const a=document.createElement("a");
    a.href=explorer(sig);a.target="_blank";a.rel="noopener noreferrer";
    a.textContent="Check transaction ↗";
    msg.replaceChildren("A payment was signed. Check its status before paying again. ",a);
    field.disabled=button.disabled=true;
  };
  button.onclick=async()=>{
    if(running)return;
    const wallet=ctx.wallet();
    if(!wallet){await ctx.connect();return;}
    const amount=rewardAmount(field.value);
    if(!amount){msg.textContent="Enter SOL with up to nine decimal places.";return;}
    const key="lean.author.v1:"+wallet+":"+p.statement_hash;
    if(inFlight.has(key)){msg.textContent=busy;return;}
    running=true;inFlight.add(key);field.disabled=button.disabled=true;
    const current=()=>root.isConnected&&root.open&&!signal.aborted&&ctx.wallet()===wallet&&
      rewardAmount(field.value)===amount&&!previousPayment(key);
    const review=async()=>{
      const previous=previousPayment(key);
      if(previous){receipt(previous);return;}
      requireWallet(ctx);
      canPay(p,wallet);
      msg.textContent="Checking author signature, statement and recipient…";
      const response=await fetch(release.api+"/api/statements/"+p.statement_hash+"/package",{signal,cache:"no-store",redirect:"error"});
      const file=new File([await storedArchive(response)],"statement.tar.gz",{type:"application/gzip"});
      const pkg=await inspectPackage(release,p.program,file,ctx.readFile);
      const tx=await approveReward({p,amount,wallet,ctx,current,
        authenticate:()=>verifyAuthor(p,ctx,release,api,signal,pkg),
        pending:sig=>{
          // Persist the signed receipt before broadcasting. An interrupted
          // response must leave the user able to check this exact payment.
          requireThat(!previousPayment(key),busy);
          try{localStorage.setItem(key,sig);}catch{throw new SponsorError(storageError);}
          requireThat(previousPayment(key)===sig,storageError);
          receipt(sig);
        }});
      if(tx===null)msg.textContent="Cancelled. No SOL sent.";
    };
    try {
      await withReviewLock(key,review);
    }catch(e){
      if(sent.has(key))receipt(sent.get(key));
      else msg.textContent=e instanceof SponsorError?e.message:"Could not confirm this payment. Check your wallet before retrying.";
    }finally{
      inFlight.delete(key);running=false;
      button.disabled=field.disabled=sent.has(key);
    }
  };
  return root;
}
