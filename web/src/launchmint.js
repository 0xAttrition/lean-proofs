// Create a mint, metadata and the whole supply in the creator's associated account.
// Token creation is independent of sale eligibility. A Fair Launch must check
// the actual authority and extension support of the chosen settlement program.
import * as M from './market.js';

export const METAPLEX = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
export const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111';
export const LIMITS = { name: 32, symbol: 10, uri: 200 };
/** Token-2022 mint with the metadata-pointer extension: 165 (the base, padded) + 1 (account type) + 4 + 64. */
export const MINT22_SIZE = 234;

const enc = new TextEncoder();
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const u8 = (v) => Uint8Array.of(Number(v));
const u16 = (v) => Uint8Array.of(Number(v) & 255, Number(v) >> 8);
const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(v), true); return b; };
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const str = (s) => { const b = enc.encode(s); return cat(u32(b.length), b); };
const keyOr0 = (k) => (k ? M.key(k) : new Uint8Array(32));
const optionKey = k => k ? cat(u8(1), M.key(k)) : u8(0);
const ix = (programId, keys, ...data) => ({ programId, keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })), data: cat(...data) });
const disc = (name) => M.sha256(enc.encode(`spl_token_metadata_interface:${name}`)).slice(0, 8);

/** The Metaplex metadata account of `mint`. */
export const metaplexAddress = (mint) => M.findProgramAddress([enc.encode('metadata'), M.key(METAPLEX), M.key(mint)], METAPLEX)[0];
/** Bytes of the Token-2022 token-metadata entry for these strings (its TLV header included). */
export const metadataSize = (name, symbol, uri) => 4 + 32 + 32 + 4 * 4 + enc.encode(name).length + enc.encode(symbol).length + enc.encode(uri).length;

/** What is wrong with these settings, as the wizard shows it (empty: none). `supply` in base units. */
export function extensionProblems(extensions, program = '2022') {
  const only = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k => keys.includes(k));
  const keys = ['freezeAuthority', 'permanentDelegate', 'transferHook', 'transferHookAuthority'];
  if (!only(extensions, [...keys, 'transferFee'])) return ['Invalid mint extensions.'];
  const errors = [];
  const address = (key, value) => {
    if (value != null && (!M.isKey(value) || value === M.SYSTEM)) errors.push('Use a nonzero address for ' + key + '.');
  };
  for (const k of keys) address(k, extensions[k]);
  const f = extensions.transferFee;
  if (program !== '2022' && [extensions.permanentDelegate, extensions.transferHook, extensions.transferHookAuthority, f].some(x => x != null))
    errors.push('Permanent delegate, transfer fee and transfer hook require Token-2022.');
  if (extensions.transferHook === M.TOKEN_2022) errors.push('A hook cannot call Token-2022 itself.');
  if (f != null) {
    if (!only(f, ['authority', 'withdrawAuthority', 'bps', 'maxFee'])) return [...errors, 'Unknown transfer fee settings.'];
    address('transfer fee authority', f.authority);
    address('withdraw authority', f.withdrawAuthority);
    if (!Number.isInteger(f.bps) || f.bps < 0 || f.bps > 10000) errors.push('Use 0 to 10,000 basis points for the transfer fee.');
    if (typeof f.maxFee !== 'bigint' || f.maxFee < 0n || f.maxFee >= 2n ** 64n) errors.push('Use a u64 maximum transfer fee in token base units.');
  }
  return errors;
}

export function problems({ program, name, symbol, uri = '', decimals, supply, extensions = {} }) {
  const P = [];
  if (program !== 'spl' && program !== '2022') P.push('Choose SPL Token or Token-2022.');
  if (!name?.trim()) P.push('Give the token a name.');
  if (!symbol?.trim()) P.push('Give the token a symbol.');
  for (const [k, v] of [['name', name || ''], ['symbol', symbol || ''], ['uri', uri || '']]) if (enc.encode(v).length > LIMITS[k]) P.push(`The ${k === 'uri' ? 'metadata URI' : k} is at most ${LIMITS[k]} bytes.`);
  if (uri && !/^(https|ipfs|ar):\/\/\S+$/.test(uri)) P.push('The metadata URI starts with https://, ipfs:// or ar://.');
  if (!(Number.isInteger(decimals) && decimals >= 0 && decimals <= 9)) P.push('Decimals are 0 to 9.');
  if (!(typeof supply === 'bigint' && supply > 0n && supply < 2n ** 64n)) P.push('The supply is above 0 and fits the token program (under 2^64 base units).');
  return P.concat(extensionProblems(extensions, program));
}

/** The instructions that make the token: { ixs, mint, ata, metadata, lamports } (`lamports`: the rent the accounts
 * take, Metaplex's own fee not counted). `mint`: a fresh keypair's address (it signs). `lock`: the name, symbol and
 * URI can never change (Token-2022: no update authority, no pointer authority; Metaplex: not mutable). */
export function createToken({ launcher, mint, program, name, symbol, uri = '', decimals, supply, lock = true, extensions = {} }) {
  const P = problems({ program, name, symbol, uri, decimals, supply, extensions });
  if (P.length) throw new Error(P.join(' '));
  name = name.trim(); symbol = symbol.trim();
  const tp = program === '2022' ? M.TOKEN_2022 : M.TOKEN, ata = M.ataAddress(launcher, mint, tp);
  const initMint = ix(tp, [[mint, false, true]], u8(20), u8(decimals), M.key(launcher), optionKey(extensions.freezeAuthority));
  const mintTo = ix(tp, [[mint, false, true], [ata, false, true], [launcher, true, false]], u8(7), u64(supply));
  const ataIx = M.createAta({ payer: launcher, owner: launcher, mint, tokenProgram: tp });
  if (program === '2022') {
    const { permanentDelegate, transferHook, transferHookAuthority, transferFee } = extensions;
    // Token-2022 TLVs include four header bytes each. The ATA already
    // includes ImmutableOwner and gains a withheld amount and/or hook flag.
    const hasHook = !!(transferHook || transferHookAuthority);
    const mintSize = MINT22_SIZE + (permanentDelegate ? 36 : 0) + (hasHook ? 68 : 0) + (transferFee ? 112 : 0);
    const ataSize = 170 + (hasHook ? 5 : 0) + (transferFee ? 12 : 0);
    const finalSize = mintSize + metadataSize(name, symbol, uri);
    const lamports = M.rent(finalSize === 355 ? finalSize + 2 : finalSize); // Token-2022 reserves 355 for multisigs
    const init = (...data) => ix(tp, [[mint, false, true]], ...data);
    const ixs = [
      M.createAccount({ from: launcher, to: mint, space: mintSize, owner: tp, lamports }),
      ix(tp, [[mint, false, true]], u8(39), u8(0), keyOr0(lock ? null : launcher), M.key(mint)), // MetadataPointer: Initialize (the mint itself)
      ...(permanentDelegate ? [init(u8(35), M.key(permanentDelegate))] : []),
      ...(hasHook ? [init(u8(36), u8(0), keyOr0(transferHookAuthority), keyOr0(transferHook))] : []),
      ...(transferFee ? [init(u8(26), u8(0), optionKey(transferFee.authority), optionKey(transferFee.withdrawAuthority),
        u16(transferFee.bps), u64(transferFee.maxFee))] : []),
      initMint,
      ix(tp, [[mint, false, true], [launcher, false, false], [mint, false, false], [launcher, true, false]], disc('initialize_account'), str(name), str(symbol), str(uri)),
      ...(lock ? [ix(tp, [[mint, false, true], [launcher, true, false]], disc('update_the_authority'), new Uint8Array(32))] : []),
      ataIx, mintTo];
    return { ixs, mint, ata, metadata: mint, lamports: lamports + M.rent(ataSize) };
  }
  const metadata = metaplexAddress(mint), lamports = M.rent(82);
  const meta = ix(METAPLEX, [[metadata, false, true], [mint, false, false], [launcher, true, false], [launcher, true, true], [launcher, true, false], [M.SYSTEM, false, false], [RENT_SYSVAR, false, false]],
    u8(33), str(name), str(symbol), str(uri), u16(0), u8(0), u8(0), u8(0), u8(lock ? 0 : 1), u8(0)); // CreateMetadataAccountV3: no creators, collection, uses or collection details
  return { ixs: [M.createAccount({ from: launcher, to: mint, space: 82, owner: tp, lamports }), initMint, meta, ataIx, mintTo], mint, ata, metadata, lamports: lamports + M.rent(165) + M.rent(679) };
}

/** A Metaplex metadata account's name and symbol, if it is Metaplex's and of this mint; null otherwise. */
export function metaplexName(acc, mint) {
  if (!acc || acc.owner !== METAPLEX) return null;
  const d = Uint8Array.from(acc.data || []);
  if (d.length < 69 + 8 || d[0] !== 4 || M.b58encode(d.slice(33, 65)) !== mint) return null;
  const v = new DataView(d.buffer), get = (o) => { const n = v.getUint32(o, true); if (n > 200 || o + 4 + n > d.length) throw 0; return [new TextDecoder().decode(d.slice(o + 4, o + 4 + n)).replace(/\0+$/, '').trim(), o + 4 + n]; };
  try {
    const [name, o] = get(65), [symbol, p] = get(o);
    const uri = p + 4 <= d.length ? get(p)[0] : '';
    return name || symbol || uri ? { name: name.slice(0, 64), symbol: symbol.slice(0, 16), metaplex: true, ...(uri ? { uri } : {}) } : null;
  } catch { return null; }
}

/** Names for launches read without one in their mint (`r.name` null): their Metaplex accounts, in one read. */
export async function addMetaplexNames(read, rs) {
  const need = rs.filter((r) => !r.name && r.l?.mint);
  if (!need.length) return;
  for (let i = 0; i < need.length; i += 100) {
    const batch = need.slice(i, i + 100);
    const accs = await read(batch.map((r) => metaplexAddress(r.l.mint))).catch(() => []);
    batch.forEach((r, j) => { r.name = metaplexName(accs[j], r.l.mint); });
  }
}
