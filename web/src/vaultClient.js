// Browser side of a sponsored vault. Check the exact transaction again
// before showing the wallet. No general transaction or upload endpoint.
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519";
import { PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction } from "@solana/web3.js";
import * as M from "./market.js";
import * as V from "./verify.js";
import { FIRST } from "./firstVault.js";
import { publicPin, vaultTerms, matchesTerms } from "./vaultRelease.js";

const requireMatch=(v,m)=>{ if(!v) throw new Error(m); };
const same=(a,b)=>a.length===b.length && a.every((x,i)=>x===b[i]);
const calls=new Set(["list_bounties","check_eligibility","get_bounty","get_statement","prepare_submission","get_submission","reveal_submission"]);

export async function checkedCommit(release,prepared,prover,read) {
  const p=prepared, v=vaultTerms(release);
  requireMatch(v && p && p.simulation==="passed" && p.signed===false && p.sent===false &&
    p.payer===prover && p.payee===prover && p.bounty===v.address && p.bounty===release.bounty &&
    p.statement_hash===v.statementHash && p.env_hash===v.envHash && p.cluster==="mainnet-beta" &&
    p.market===v.market && p.config===v.config && p.market_sha256===FIRST.marketSha256 &&
    p.package_sha256===v.archiveSha256 && p.submission_enabled===true &&
    (!release.directory || (p.post_signature===v.post && p.sponsor===v.sponsor &&
      p.posted_stake_lamports===String(v.gross) && p.expected_expiry===v.expiry)) &&
    /^[a-f0-9]{64}$/.test(p.archive_sha256) && typeof p.transaction_base64==="string" && p.transaction_base64.length<=1644,
    "The suggested transaction differs from this vault.");
  const x=await V.submitTx({read,pin:publicPin(release),address:v.address,
    prover,payee:prover,archiveSha256:p.archive_sha256});
  const total=M.solPayout(x.onchain.lamports,x.onchain).reward;
  requireMatch(matchesTerms(v,x.onchain) && p.commitment===x.commitment &&
    M.checkerAt(x.cfg,Math.floor(Date.now()/1000))===release.checker &&
    total>=v.gross && p.reward?.token==="SOL" && String(total)===p.reward.gross_base_units &&
    p.expected_index===x.expectedIndex && p.expected_expiry===x.expectedExpiry,
    "The reward, verifier, expiry or queue changed. Refresh before signing.");
  const wire=Buffer.from(p.transaction_base64,"base64");
  const payload=VersionedTransaction.deserialize(wire);
  const instructions=x.ixs.map(ix=>new TransactionInstruction({programId:new PublicKey(ix.programId),
    keys:ix.keys.map(k=>({...k,pubkey:new PublicKey(k.pubkey)})),data:Buffer.from(ix.data)}));
  const message=new TransactionMessage({payerKey:new PublicKey(prover),recentBlockhash:payload.message.recentBlockhash,
    instructions}).compileToV0Message();
  const exact=new VersionedTransaction(message).serialize();
  requireMatch(x.ixs.length===1 && x.ixs[0].data.length===45 && same(wire,exact),
    "The transaction contains a different instruction, account or signature.");
  return exact;
}

// Wallets such as Phantom add compute budget and Lighthouse guard instructions
// when they sign. Those two programs may be added; every other instruction must
// match the original, in order, with the same accounts, flags and data.
const WALLET_ADDED=new Set(["ComputeBudget111111111111111111111111111111","L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"]);
const core=m=>TransactionMessage.decompile(m).instructions.filter(ix=>!WALLET_ADDED.has(ix.programId.toBase58()))
  .map(ix=>[ix.programId.toBase58(),...ix.keys.map(k=>`${k.pubkey.toBase58()}:${+k.isSigner}${+k.isWritable}`),Buffer.from(ix.data).toString("hex")].join(" "));
const sameIntent=(a,b)=>b.addressTableLookups.length===0 && b.header.numRequiredSignatures===1 &&
  a.recentBlockhash===b.recentBlockhash && a.staticAccountKeys[0].equals(b.staticAccountKeys[0]) && same(core(a),core(b));

export function verifyWalletResult(original,signed,wallet) {
  const payload=VersionedTransaction.deserialize(signed);
  requireMatch((same(original.subarray(65),signed.subarray(65)) ||
      sameIntent(VersionedTransaction.deserialize(original).message,payload.message)) &&
    payload.signatures.length===1 && same(signed,payload.serialize()) &&
    ed25519.verify(payload.signatures[0],payload.message.serialize(),M.key(wallet)),
    "The wallet returned a different message or invalid signature.");
  return M.b58encode(payload.signatures[0]);
}

export function receiptMatches(release,result,hash) {
  try {
    const r=result.receipt, bytes=new TextEncoder().encode(JSON.stringify({v:1,kind:"receipt",bounty:release.bounty,
      index:result.index,archive_sha256:hash,uploaded:r.uploaded}));
    const message=Uint8Array.from([255,...new TextEncoder().encode("lean-proof-market receipt v1\n"),...M.sha256(bytes)]);
    return result.receipt_verified===true && result.signer===release.receipt && r.v===1 && r.kind==="receipt" &&
      r.archive_sha256===hash && r.bounty===release.bounty && r.index===result.index &&
      Number.isInteger(r.index) && r.index>=0 && r.index<0xffffffff &&
      Number.isSafeInteger(r.uploaded) && r.uploaded>0 && r.uploaded<=result.reveal_by &&
      ed25519.verify(M.b58decode(result.signature),message,M.key(release.receipt));
  } catch { return false; }
}

export function vaultActions(release,{wallet,connect,sign,send,read,fetcher=fetch}) {
  let serial=0;
  const verified=new WeakSet();
  const call=async(name,args={})=>{
    requireMatch(calls.has(name) && (!args.bounty || args.bounty===release.bounty) &&
      (!args.prover || args.prover===wallet()) && (!args.wallet || args.wallet===wallet()),
      "This request belongs to a different wallet or vault.");
    const id=++serial;
    const r=await fetcher("/mcp",{method:"POST",redirect:"error",credentials:"omit",cache:"no-store",
      signal:AbortSignal.timeout(35000),headers:{"Content-Type":"application/json","Accept":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:args}})});
    const reply=await r.json();
    requireMatch(r.ok && reply.id===id && reply.jsonrpc==="2.0" && !reply.error,"The proof service could not verify the request.");
    const result=reply.result, out=result?.structuredContent;
    if(result?.isError || !out) throw new Error(result?.content?.[0]?.text?.slice(0,260) || "The proof service is unavailable.");
    requireMatch(out.cluster===release.cluster && out.market===release.market && out.config===release.config &&
      (!args.bounty || (out.bounty===args.bounty && (!release.directory ||
        (out.post_signature===release.post && out.package_sha256===release.directory.archiveSha256 &&
         out.sponsor===release.directory.sponsor && out.posted_stake_lamports===release.directory.stake)))),
      "Unexpected proof market or vault.");
    if(name==="prepare_submission") {
      requireMatch(out.archive_sha256===args.archive_sha256 && out.payer===args.prover && out.payee===args.prover,
        "The transaction names another archive or wallet.");
      verified.add(Object.freeze(out));
    }
    if(name==="reveal_submission") requireMatch(receiptMatches(release,out,args.archive_sha256),
      "Receipt could not be verified. Check your submission before trying again.");
    return out;
  };
  async function signAndSend(prepared,signal) {
    signal?.throwIfAborted();
    requireMatch(verified.delete(prepared),"Refresh the unsigned transaction first.");
    const prover=wallet();
    const wire=await checkedCommit(release,prepared,prover,read);
    signal?.throwIfAborted();
    requireMatch(prover===wallet(),"The wallet changed. Reconnect and review.");
    const signed=await sign(Uint8Array.from(wire));
    signal?.throwIfAborted();
    requireMatch(prover===wallet(),"The wallet changed. No transaction was sent.");
    const sig=verifyWalletResult(wire,signed,prover);
    try {
      const sent=await send(signed);
      requireMatch(sent===sig,"Unconfirmed signature.");
    } catch {
      throw new Error("Confirmation is uncertain. Check your wallet activity before submitting again.");
    }
    return sig;
  }
  return {release,wallet,connect,call,signAndSend};
}
