// Pure, shared by the site and the agent. Amounts are integer token base units.
function check(ok, message = "Malformed token mint or extension.") {
  if (!ok) throw Error(message);
}
function address(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n, leading = 0, text = "";
  for (const b of bytes) {
    if (n === 0n && !b) leading++;
    n = (n << 8n) | BigInt(b);
  }
  while (n) { text = alphabet[Number(n % 58n)] + text; n /= 58n; }
  return "1".repeat(leading) + text;
}
export function inspectCreatorMint(bytes) {
  check(bytes instanceof Uint8Array && (bytes.length === 82 || (bytes.length >= 166 && bytes[165] === 1)));
  const v = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16 = i => v.getUint16(i,true), u32 = i => v.getUint32(i,true), u64 = i => v.getBigUint64(i,true);
  const key = i => address(bytes.subarray(i,i+32));
  const opt = i => bytes.subarray(i,i+32).some(Boolean) ? key(i) : null;
  check(u32(0)<=1 && u32(46)<=1 && bytes[45]===1);
  const mint = { mintAuthority:u32(0) ? key(4) : null, freezeAuthority:u32(46) ? key(50) : null,
    supply:u64(36), decimals:bytes[44], permanentDelegate:null, transferHook:null,
    transferHookAuthority:null, transferFee:null, extensions:[] };
  const rate = i => ({epoch:u64(i),maxFee:u64(i+8),bps:u16(i+16)});
  let i = 166;
  while (i < bytes.length) {
    if (!bytes[i] && !bytes[i+1]) { check(!bytes.subarray(i).some(Boolean)); break; }
    check(i+4 <= bytes.length);
    const t=u16(i), len=u16(i+2);
    i+=4;
    check(i+len <= bytes.length && !mint.extensions.includes(t));
    mint.extensions.push(t);
    if (t===1) {
      check(len===108);
      mint.transferFee={authority:opt(i),withdrawAuthority:opt(i+32),older:rate(i+72),newer:rate(i+90)};
      check(mint.transferFee.older.bps<=10000 && mint.transferFee.newer.bps<=10000);
    } else if (t===12) {
      check(len===32);
      mint.permanentDelegate=opt(i);
    } else if (t===14) {
      check(len===64);
      mint.transferHookAuthority=opt(i);
      mint.transferHook=opt(i+32);
    }
    i+=len;
  }
  return mint;
}

const maxU64 = (1n << 64n)-1n;
export function netAmount(gross,transferFee,epoch) {
  check(typeof gross==="bigint" && gross>=0n && gross<=maxU64,"Invalid transfer amount.");
  if (!transferFee) return gross;
  let fee=transferFee;
  if (transferFee.newer) {
    check(epoch!=null && BigInt(epoch)>=0n,"Current epoch required to calculate transfer tax.");
    fee=BigInt(epoch)>=BigInt(transferFee.newer.epoch) ? transferFee.newer : transferFee.older;
  }
  const {bps,maxFee}=fee;
  check(Number.isInteger(bps) && bps>=0 && bps<=10000 && typeof maxFee==="bigint" &&
    maxFee>=0n && maxFee<=maxU64, "Invalid transfer tax.");
  const tax=(gross*BigInt(bps)+9999n)/10000n;
  return gross-(tax<maxFee ? tax : maxFee);
}
