// Resolve Token-2022 Execute extras. Never accept a signer list or writable
// transaction accounts from the draft or MCP caller. Derive the manifest PDA
// from the actual mint's hook, verify its owner and use its Execute entry.
import { PublicKey } from '@solana/web3.js';
import { Buffer } from 'buffer';

const execute=Buffer.from([105,37,101,197,75,251,102,26]);
const key=k=>new PublicKey(k);
const ro=pubkey=>({pubkey,isSigner:false,isWritable:false});
function check(ok,reason="Invalid transfer hook account list.") {
  if (!ok) throw Error(reason);
}
export function hookKeys(hook,mint) {
  const program=key(hook);
  return [program,PublicKey.findProgramAddressSync([Buffer.from("extra-account-metas"),key(mint).toBuffer()],program)[0]];
}
function derive(program,bytes,keys,amount) {
  const ix=Buffer.alloc(16);
  execute.copy(ix);
  ix.writeBigUInt64LE(BigInt(amount),8);
  const seeds=[];
  for (let i=0;i<32;) {
    const t=bytes[i++];
    if (!t) { check(!bytes.subarray(i).some(Boolean)); break; }
    check(i<32 && seeds.length<15);
    const n=bytes[i++];
    if (t===1) {
      check(n>0 && i+n<=32);
      seeds.push(bytes.subarray(i,i+n)); i+=n;
    } else if (t===2) {
      check(i<32 && n+bytes[i]<=16);
      seeds.push(ix.subarray(n,n+bytes[i++]));
    } else if (t===3) {
      check(n<keys.length);
      seeds.push(keys[n].toBuffer());
    } else throw Error("This hook needs a custom resolver for account-data seeds.");
  }
  return PublicKey.findProgramAddressSync(seeds,program)[0];
}

export function resolveHook({hook,source,mint,destination,authority,amount,read}) {
  if (!hook) return [];
  const [program,list]=hookKeys(hook,mint);
  check(read(program)?.executable===true,"The transfer hook is unavailable.");
  const account=read(list);
  if (account === null) return [ro(program)];
  check(account && !account.executable && String(account.owner)===String(program),"Wrong transfer hook list owner.");
  const data=Buffer.from(account.data);
  check(data.length>=16 && data.subarray(0,8).equals(execute));
  const count=data.readUInt32LE(12),end=16+35*count;
  check(count<=6,"The hook exceeds the AMM limit of eight extra accounts per transfer.");
  check(end<=data.length && data.readUInt32LE(8)===4+35*count);
  const keys=[source,mint,destination,authority,list].map(key),out=[];
  for(let i=0;i<count;i++){
    const pos=16+35*i, kind=data[pos], config=data.subarray(pos+1,pos+33);
    check(!data[pos+33],"A transfer hook cannot request another signer.");
    check(data[pos+34]<=1);
    const writable=!!data[pos+34];
    let pubkey;
    if (kind===0) pubkey=key(config);
    else {
      check(kind===1 || (kind>=128 && kind-128<keys.length),"Unsupported transfer hook address type.");
      pubkey=derive(kind===1?program:keys[kind-128],config,keys,amount);
    }
    check(!writable || (!keys.slice(0,5).some(k=>k.equals(pubkey)) && !program.equals(pubkey)),
      "Transfer hook requests a protected account as writable.");
    keys.push(pubkey);
    out.push({pubkey,isSigner:false,isWritable:writable});
  }
  return [...out,ro(program),ro(list)];
}

// No new signer, no elevation of an existing launch account, and no
// forwarding the caller's other transaction roles to an arbitrary hook.
export function appendHook(ix,...groups) {
  const protectedKeys=new Set(ix.keys.map(k=>String(k.pubkey)).concat(String(ix.programId)));
  for(const metas of groups) for(const m of metas) {
    check(!m.isSigner && !protectedKeys.has(String(m.pubkey)),
      "Transfer hook accounts overlap the launch or a transaction signer.");
  }
  ix.keys.push(...groups.flat());
  return ix;
}
export async function addTokenHook(ix, read, transfer) {
  if (!transfer.hook) return ix;
  const keys=hookKeys(transfer.hook,transfer.mint).map(String);
  const entries=await read(keys);
  check(entries?.length===keys.length,"Incomplete transfer hook read.");
  return appendHook(ix,resolveHook({...transfer,read:k=>entries[keys.indexOf(String(k))]}));
}
