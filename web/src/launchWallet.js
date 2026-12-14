import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519";
import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { buildV1, inspectV1, stampV1 } from "./launchWire.js";

const ensure=(ok,msg)=>{ if(!ok)throw Error(msg); };
const same=(a,b)=>Buffer.from(a).equals(Buffer.from(b));
const changed="The transaction changed or the wallet signature was invalid. Nothing was sent.";
const stale="The account changed. Review the transaction again.";
export const supportsV1 = feature => Array.from(feature?.supportedTransactionVersions || []).some(v=>v===1 || v==="1");

// The caller simulates and submits through the same configured mainnet RPC.
// The wallet always signs first, including when a new account must co-sign.
export async function prepareLaunch(request) {
  for(let attempt=0;attempt<2;attempt++){
    ensure(request.current(),stale);
    let recent;
    try {
      recent=await request.connection.getLatestBlockhash("confirmed");
    } catch {
      if (attempt) throw Error("Couldn’t get a fresh blockhash. Nothing was sent.");
    }
    if(recent?.blockhash) {
      const result=await simulateAndSign(request,recent.blockhash);
      if(result)return result;
    }
    if (!attempt)await new Promise(resolve=>setTimeout(resolve,450));
  }
  throw Error("Couldn’t simulate this transaction on Solana. Please retry. Nothing was sent.");
}

// A null result is possible only before requesting a signature.
async function simulateAndSign({payer,instructions,extra=[],alt,feature,connection,sign,current,preferV0=false,progress=()=>{}},blockhash) {
  const budget=instructions.some(ix=>ix.programId.equals(ComputeBudgetProgram.programId));
  const v1=!preferV0 && !alt && !budget && supportsV1(feature);
  let packet, bytes, keys, message;
  if (v1) {
    bytes=stampV1(buildV1(payer,instructions,0,1_400_000),blockhash);
    const info=inspectV1(bytes);
    keys=info.signerKeys;
    message=info.message;
    packet={message,serialize:()=>bytes};
  } else {
    const input=new TransactionMessage({payerKey:payer,recentBlockhash:blockhash,instructions});
    const versions=Array.from(feature?.supportedTransactionVersions||[]);
    const legacy=!alt && (versions.length===0 || !versions.some(v=>v===0 || v==="0")) && versions.every(v=>v==="legacy");
    packet=new VersionedTransaction(legacy ? input.compileToLegacyMessage() : input.compileToV0Message(alt?[alt]:[]));
    keys=packet.message.staticAccountKeys.slice(0,packet.message.header.numRequiredSignatures);
    message=packet.message.serialize();
    bytes=packet.serialize();
    ensure(bytes.length<=1232,"This transaction is too large for v0. Review a smaller operation or use a v1 wallet.");
  }
  ensure(keys[0].equals(payer) && keys.length===extra.length+1 &&
    keys.slice(1).every(k=>extra.some(s=>s.publicKey.equals(k))),"Unexpected signer list. Nothing was sent.");
  ensure(current(),stale);
  let result;
  try { result=await connection.simulateTransaction(packet,{sigVerify:false,commitment:"confirmed"}); }
  catch { return null; }
  if (result?.value?.err === "BlockhashNotFound")return null;
  if (result?.value?.err !== null) {
    const error=result?.value?.err;
    const code=error?.InstructionError?.[1]?.Custom;
    if (Number.isInteger(code)) throw Error("Simulation failed. Custom program error: 0x"+code.toString(16));
    if (/insufficient/i.test(JSON.stringify(error))) throw Error("Insufficient SOL for network fees or account rent. Nothing was sent.");
    throw Error("Solana rejected the simulation. Refresh the sale and check your receipt. Nothing was sent.");
  }
  ensure(current(),stale);
  progress();
  const out=await sign(Uint8Array.from(bytes));
  ensure(current(),stale);
  if (v1) {
    const parsed=inspectV1(out);
    ensure(same(parsed.message,message) && parsed.signatures.slice(1).every(s=>!s.some(Boolean)) &&
      ed25519.verify(parsed.signatures[0],message,payer.toBytes()),changed);
    const signed=Uint8Array.from(out);
    for (let i=1;i<keys.length;i++) {
      const k=extra.find(s=>s.publicKey.equals(keys[i]));
      signed.set(ed25519.sign(message,k.secretKey.subarray(0,32)),message.length+64*i);
    }
    return signed;
  }
  const signed=VersionedTransaction.deserialize(out);
  ensure(same(signed.message.serialize(),message) && signed.signatures.length===keys.length &&
    signed.signatures.slice(1).every(s=>!s.some(Boolean)) &&
    ed25519.verify(signed.signatures[0],message,payer.toBytes()),changed);
  if (extra.length) signed.sign(extra);
  return signed.serialize();
}
