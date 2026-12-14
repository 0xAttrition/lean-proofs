// Sponsor-side checks. A server suggests status and signed records. Only the
// package in the user's browser determines the vault and transaction bytes.
import { Buffer } from "buffer";
import { ed25519 } from "@noble/curves/ed25519";
import { ComputeBudgetProgram, Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import * as M from "./market.js";
import * as V from "./verify.js";
import { checkPackage, LIMITS } from "./pkg.js";
import { FIRST } from "./firstVault.js";
import { directoryConfig, publicPin, matchesTerms, vaultTerms } from "./vaultRelease.js";
import { verifyWalletResult } from "./vaultClient.js";

const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const clock = "SysvarC1ock11111111111111111111111111111111";
const encode = s => new TextEncoder().encode(s);
const digest = b => M.hex(M.sha256(b));
export const MINIMUM = 100000000n;
export const RENT = BigInt(M.BOUNTY_RENT);
const maxStake = BigInt(Number.MAX_SAFE_INTEGER) - RENT;
export const validAddress = address => typeof address === "string" && address.length <= 44 && M.isKey(address) && M.b58encode(M.key(address)) === address;
export class SponsorError extends Error {}
export function requireThat(value, message) {
  if (!value) throw new SponsorError(message);
}
export function reward(text) {
  const m = /^(\d{1,11})(?:\.(\d{1,9}))?$/.exec(text.trim());
  if (!m) return null;
  const n = BigInt(m[1]) * 1000000000n + BigInt((m[2] || "").padEnd(9,"0"));
  return n >= MINIMUM && n <= maxStake ? n : null;
}
export function sol(n) {
  return (n / 1000000000n) + ("." + String(n % 1000000000n).padStart(9,"0")).replace(/0+$/,"").replace(/\.$/,"") + " SOL";
}

// Reproducible, regular files only. There are no user-controlled paths.
// The archive is read back through the same parser as uploaded packages.
export async function makePackage(program,title,description,source) {
  requireThat(validAddress(program) && program !== M.SYSTEM, "Enter the mainnet program address.");
  requireThat(title.trim() && title.length <= 120, "Give the proof a short title.");
  requireThat(source.trim(), "Paste your Lean statement, including def Bounty.Target : Prop.");
  const meta = {version:1,env:FIRST.environment,cluster:"mainnet-beta",program};
  return gzipSources([
    ["Bounty.lean",source],
    ["README.md",`# ${title.trim()}\n\n${description.trim()}\n`],
    ["bounty.json",JSON.stringify(meta,null,2)+"\n"]
  ]);
}

export function makeSolution(source) {
  requireThat(source.trim(), "Paste your proof in Solution.lean.");
  return gzipSources([["Solution.lean",source]]);
}

async function gzipSources(files) {
  const chunks = [];
  for (const [name,text] of files) {
    const content = encode(text), h = new Uint8Array(512);
    const oct = (n,d) => n.toString(8).padStart(d-1,"0")+"\0";
    h.set(encode(name));
    h.set(encode("0000644\0"+"0000000\0"+"0000000\0"+oct(content.length,12)+oct(0,12)+"        0"),100);
    h.set(encode("ustar\0"+"00"),257);
    h.set(encode(oct(h.reduce((sum,x)=>sum+x,0),7)+" "),148);
    chunks.push(h,content,new Uint8Array((512-content.length%512)%512));
  }
  chunks.push(new Uint8Array(1024));
  const stream = new Blob(chunks).stream().pipeThrough(new CompressionStream("gzip"));
  return new Blob([await new Response(stream).arrayBuffer()],{type:"application/gzip"});
}

export async function inspectStatement(release,program,file,readFile) {
  requireThat(validAddress(program), "Enter the mainnet program address.");
  let archive, pkg;
  try {
    archive = await readFile(file,LIMITS.package);
    pkg = await checkPackage(archive.entries);
  } catch (err) {
    throw new SponsorError(String(err.message).slice(0,240));
  }
  requireThat(program !== M.SYSTEM && pkg.meta.cluster === release.cluster && pkg.meta.program === program && pkg.meta.env === FIRST.environment,
    "Check bounty.json. It must name this program, mainnet-beta and "+FIRST.environment+".");
  const statement = {kind:M.SOL,programId:program,statementHash:pkg.statementHash,buildHash:pkg.buildHash,
    envHash:release.envHash,market:release.market,config:release.config};
  const vault = M.canonicalBounty(statement).address;
  return {pkg,archive,statement,vault};
}

export async function inspectPackage(release,program,file,readFile) {
  const selection = await inspectStatement(release,program,file,readFile);
  requireThat(selection.vault !== release.bounty, "The original AMM v2 bounty already uses this statement.");
  return selection;
}

// Authenticate the network before accepting account bytes. Reject redirects
// and read the finalized bank using two independent configured readers.
export function sponsorReader(nodes,fetcher=fetch) {
  const origins = [...new Set(nodes.filter(u=>u.startsWith("https://")))];
  const readers = new Set();
  const request = async (url,opts) => {
    const init = {...opts,cache:"no-store",redirect:"error",credentials:"omit"};
    if (!readers.has(url)) {
      const genesisResponse = await fetcher(url,{...init,signal:AbortSignal.timeout(12000),body:JSON.stringify({jsonrpc:"2.0",id:1,method:"getGenesisHash",params:[]})});
      if (!genesisResponse.ok || (await genesisResponse.json()).result !== genesis) throw new Error("Unknown network.");
      readers.add(url);
    }
    const query = JSON.parse(init.body);
    query.params[1].commitment = "finalized";
    const res = await fetcher(url,{...init,signal:AbortSignal.timeout(12000),body:JSON.stringify(query)});
    if (!res.ok) throw new Error("Mainnet reader unavailable.");
    return res;
  };
  const read = V.rpcReader(origins,request,{min:2});
  const verified = async addresses => {
    try { return await read(addresses); }
    catch {
      const n=read.last?.answered.length || 0;
      throw new SponsorError(n>=2 ? "The mainnet readers disagreed on the account data. Refresh and check again." :
        (n ? "Only one mainnet reader returned account data." : "Neither mainnet reader returned account data.")+
        " Both are required. Check your connection and retry. Nothing was sent.");
    }
  };
  // Only unsigned RPCs can switch between the readers that verified the
  // accounts. Use the same browser request headers as those successful reads.
  verified.simulators = () => (read.last?.answered || []).map(url=>new Connection(url,{
    commitment:"confirmed",disableRetryOnRateLimit:true,
    fetch:(_endpoint,options)=>{
      if (!["getLatestBlockhash","simulateTransaction"].includes(JSON.parse(options.body).method))
        throw new SponsorError("Unexpected simulation request.");
      return fetcher(url,{method:"POST",headers:{"Content-Type":"application/json"},body:options.body,
        cache:"no-store",redirect:"error",credentials:"omit",signal:AbortSignal.timeout(10000)});
    }
  }));

  // A closed vault has no current account. Indexing may lag behind the chain,
  // so check for a previous Post at the finalized commitment independently.
  // A third party cannot block sponsorship with a simple SOL transfer.
  verified.unused = async address => {
    const uncertain = "Two mainnet readers could not confirm this vault’s history. Check again before funding.";
    requireThat(validAddress(address) && read.last?.answered.length >= 2,uncertain);
    const ask = async (url,method,params) => {
      for (let attempt=0;attempt<2;attempt++) {
        try {
          const response = await request(url,{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({id:1,jsonrpc:"2.0",method,params})});
          const json = await response.json();
          if (json.error) throw Error("Mainnet reader unavailable.");
          requireThat(json.result,uncertain);
          return json.result;
        } catch (e) {
          if (attempt || e instanceof SponsorError) throw e;
          await new Promise(resolve=>setTimeout(resolve,750));
        }
      }
    };
    const settled = await Promise.allSettled(read.last.answered.map(async url=>{
      const rows = await ask(url,"getSignaturesForAddress",[address,{limit:100}]);
      requireThat(Array.isArray(rows) && rows.length < 100 && rows.every(row=>
        row && (row.err === null || typeof row.err === "object" || typeof row.err === "string") &&
        typeof row.signature === "string" && row.signature.length <= 88 && M.b58decode(row.signature).length === 64),uncertain);
      const successful = rows.filter(row=>row.err === null).map(row=>row.signature).sort();
      requireThat(successful.length <= 8,uncertain);
      for (const signature of successful) {
        const tx = await ask(url,"getTransaction",[signature,{encoding:"json",maxSupportedTransactionVersion:0}]);
        const msg = tx.transaction?.message, keys = msg?.accountKeys;
        requireThat(tx.meta?.err === null && tx.transaction?.signatures?.[0] === signature &&
          Array.isArray(keys) && Array.isArray(msg.instructions) && msg.instructions.length,uncertain);
        if (msg.addressTableLookups?.length || tx.meta.innerInstructions?.length || !msg.instructions.every(ix=>{
          if (keys[ix.programIdIndex] === "ComputeBudget111111111111111111111111111111") return true;
          if (keys[ix.programIdIndex] !== M.SYSTEM || ix.accounts?.length !== 2 || keys[ix.accounts[1]] !== address ||
              typeof ix.data !== "string" || ix.data.length > 18) return false;
          const data = Buffer.from(M.b58decode(ix.data));
          return data.length === 12 && data.readUInt32LE() === 2;
        }) || !msg.instructions.some(ix=>keys[ix.programIdIndex]===M.SYSTEM)) return null;
      }
      return successful.join(",");
    }));
    const results = settled.filter(r=>r.status==="fulfilled").map(r=>r.value);
    requireThat(!results.includes(null),"This vault has prior mainnet activity. Choose a new statement.");
    requireThat(results.length === settled.length, "Both mainnet readers must return valid vault history. Check your connection and retry. Nothing was sent.");
    requireThat(results.length >= 2 && results.every(x=>x===results[0]),uncertain);
  };
  return verified;
}

const dataAddress = program => M.findProgramAddress([M.key(program)],loader)[0];
function programData(program,account,data) {
  const key = dataAddress(program);
  requireThat(account?.owner === loader && account.executable && account.data.length === 36 &&
    Buffer.from(account.data).readUInt32LE() === 2 && M.b58encode(account.data.slice(4)) === key &&
    data?.owner === loader && !data.executable && data.data.length >= 45 && Buffer.from(data.data).readUInt32LE() === 3 && data.data[12] <= 1,
    "Could not verify the deployed executable.");
  return data.data.subarray(45);
}

export function checkMarket(release,accounts) {
  const [config,market,data,time] = accounts, pin = publicPin(release);
  const c = V.checkConfig(pin,config);
  requireThat(time?.data.length === 40 && time.owner === "Sysvar1111111111111111111111111111111111111", "Mainnet time is unavailable.");
  const now = Number(Buffer.from(time.data).readBigInt64LE(32));
  const bytes = programData(release.market,market,data);
  requireThat(Number.isSafeInteger(now) && now > 0 && Math.abs(now - Date.now()/1000) < 180 &&
    bytes.length >= FIRST.marketBytes && digest(bytes.subarray(0,FIRST.marketBytes)) === FIRST.marketSha256 &&
    !bytes.subarray(FIRST.marketBytes).some(Boolean) &&
    (!data.data[12] || M.b58encode(data.data.slice(13,45)) === M.adminAt(c,now)) &&
    M.checkerAt(c,now) === release.checker && c.canonBump === M.canonBase(release.config,release.market)[1] &&
    c.delay >= 172800 && c.delay <= 2592000,
    "Market code, authority, checker or mainnet time differs from the reviewed release.");
  return {config:c,now};
}

const marketKeys = r => [r.config,r.market,dataAddress(r.market),clock];

export async function sponsorAccounts(release,read,selection) {
  const {statement,vault} = selection;
  const p = statement.programId;
  const accounts = await read([...marketKeys(release),p,vault,...(statement.buildHash ? [dataAddress(p)] : [])]);
  const {config,now} = checkMarket(release,accounts);
  requireThat(config.term === 2592000 && config.grace === 604800 && config.minSol <= MINIMUM,
    "The market terms changed. Refresh before opening a bounty.");
  const [subject,existing,data] = accounts.slice(4);
  requireThat(!existing || existing.owner === M.SYSTEM && !existing.executable && !existing.data.length && existing.lamports >= 0n && existing.lamports <= maxStake,
    "This statement’s vault already exists. Choose another statement.");
  checkSubject(selection,subject,data);
  return {config,now};
}

// Free publication reads the same enrolled checker and optional executable,
// without imposing the account or deposit constraints of a new SOL vault.
export async function proofAccounts(release,read,selection) {
  const keys = marketKeys(release);
  if (selection) {
    const {programId,buildHash} = selection.statement;
    keys.push(programId);
    if (buildHash) keys.push(dataAddress(programId));
  }
  const accounts = await read(keys);
  const chain = checkMarket(release,accounts);
  if (selection) checkSubject(selection,accounts[4],accounts[5]);
  return chain;
}

function checkSubject({pkg,statement},subject,data) {
  const p = statement.programId;
  requireThat(subject?.executable === true, "That address is not an executable mainnet program.");
  if (statement.buildHash) {
    const so = pkg.files.find(f=>f.path==="program.so").data;
    let bytes;
    if (subject.owner === loader) bytes = programData(p,subject,data);
    if (subject.owner === "BPFLoader2111111111111111111111111111111111" || subject.owner === "BPFLoader1111111111111111111111111111111111") bytes = subject.data;
    if (subject.owner === "LoaderV411111111111111111111111111111111111") bytes = subject.data.subarray(48);
    requireThat(so.length > 0 && bytes?.length >= so.length && digest(bytes.subarray(0,so.length)) === statement.buildHash &&
      !bytes.subarray(so.length).some(Boolean), "program.so differs from the deployed program.");
  }
}

export function assertPosting(release,c) {
  requireThat(directoryConfig(release,c) && c.directory.posting_enabled === true, "New bounties are paused. Your work is still here. Check again in a moment.");
}

// Use only fields authenticated by the checker for program and build scope.
export function reviewRecord(release,selection,sponsor,status,chain) {
  requireThat(Array.isArray(status?.signed_by) && status.signed_by.includes(sponsor),
    "The sponsor differs. Sign the upload again.");
  return verifyPreflight(release,selection.statement,status,chain);
}

export function verifyPreflight(release,statement,status,chain) {
  const pf = status?.preflight;
  requireThat(status?.statement_hash === statement.statementHash && (status.build_hash ?? null) === statement.buildHash &&
    /^[0-9a-f]{64}$/.test(status.package_sha256) &&
    typeof pf?.record === "string" && digest(encode(pf.record)) === pf.hash,
    "The statement or preflight record differs.");
  const {ok,record} = V.checkRecord({text:pf.record,signature:pf.signature,kind:"preflight",cluster:release.cluster,
    statementHash:statement.statementHash,onchain:statement,...chain});
  requireThat(ok && record.program === statement.programId, "The checker signature or program reference could not be verified.");
  requireThat(record.result === "ok", "Preflight declined this statement. "+String(record.reason||"Check the Lean source.").slice(0,230));
  requireThat(!statement.buildHash || record.chain_match === "match","The signed record does not confirm this build on mainnet.");
  requireThat(Array.isArray(record.flags) && record.flags.every(f=>typeof f === "string" && !/^(TRIVIAL|REFUTED|CHAIN_DIFFERS|CHAIN_NOT_CHECKED)/.test(f)),
    "The target was flagged as trivial, refuted or unverified. Revise the statement and try again.");
  return record;
}

export function fundingInstructions(release,selection,sponsor,stake) {
  const {statement,vault} = selection;
  requireThat(validAddress(sponsor) && typeof stake === "bigint" && stake >= MINIMUM && stake <= maxStake,
    "Enter at least 0.1 SOL and at most nine decimal places.");
  const post = M.postCanonical({...statement,sponsor});
  requireThat(post.bounty === vault && post.bounty !== release.bounty && statement.kind === M.SOL &&
    statement.config === release.config && statement.market === release.market && statement.envHash === release.envHash,
    "The vault address or market details changed.");
  return [...post.ixs,M.transfer({from:sponsor,to:vault,lamports:stake})];
}

export function uploadHeaders(release,statementHash,sponsor,signature) {
  const message = M.uploadMessage(release.cluster,statementHash);
  requireThat(signature?.length === 64 && ed25519.verify(signature,message,M.key(sponsor)),
    "The wallet did not sign this statement. Check the account and try again.");
  return {"Content-Type":"application/gzip","X-Wallet":sponsor,"X-Signature":M.b58encode(signature)};
}

export async function verifiedRefund(release,read,sponsor,expectedCancel) {
  const v = vaultTerms(release);
  requireThat(v && v.address === release.bounty && v.sponsor === sponsor,"Reconnect the wallet that funded this bounty.");
  const accounts = await read([...marketKeys(release),release.bounty]);
  const {now} = checkMarket(release,accounts);
  const checked = V.checkBounty({market:v.market,config:v.config,address:v.address,account:accounts[4],claim:{
    canonical:true,kind:"sol",sponsor,program_id:v.programId,build_hash:v.buildHash,statement_hash:v.statementHash,
    env_hash:v.envHash,expiry:v.expiry,delay:0,grace:604800
  }});
  const b = checked.onchain;
  requireThat(checked.ok && b.sponsor === sponsor && b.refundOwner === sponsor && !b.vault && b.base >= RENT &&
    [M.OPEN,M.REFUNDING,M.PAID].includes(b.state) && (b.state !== M.OPEN || matchesTerms(v,b)),
    "This vault is closed, already awarded or no longer matches its listing.");
  const cancel = !M.refundDue(b,now);
  requireThat(expectedCancel == null || cancel === expectedCancel,"The refund window changed. Review again.");
  requireThat(!cancel || b.receipts === 0 && b.submissions === 0,
    "This bounty has a submission or contributor. Wait until the refund period if there is no award.");
  const built = await V.refundTx({read:async()=>[accounts[0],accounts[4]],pin:publicPin(release),address:v.address,me:sponsor,cancel,now});
  // RefundSol keeps the base and contributor balances while receipts remain.
  // Once the last receipt settles, a final close returns the remaining rent.
  const closes = b.receipts === 0;
  const amount = closes ? b.lamports : b.lamports - b.contributed - b.base;
  requireThat(amount > 0n && (!closes || b.contributed === 0n && amount >= b.base),
    "No sponsor funds are due now. Check again after contributors settle their receipts.");
  return {ixs:built.ixs,amount,cancel,closes};
}

// Commit to the instruction bytes before opening the wallet. The transaction
// cannot be broadcast after a navigation, a wallet change, or wallet edits.
const budgetProgram=ComputeBudgetProgram.programId.toBase58();
const changedFunding="The wallet changed the bounty instructions, accounts or deposit. Nothing was sent.";
const invalidBudget="The wallet returned unsupported or duplicate Solana fee instructions. Nothing was sent.";
const invalidSigned="The wallet returned an unreadable transaction. Reconnect the wallet and try again. Nothing was sent.";

// Compare resolved accounts and instructions, so recompiling a message may
// reorder static keys, but cannot change a privilege, destination or amount.
// The directory, checker and MCP all require exactly rent, Post and stake
// apart from account-free Compute Budget instructions and checked assertions.
function fundingDetails(m) {
  const keys=m.staticAccountKeys.map(String);
  const name=i=>{
    requireThat(keys[i]!==undefined,changedFunding);
    return keys[i];
  };
  const roles=keys.map((key,i)=>[key,m.isAccountSigner(i),m.isAccountWritable(i)]);
  const calls=[], guards=[], seen=new Set();
  let price=0n, limit;
  for (const ix of m.compiledInstructions) {
    const program=name(ix.programIdIndex);
    if (program===M.LIGHTHOUSE) {
      guards.push([ix.data,ix.accountKeyIndexes.map(name)]);
      continue;
    }
    if (program!==budgetProgram) {
      calls.push([program,ix.accountKeyIndexes.map(name),M.hex(ix.data)]);
      continue;
    }
    const data=Buffer.from(ix.data), tag=data[0];
    requireThat(!ix.accountKeyIndexes.length && !seen.has(tag) && [2,3,4].includes(tag) &&
      data.length===(tag===3 ? 9 : 5),invalidBudget);
    seen.add(tag);
    if (tag===2) {
      limit=data.readUInt32LE(1);
      requireThat(limit>0 && limit<=1400000,invalidBudget);
    }
    if (tag===3) price=data.readBigUInt64LE(1);
    if (tag===4) requireThat(data.readUInt32LE(1)>0 && data.readUInt32LE(1)<=67108864,invalidBudget);
  }
  requireThat(new Set(keys).size===keys.length && calls.length===3,changedFunding);
  const budget=roles.find(([key])=>key===budgetProgram);
  requireThat(budget ? seen.size && !budget[1] && !budget[2] : !seen.size,invalidBudget);
  const light=roles.find(([key])=>key===M.LIGHTHOUSE);
  requireThat(light ? !light[1] && !light[2] && guards.length &&
    guards.every(([data,targets])=>M.fundingAssertion(data,targets,keys[0],calls[0][1][1])) : !guards.length,
    "The wallet added an unsupported Lighthouse instruction. Nothing was sent.");
  const accounts=roles.filter(([key])=>key!==budgetProgram && key!==M.LIGHTHOUSE).sort();
  // Without an explicit CU limit, use the network maximum as a safe upper
  // bound. Prices are micro-lamports per CU. Round up to whole lamports.
  const priority=(price*BigInt(limit??1400000)+999999n)/1000000n;
  return {terms:JSON.stringify([accounts,calls]),priority,upperBound:limit===undefined};
}

function checkFundingSignature(original,bytes,sponsor) {
  try {
    requireThat(bytes.length<=1232,invalidSigned);
    const signed=VersionedTransaction.deserialize(bytes), m=signed.message;
    requireThat(Buffer.from(bytes).equals(Buffer.from(signed.serialize())),invalidSigned);
    requireThat(m.version===0 && !m.addressTableLookups.length,"The wallet changed the transaction format or added a lookup table. Nothing was sent.");
    requireThat(m.header.numRequiredSignatures===1 && m.header.numReadonlySignedAccounts===0 &&
      signed.signatures.length===1 && String(m.staticAccountKeys[0])===sponsor,
      "The wallet changed the fee payer or signer list. Check the connected account. Nothing was sent.");
    requireThat(ed25519.verify(signed.signatures[0],m.serialize(),M.key(sponsor),{zip215:false}),
      "The signature did not verify for the connected wallet. Reconnect the signing account. Nothing was sent.");
    const details=fundingDetails(m);
    requireThat(details.terms===fundingDetails(original.message).terms,changedFunding);
    return {...details,signature:M.b58encode(signed.signatures[0]),
      changed:!Buffer.from(original.message.serialize()).equals(Buffer.from(m.serialize())),
      unsigned:new VersionedTransaction(m)};
  } catch (e) {
    if (e instanceof SponsorError) throw e;
    throw new SponsorError(invalidSigned);
  }
}

export async function sendSponsorTransaction({sponsor,ixs,connection,sign,current,pending,funding=false,reviewPriority,progress=()=>{},simulators=[connection]}) {
  requireThat(current(),"Check the connected wallet and reopen the page.");
  const instructions = ixs.map(ix=>new TransactionInstruction({programId:new PublicKey(ix.programId),
    keys:ix.keys.map(k=>({...k,pubkey:new PublicKey(k.pubkey)})),data:Buffer.from(ix.data)}));
  // Start with zero priority fee. The wallet may suggest a different fee.
  if (funding) instructions.unshift(
    ComputeBudgetProgram.setComputeUnitLimit({units:200000}),
    ComputeBudgetProgram.setComputeUnitPrice({microLamports:0}));
  // Blockhash and simulation have separate transport retry budgets. Keep
  // the packet identical on a simulation retry. Only rebuild for a stale
  // blockhash. Never retry a program rejection, signature or submission.
  requireThat(simulators.length,"No verified Solana connection. Check the vault again.");
  let index=0;
  const prepare = async (stage,call)=>{
    for (let attempt=0; ; attempt++) {
      requireThat(current(),"The page or wallet changed. Review again.");
      try { return await call(simulators[index]); }
      catch(e) {
        if (e instanceof SponsorError) throw e;
        if (attempt >= (simulators.length>1 ? 2 : 1))
          throw new SponsorError("Couldn’t "+stage+". Review again in a moment. Nothing was sent.");
        index=(index+1)%simulators.length;
        progress("Retrying the Solana connection before wallet approval…");
        await new Promise(resolve=>setTimeout(resolve,500));
      }
    }
  };
  let tx;
  for (let round=0;round<2;round++) {
    progress("Getting a current Solana blockhash…");
    const {blockhash}=await prepare("get a current Solana blockhash",rpc=>rpc.getLatestBlockhash("confirmed"));
    const message = new TransactionMessage({payerKey:new PublicKey(sponsor),recentBlockhash:blockhash,instructions}).compileToV0Message();
    tx = new VersionedTransaction(message);
    progress("Simulating the transaction on Solana…");
    const {value}=await prepare("reach the Solana simulation service",
      rpc=>rpc.simulateTransaction(tx,{sigVerify:false,commitment:"confirmed"}));
    if (value?.err === "BlockhashNotFound") {
      requireThat(!round,"Solana could not confirm the latest blockhash. Retry in a moment. Nothing was sent.");
      continue;
    }
    if (!value || value.err !== null) {
      const insufficient = /InsufficientFunds|InsufficientLamports/i.test(JSON.stringify(value?.err));
      throw new SponsorError(insufficient ? "Solana reported insufficient SOL for this transaction and fees. Nothing was sent." :
        "Solana rejected the simulation. Refresh the vault and check its current state. Nothing was sent.");
    }
    break;
  }
  requireThat(current(),"The page or wallet changed. Review again.");
  const expected = tx.serialize();
  progress("Simulation passed. Approve the transaction in your wallet.");
  let signed, signature;
  try { signed = Uint8Array.from(await sign(expected.slice())); }
  catch(e) {
    if (e instanceof SponsorError) throw e;
    throw new SponsorError(e?.code === 4001 || /reject|denied|cancel/i.test(e?.message) ?
      "The wallet declined the signature. Nothing was sent." :
      "The wallet didn’t return a signed transaction. Check the wallet connection and mainnet account. Nothing was sent.");
  }
  if (funding) {
    const result=checkFundingSignature(tx,signed,sponsor);
    signature=result.signature;
    if (result.changed) {
      // Simulate the exact returned message including any refreshed blockhash.
      // Never disclose a usable signature to a simulation endpoint.
      progress("Checking the wallet’s updated transaction on Solana…");
      const {value}=await prepare("recheck the wallet’s updated transaction",
        rpc=>rpc.simulateTransaction(result.unsigned,{sigVerify:false,commitment:"confirmed"}));
      requireThat(value?.err!=="BlockhashNotFound","The wallet’s blockhash is stale. Review the bounty again. Nothing was sent.");
      requireThat(value?.err===null,"Solana rejected the wallet’s updated transaction. Check the network fee and balance. Nothing was sent.");
      requireThat(current(),"The wallet or page changed. Nothing was sent.");
      if (result.priority) {
        requireThat(reviewPriority && await reviewPriority(result.priority,result.upperBound),
          "The priority fee was not approved. Nothing was sent.");
      }
    }
  } else {
    try { signature = verifyWalletResult(expected,signed,sponsor); }
    catch {
      throw new SponsorError("The wallet changed the transaction or returned an invalid signature. Nothing was sent.");
    }
  }
  requireThat(current(),"The wallet or page changed. Nothing was sent.");
  pending(signature);
  const response = await connection.sendRawTransaction(signed,{skipPreflight:false,maxRetries:3});
  requireThat(signature === response, "Check the transaction in the explorer before trying again.");
  return signature;
}
