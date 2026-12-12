//! The Lean Proof Market's two programs in LiteSVM: Agave's runtime, with the real SPL Token (p-token), Token-2022
//! and associated token account programs, and the Lean AMM's mainnet build (tests/programs/lean_amm.so, sha256
//! c4f6e7e8…) for the buyback. Every instruction and failure path of DESIGN.md §7.5 is tried; amounts are compared
//! with the formulas worked out here, and lamports are counted before and after.
//!
//!     cargo run --release --manifest-path tests/Cargo.toml [FIXTURES=web/src/market-fixtures.json]

mod vaults;
mod redteam;
mod rt2;
mod rt2b;
mod rt3;
#[cfg(test)]
mod instant;

use {
    litesvm::LiteSVM,
    sha2::{Digest, Sha256},
    solana_account::Account,
    solana_address::{address, Address},
    solana_clock::Clock,
    solana_instruction::{account_meta::AccountMeta, Instruction},
    solana_keypair::Keypair,
    solana_message::Message,
    solana_signer::Signer,
    solana_transaction::Transaction,
};

const TOKEN: Address = address!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: Address = address!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA: Address = address!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM: Address = address!("11111111111111111111111111111111");
const NATIVE_MINT: Address = address!("So11111111111111111111111111111111111111112");
const DAY: u64 = 86_400;
const T0: u64 = 1_765_000_000;
const SOL: u64 = 1_000_000_000;

fn rent(len: usize) -> u64 { (128 + len as u64) * 6960 }
fn meta(k: Address, signer: bool, writable: bool) -> AccountMeta {
    if writable { AccountMeta::new(k, signer) } else { AccountMeta::new_readonly(k, signer) }
}
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts { h.update(p); }
    h.finalize().into()
}

// ---------------------------------------------------------------- the chain

struct Chain {
    svm: LiteSVM,
    payer: Keypair,
    market: Address,
    treasury: Address,
    amm: Address,
    stub: Address,
    fx: Vec<String>,
}

impl Chain {
    fn new(market: &[u8], treasury: &[u8], amm: &[u8], stub: &[u8]) -> Chain {
        let mut svm = LiteSVM::new();
        // MAINNET_ELF=dir replaces LiteSVM's bundled token programs with the ones read from mainnet
        // (farm/tests/fixtures/mainnet/token2022.so and ptoken.so)
        if let Ok(dir) = std::env::var("MAINNET_ELF") {
            for (id, file) in [(TOKEN_2022, "token2022.so"), (TOKEN, "ptoken.so")] {
                let elf = std::fs::read(std::path::Path::new(&dir).join(file)).expect("mainnet elf");
                svm.add_program(id, &elf).expect("mainnet token program does not load");
            }
        }
        let payer = Keypair::new();
        let (m, t, a, s) = (Address::new_unique(), Address::new_unique(), Address::new_unique(), Address::new_unique());
        svm.add_program(m, market).expect("market.so does not load");
        svm.add_program(t, treasury).expect("treasury.so does not load");
        svm.add_program(a, amm).expect("lean_amm.so does not load");
        svm.add_program(s, stub).expect("amm_stub.so does not load");
        svm.set_account(payer.pubkey(), Account { lamports: 1_000_000 * SOL, owner: SYSTEM, ..Default::default() }).unwrap();
        // the native mint (LiteSVM has none): 9 decimals, initialized, no authority
        let mut d = vec![0u8; 82];
        d[44] = 9;
        d[45] = 1;
        svm.set_account(NATIVE_MINT, Account { lamports: rent(82), data: d, owner: TOKEN, ..Default::default() }).unwrap();
        let mut c = Chain { svm, payer, market: m, treasury: t, amm: a, stub: s, fx: vec![] };
        c.set_now(T0);
        c
    }

    fn now(&self) -> u64 { self.svm.get_sysvar::<Clock>().unix_timestamp as u64 }
    fn set_now(&mut self, t: u64) {
        let mut clock = self.svm.get_sysvar::<Clock>();
        clock.unix_timestamp = t as i64;
        self.svm.set_sysvar(&clock);
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<Vec<String>, String> {
        self.svm.expire_blockhash();
        let msg = Message::new(ixs, Some(&self.payer.pubkey()));
        let mut all: Vec<&Keypair> = vec![&self.payer];
        all.extend_from_slice(signers);
        let tx = Transaction::new(&all, msg, self.svm.latest_blockhash());
        match self.svm.send_transaction(tx) {
            Ok(m) => Ok(m.logs),
            Err(e) => Err(if std::env::var("LOGS").is_ok() { format!("{:?} {:?}", e.err, e.meta.logs) } else { format!("{:?}", e.err) }),
        }
    }

    fn account(&self, a: &Address) -> Account { self.svm.get_account(a).unwrap_or_default() }
    fn data(&self, a: &Address) -> Vec<u8> { self.account(a).data }
    fn lamports(&self, a: &Address) -> u64 { self.account(a).lamports }
    fn u64_at(&self, a: &Address, o: usize) -> u64 { u64::from_le_bytes(self.data(a)[o..o + 8].try_into().unwrap()) }
    fn u32_at(&self, a: &Address, o: usize) -> u32 { u32::from_le_bytes(self.data(a)[o..o + 4].try_into().unwrap()) }
    fn key_at(&self, a: &Address, o: usize) -> Address { Address::try_from(&self.data(a)[o..o + 32]).unwrap() }
    fn balance(&self, a: &Address) -> u64 { self.u64_at(a, 64) }
    /// Adds lamports to an account (a test's faucet).
    fn fund(&mut self, a: &Address, lamports: u64) {
        let mut acc = self.svm.get_account(a).unwrap_or(Account { owner: SYSTEM, ..Default::default() });
        acc.lamports += lamports;
        self.svm.set_account(*a, acc).unwrap();
    }
    fn wallet(&mut self) -> Keypair { let k = Keypair::new(); self.fund(&k.pubkey(), 10 * SOL); k }

    /// An account image for the fixtures file.
    fn record_account(&mut self, name: &str, a: &Address) {
        let acc = self.account(a);
        self.fx.push(format!(
            "{{\"kind\":\"account\",\"name\":\"{name}\",\"address\":\"{a}\",\"owner\":\"{}\",\"lamports\":{},\"data\":\"{}\"}}",
            acc.owner, acc.lamports, hex(&acc.data)));
    }
    /// An instruction for the fixtures file, with the parameters it was built from.
    fn record_ix(&mut self, name: &str, ix: &Instruction, params: &str) {
        let accs: Vec<String> = ix.accounts.iter().map(|m| format!("[\"{}\",{},{}]", m.pubkey, m.is_signer, m.is_writable)).collect();
        self.fx.push(format!(
            "{{\"kind\":\"ix\",\"name\":\"{name}\",\"programId\":\"{}\",\"accounts\":[{}],\"data\":\"{}\",\"params\":{params}}}",
            ix.program_id, accs.join(","), hex(&ix.data)));
    }

    // ------------------------------------------------ tokens

    fn create_account(&self, from: &Address, to: &Address, len: usize, owner: &Address) -> Instruction {
        let mut d = vec![0u8; 4];
        d.extend_from_slice(&rent(len).to_le_bytes());
        d.extend_from_slice(&(len as u64).to_le_bytes());
        d.extend_from_slice(owner.as_ref());
        Instruction { program_id: SYSTEM, accounts: vec![meta(*from, true, true), meta(*to, true, true)], data: d }
    }
    fn transfer(&self, from: &Address, to: &Address, lamports: u64) -> Instruction {
        let mut d = vec![2u8, 0, 0, 0];
        d.extend_from_slice(&lamports.to_le_bytes());
        Instruction { program_id: SYSTEM, accounts: vec![meta(*from, true, true), meta(*to, false, true)], data: d }
    }
    fn ata_address(prog: &Address, mint: &Address, owner: &Address) -> Address {
        Address::find_program_address(&[owner.as_ref(), prog.as_ref(), mint.as_ref()], &ATA).0
    }
    fn create_ata(&self, prog: &Address, mint: &Address, owner: &Address) -> Instruction {
        Instruction {
            program_id: ATA,
            accounts: vec![meta(self.payer.pubkey(), true, true), meta(Self::ata_address(prog, mint, owner), false, true),
                meta(*owner, false, false), meta(*mint, false, false), meta(SYSTEM, false, false), meta(*prog, false, false)],
            data: vec![1],
        }
    }
    fn ata(&mut self, prog: &Address, mint: &Address, owner: &Address) -> Address {
        let ix = self.create_ata(prog, mint, owner);
        self.send(&[ix], &[]).expect("the associated token account is not made");
        Self::ata_address(prog, mint, owner)
    }
    fn transfer_checked(&self, prog: &Address, src: &Address, mint: &Address, dst: &Address, owner: &Address, amount: u64, dec: u8) -> Instruction {
        let mut d = vec![12u8];
        d.extend_from_slice(&amount.to_le_bytes());
        d.push(dec);
        Instruction { program_id: *prog, accounts: vec![meta(*src, false, true), meta(*mint, false, false), meta(*dst, false, true), meta(*owner, true, false)], data: d }
    }
    fn mint_to(&mut self, prog: &Address, mint: &Address, to: &Address, amount: u64) {
        let mut d = vec![7u8];
        d.extend_from_slice(&amount.to_le_bytes());
        let ix = Instruction { program_id: *prog, accounts: vec![meta(*mint, false, true), meta(*to, false, true), meta(self.payer.pubkey(), true, false)], data: d };
        self.send(&[ix], &[]).expect("tokens are not minted");
    }
    /// A plain mint (no extensions) of `prog`, authority the payer.
    fn mint(&mut self, prog: &Address, decimals: u8, authority: &Address) -> Address {
        let mint = Address::new_unique();
        self.svm.set_account(mint, Account { lamports: SOL, data: vec![0; 82], owner: *prog, ..Default::default() }).unwrap();
        let mut d = vec![20u8, decimals];
        d.extend_from_slice(authority.as_ref());
        d.push(0);
        self.send(&[Instruction { program_id: *prog, accounts: vec![meta(mint, false, true)], data: d }], &[]).expect("the mint is not made");
        mint
    }
    /// Test $LEAN: a Token-2022 mint with 6 decimals, no freeze authority, and the metadata pointer and token
    /// metadata extensions, as mainnet's B2HU7…o111 (here the payer keeps the mint authority, for minting).
    fn lean_mint(&mut self) -> Address {
        let mint = Address::new_unique();
        self.svm.set_account(mint, Account { lamports: SOL, data: vec![0; 234], owner: TOKEN_2022, ..Default::default() }).unwrap();
        let mut ptr = vec![39u8, 0];
        ptr.extend_from_slice(&[0; 32]);
        ptr.extend_from_slice(mint.as_ref());
        let mut init = vec![20u8, 6];
        init.extend_from_slice(self.payer.pubkey().as_ref());
        init.push(0);
        let mut md = vec![210u8, 225, 30, 162, 88, 184, 77, 141];
        for s in ["Lean Client (test)", "LEAN", "https://leanclient.app/lean.json"] {
            md.extend_from_slice(&(s.len() as u32).to_le_bytes());
            md.extend_from_slice(s.as_bytes());
        }
        let p = self.payer.pubkey();
        let ixs = [
            Instruction { program_id: TOKEN_2022, accounts: vec![meta(mint, false, true)], data: ptr },
            Instruction { program_id: TOKEN_2022, accounts: vec![meta(mint, false, true)], data: init },
            Instruction { program_id: TOKEN_2022, accounts: vec![meta(mint, false, true), meta(p, false, false), meta(mint, false, false), meta(p, true, false)], data: md },
        ];
        self.send(&ixs, &[]).expect("the $LEAN mint is not made");
        mint
    }
}

/// The Token-2022 extension types of a mint (its TLV entries from byte 166).
fn extensions(d: &[u8]) -> Vec<u16> {
    let mut out = vec![];
    let mut o = 166;
    while o + 4 <= d.len() {
        let t = u16::from_le_bytes([d[o], d[o + 1]]);
        if t == 0 { break; }
        out.push(t);
        o += 4 + u16::from_le_bytes([d[o + 2], d[o + 3]]) as usize;
    }
    out
}

// ---------------------------------------------------------------- the market's instructions

fn init_config_ix(c: &Chain, admin: &Address, config: &Address, checker: &Address, fee_vault: &Address, mint: &Address, delay: u64, grace: u64) -> Instruction {
    let mut d = vec![0u8];
    d.extend_from_slice(&delay.to_le_bytes());
    d.extend_from_slice(&grace.to_le_bytes());
    for v in [MIN_SOL, MIN_LEAN, TERM] { d.extend_from_slice(&v.to_le_bytes()); }
    let (base, bump) = canon_base(c, config);
    d.push(bump);
    Instruction { program_id: c.market, accounts: vec![meta(*admin, true, false), meta(*config, true, true), meta(*checker, false, false), meta(*fee_vault, false, true), meta(*mint, false, false),
        meta(base, false, true), meta(SYSTEM, false, false)], data: d }
}
/// The base of a config's canonical bounty addresses: the address of the seeds ["cbs1", config], and its bump.
fn canon_base(c: &Chain, config: &Address) -> (Address, u8) { Address::find_program_address(&[b"cbs1", config.as_ref()], &c.market) }
fn set_config_ix(c: &Chain, admin: &Address, config: &Address, new_admin: &Address, checker: &Address, fee_vault: &Address, delay: u64, grace: u64) -> Instruction {
    let mut d = vec![1u8];
    d.extend_from_slice(&delay.to_le_bytes());
    d.extend_from_slice(&grace.to_le_bytes());
    for v in [MIN_SOL, MIN_LEAN, TERM] { d.extend_from_slice(&v.to_le_bytes()); }
    Instruction { program_id: c.market, accounts: vec![meta(*admin, true, false), meta(*config, false, true), meta(*new_admin, false, false), meta(*checker, false, false), meta(*fee_vault, false, true)], data: d }
}
/// The config's least contribution in lamports and in $LEAN units, and a canonical bounty's term.
const MIN_SOL: u64 = 10_000_000;
const MIN_LEAN: u64 = 1_000_000;
const TERM: u64 = 90 * DAY;
const CONFIG: usize = 296;
const BOUNTY: usize = 464;
const RECEIPT: usize = 80;
const HASHES: [[u8; 32]; 4] = [[0x11; 32], [0x22; 32], [0x33; 32], [0x44; 32]];
fn post_data(kind: u8, bump: u8, expiry: u64) -> Vec<u8> { post_data_of(kind, bump, expiry, &HASHES, 0) }
fn post_data_of(kind: u8, bump: u8, expiry: u64, hashes: &[[u8; 32]; 4], bounty_bump: u8) -> Vec<u8> {
    let mut d = vec![2u8, kind, bump];
    d.extend_from_slice(&expiry.to_le_bytes());
    for h in hashes { d.extend_from_slice(h); }
    let _ = bounty_bump; // (a canonical address has no bump)
    d
}
fn post_sol_ix(c: &Chain, sponsor: &Address, bounty: &Address, config: &Address, expiry: u64) -> Instruction {
    Instruction { program_id: c.market, accounts: vec![meta(*sponsor, true, false), meta(*bounty, true, true), meta(*config, false, false), meta(SYSTEM, false, false), meta(canon_base(c, config).0, false, false)], data: post_data(0, 0, expiry) }
}
fn post_lean_ix(c: &Chain, sponsor: &Address, bounty: &Address, config: &Address, expiry: u64, refund_owner: &Address, vault: &Address, vault_auth: &Address, bump: u8) -> Instruction {
    Instruction {
        program_id: c.market,
        accounts: vec![meta(*sponsor, true, false), meta(*bounty, true, true), meta(*config, false, false), meta(SYSTEM, false, false), meta(canon_base(c, config).0, false, false),
            meta(*refund_owner, false, false), meta(*vault, false, false), meta(*vault_auth, false, true)],
        data: post_data(1, bump, expiry),
    }
}
fn commitment(bounty: &Address, payee: &Address, archive: &[u8]) -> [u8; 32] {
    sha(&[b"lpm-commit-v1", bounty.as_ref(), payee.as_ref(), &sha(&[archive])])
}
fn submit_ix(c: &Chain, prover: &Address, bounty: &Address, payee: &Address, commit: &[u8; 32]) -> Instruction {
    let mut d = vec![3u8];
    d.extend_from_slice(commit);
    Instruction { program_id: c.market, accounts: vec![meta(*prover, true, false), meta(*bounty, false, true), meta(*payee, false, true)], data: d }
}
fn award_ix(c: &Chain, checker: &Address, config: &Address, bounty: &Address, payee: &Address, index: u32, commit: &[u8; 32], verdict: &[u8; 32]) -> Instruction {
    let mut d = vec![4u8];
    d.extend_from_slice(&index.to_le_bytes());
    d.extend_from_slice(commit);
    d.extend_from_slice(verdict);
    Instruction { program_id: c.market, accounts: vec![meta(*checker, true, false), meta(*config, false, false), meta(*bounty, false, true), meta(*payee, false, true)], data: d }
}
fn veto_ix(c: &Chain, admin: &Address, config: &Address, bounty: &Address) -> Instruction {
    Instruction { program_id: c.market, accounts: vec![meta(*admin, true, false), meta(*config, false, false), meta(*bounty, false, true)], data: vec![5] }
}
fn release_sol_ix(c: &Chain, bounty: &Address, winner: &Address, fee_vault: &Address, sponsor: &Address) -> Instruction {
    Instruction { program_id: c.market, accounts: vec![meta(*bounty, false, true), meta(*winner, false, true), meta(*fee_vault, false, true), meta(*sponsor, false, true)], data: vec![6] }
}
fn release_lean_ix(c: &Chain, b: &Bounty, winner: &Address, mint: &Address) -> Instruction {
    Instruction {
        program_id: c.market,
        accounts: vec![meta(b.key, false, true), meta(*winner, false, true), meta(b.sponsor.pubkey(), false, true), meta(b.vault, false, true),
            meta(b.vault_auth, false, false), meta(*mint, false, false), meta(TOKEN_2022, false, false)],
        data: vec![6],
    }
}
fn refund_sol_ix(c: &Chain, bounty: &Address, sponsor: &Address, signs: bool) -> Instruction {
    Instruction { program_id: c.market, accounts: vec![meta(*bounty, false, true), meta(*sponsor, signs, true)], data: vec![7] }
}
fn refund_lean_ix(c: &Chain, b: &Bounty, mint: &Address, signs: bool) -> Instruction {
    Instruction {
        program_id: c.market,
        accounts: vec![meta(b.key, false, true), meta(b.sponsor.pubkey(), signs, true), meta(b.refund_to, false, true), meta(b.vault, false, true),
            meta(b.vault_auth, false, false), meta(*mint, false, false), meta(TOKEN_2022, false, false)],
        data: vec![7],
    }
}

// ---------------------------------------------------------------- a market and its bounties

struct Market {
    admin: Keypair,
    checker: Keypair,
    config: Address,
    fee_vault: Address,
    mint: Address,
}

struct Bounty {
    key: Address,
    sponsor: Keypair,
    vault: Address,
    vault_auth: Address,
    bump: u8,
    /// A $LEAN account the sponsor's refund is sent to, and the key that owns it (the bounty's `refund_owner`).
    refund_to: Address,
    refund_owner: Address,
}

const DELAY: u64 = 2 * DAY;
const GRACE: u64 = 7 * DAY;

/// A config made as the app makes it: System createAccount and InitConfig in one transaction.
fn make_config(c: &mut Chain, admin: &Keypair, checker: &Address, fee_vault: &Address, mint: &Address) -> Result<Keypair, String> {
    let config = Keypair::new();
    let create = c.create_account(&c.payer.pubkey(), &config.pubkey(), CONFIG, &c.market);
    let init = init_config_ix(c, &admin.pubkey(), &config.pubkey(), checker, fee_vault, mint, DELAY, GRACE);
    c.send(&[create, init], &[admin, &config]).map(|_| config)
}

fn market(c: &mut Chain, fee_vault: Option<Address>) -> Market {
    let admin = c.wallet();
    let checker = c.wallet();
    let mint = c.lean_mint();
    let fee_vault = fee_vault.unwrap_or_else(|| { let k = Address::new_unique(); c.fund(&k, SOL); k });
    let config = make_config(c, &admin, &checker.pubkey(), &fee_vault, &mint).expect("the config is not made").pubkey();
    Market { admin, checker, config, fee_vault, mint }
}

/// A SOL bounty posted as the app posts it: createAccount, Post, and the reward's transfer, in one transaction.
fn post_sol(c: &mut Chain, m: &Market, sponsor: Keypair, expiry: u64, reward: u64) -> Result<Bounty, String> {
    let bounty = Keypair::new();
    let s = sponsor.pubkey();
    let ixs = [c.create_account(&s, &bounty.pubkey(), BOUNTY, &c.market), post_sol_ix(c, &s, &bounty.pubkey(), &m.config, expiry),
        c.transfer(&s, &bounty.pubkey(), reward)];
    c.send(&ixs, &[&sponsor, &bounty])?;
    Ok(Bounty { key: bounty.pubkey(), sponsor, vault: Address::default(), vault_auth: Address::default(), bump: 0, refund_to: s, refund_owner: s })
}

/// A $LEAN bounty: createAccount, the vault (the associated token account of the bounty's PDA), Post, and the
/// reward's transferChecked from the sponsor's $LEAN account (made and filled first), in one transaction.
fn post_lean(c: &mut Chain, m: &Market, sponsor: Keypair, refund: Option<(Address, Address)>, expiry: u64, reward: u64) -> Result<Bounty, String> {
    let s = sponsor.pubkey();
    let src = c.ata(&TOKEN_2022, &m.mint, &s);
    c.mint_to(&TOKEN_2022, &m.mint, &src, reward);
    let (refund_owner, refund_to) = refund.unwrap_or((s, src));
    let bounty = Keypair::new();
    let (vault_auth, bump) = Address::find_program_address(&[b"vlt1", bounty.pubkey().as_ref()], &c.market);
    let vault = Chain::ata_address(&TOKEN_2022, &m.mint, &vault_auth);
    let ixs = [c.create_account(&s, &bounty.pubkey(), BOUNTY, &c.market), c.create_ata(&TOKEN_2022, &m.mint, &vault_auth),
        post_lean_ix(c, &s, &bounty.pubkey(), &m.config, expiry, &refund_owner, &vault, &vault_auth, bump),
        c.transfer_checked(&TOKEN_2022, &src, &m.mint, &vault, &s, reward, 6)];
    c.send(&ixs, &[&sponsor, &bounty])?;
    Ok(Bounty { key: bounty.pubkey(), sponsor, vault, vault_auth, bump, refund_to, refund_owner })
}

fn submit(c: &mut Chain, b: &Bounty, prover: &Keypair, payee: &Address) -> Result<Vec<String>, String> {
    let ix = submit_ix(c, &prover.pubkey(), &b.key, payee, &commitment(&b.key, payee, b"archive"));
    c.send(&[ix], &[prover])
}
fn award(c: &mut Chain, m: &Market, b: &Bounty, payee: &Address, index: u32) -> Result<Vec<String>, String> {
    let ix = award_ix(c, &m.checker.pubkey(), &m.config, &b.key, payee, index, &commitment(&b.key, payee, b"archive"), &[0x77; 32]);
    c.send(&[ix], &[&m.checker])
}

// ---------------------------------------------------------------- the report

struct Report { passed: u32, failed: u32 }

impl Report {
    fn check(&mut self, what: &str, ok: bool, detail: String) {
        if ok { self.passed += 1 } else { self.failed += 1 }
        println!("{}  {what}{}", if ok { "ok  " } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") });
    }
    fn ok(&mut self, what: &str, res: Result<Vec<String>, String>) -> bool {
        let ok = res.is_ok();
        self.check(what, ok, if let Err(e) = res { e } else { String::new() });
        ok
    }
    /// Refused, with an error whose text contains `want`.
    fn refused(&mut self, what: &str, res: Result<Vec<String>, String>, want: &str) {
        match res {
            Ok(_) => self.check(what, false, "it went through".into()),
            Err(e) => self.check(what, e.contains(want), format!("refused: {e}")),
        }
    }
}

fn custom(n: u32) -> String { format!("Custom({n})") }

// ---------------------------------------------------------------- config

fn config_tests(r: &mut Report, c: &mut Chain) {
    let admin = c.wallet();
    let checker = c.wallet();
    let mint = c.lean_mint();
    let d = c.data(&mint);
    r.check("test $LEAN is a Token-2022 mint with the metadata pointer (18) and token metadata (19) extensions",
        c.account(&mint).owner == TOKEN_2022 && d[44] == 6 && extensions(&d) == vec![18, 19], format!("extensions {:?}", extensions(&d)));
    let fee = Address::new_unique();
    let config_kp = make_config(c, &admin, &checker.pubkey(), &fee, &mint);
    r.ok("InitConfig: a config is made and initialized", config_kp.as_ref().map(|_| vec![]).map_err(|e| e.clone()));
    let config_kp = config_kp.unwrap();
    let config = config_kp.pubkey();
    r.check("InitConfig: it records magic, admin, checker, fee vault, mint, decimals, delay and grace",
        c.u64_at(&config, 0) == 0x33464e4f434d504c && c.key_at(&config, 8) == admin.pubkey() && c.key_at(&config, 40) == checker.pubkey()
            && c.key_at(&config, 72) == fee && c.key_at(&config, 104) == mint && c.data(&config)[136] == 6
            && c.u64_at(&config, 144) == DELAY && c.u64_at(&config, 152) == GRACE && c.data(&config)[160..200] == [0; 40]
            && c.u64_at(&config, 200) == MIN_SOL && c.u64_at(&config, 208) == MIN_LEAN && c.u64_at(&config, 216) == TERM, String::new());
    let p = c.payer.pubkey();
    c.record_ix("InitConfig", &init_config_ix(c, &admin.pubkey(), &config, &checker.pubkey(), &fee, &mint, DELAY, GRACE),
        &format!("{{\"admin\":\"{}\",\"config\":\"{config}\",\"checker\":\"{}\",\"feeVault\":\"{fee}\",\"leanMint\":\"{mint}\",\"delay\":{DELAY},\"grace\":{GRACE},\"minSol\":{MIN_SOL},\"minLean\":{MIN_LEAN},\"term\":{TERM},\"canonBase\":\"{}\",\"canonBump\":{}}}", admin.pubkey(), checker.pubkey(), canon_base(c, &config).0, canon_base(c, &config).1));
    c.record_account("config", &config);

    let ix = init_config_ix(c, &admin.pubkey(), &config, &checker.pubkey(), &fee, &mint, DELAY, GRACE);
    r.refused("InitConfig: a config initialized twice", c.send(&[ix], &[&admin, &config_kp]), "AccountAlreadyInitialized");
    // unsigned config: made first (owned by the market), then InitConfig without its signature
    let k = Address::new_unique();
    c.svm.set_account(k, Account { lamports: rent(CONFIG), data: vec![0; CONFIG], owner: c.market, ..Default::default() }).unwrap();
    let mut ix = init_config_ix(c, &admin.pubkey(), &k, &checker.pubkey(), &fee, &mint, DELAY, GRACE);
    ix.accounts[1].is_signer = false;
    r.refused("InitConfig: an unsigned config", c.send(&[ix], &[&admin]), "MissingRequiredSignature");
    let other = Keypair::new();
    let create = c.create_account(&p, &other.pubkey(), CONFIG, &c.market);
    let ix = init_config_ix(c, &admin.pubkey(), &other.pubkey(), &checker.pubkey(), &fee, &mint, 30 * DAY + 1, GRACE);
    r.refused("InitConfig: delay over 30 days", c.send(&[create.clone(), ix], &[&admin, &other]), &custom(14));
    let ix = init_config_ix(c, &admin.pubkey(), &other.pubkey(), &checker.pubkey(), &fee, &mint, DELAY, 90 * DAY + 1);
    r.refused("InitConfig: grace over 90 days", c.send(&[create.clone(), ix], &[&admin, &other]), &custom(14));
    let plain = c.mint(&TOKEN, 6, &p);
    let ix = init_config_ix(c, &admin.pubkey(), &other.pubkey(), &checker.pubkey(), &fee, &plain, DELAY, GRACE);
    r.refused("InitConfig: a mint that is not Token-2022's", c.send(&[create.clone(), ix], &[&admin, &other]), "IllegalOwner");
    let ix = init_config_ix(c, &admin.pubkey(), &other.pubkey(), &checker.pubkey(), &fee, &mint, 30 * DAY, 90 * DAY);
    r.ok("InitConfig: delay 30 days and grace 90 days, the bounds, are accepted", c.send(&[create, ix], &[&admin, &other]));

    // SetConfig
    let intruder = c.wallet();
    let ix = set_config_ix(c, &intruder.pubkey(), &config, &intruder.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    r.refused("SetConfig: signed by another key than the admin", c.send(&[ix], &[&intruder]), &custom(6));
    let mut ix = set_config_ix(c, &admin.pubkey(), &config, &admin.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    ix.accounts[0].is_signer = false;
    r.refused("SetConfig: the admin did not sign", c.send(&[ix], &[]), "MissingRequiredSignature");
    let ix = set_config_ix(c, &admin.pubkey(), &config, &admin.pubkey(), &checker.pubkey(), &fee, 31 * DAY, GRACE);
    r.refused("SetConfig: delay out of bounds", c.send(&[ix], &[&admin]), &custom(14));
    let fee2 = Address::new_unique();
    let ix = set_config_ix(c, &admin.pubkey(), &config, &admin.pubkey(), &checker.pubkey(), &fee2, 3 * DAY, 4 * DAY);
    c.record_ix("SetConfig", &ix, &format!("{{\"admin\":\"{}\",\"config\":\"{config}\",\"newAdmin\":\"{}\",\"checker\":\"{}\",\"feeVault\":\"{fee2}\",\"delay\":{},\"grace\":{},\"minSol\":{MIN_SOL},\"minLean\":{MIN_LEAN},\"term\":{TERM}}}",
        admin.pubkey(), admin.pubkey(), checker.pubkey(), 3 * DAY, 4 * DAY));
    r.ok("SetConfig: same admin (account 2 repeats account 0), new fee vault and times", c.send(&[ix], &[&admin]));
    r.check("SetConfig: fee vault, delay and grace changed at once; the checker kept, nothing pending",
        c.key_at(&config, 72) == fee2 && c.u64_at(&config, 144) == 3 * DAY && c.u64_at(&config, 152) == 4 * DAY
            && c.key_at(&config, 40) == checker.pubkey() && c.data(&config)[160..200] == [0; 40], String::new());
    // a handover of the admin takes effect only after max(old delay, new delay): here the old delay, 3 days
    let admin2 = c.wallet();
    let t = c.now();
    let ix = set_config_ix(c, &admin.pubkey(), &config, &admin2.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    r.ok("SetConfig: a new admin is named", c.send(&[ix], &[&admin]));
    r.check("SetConfig: the admin in force stays; the new one is pending from now + the longer of the old and the new delay",
        c.key_at(&config, 8) == admin.pubkey() && c.key_at(&config, 224) == admin2.pubkey() && c.u64_at(&config, 256) == t + 3 * DAY, format!("{}", c.u64_at(&config, 256)));
    let ix = set_config_ix(c, &admin2.pubkey(), &config, &admin2.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    r.refused("SetConfig: the new admin cannot act before its time", c.send(&[ix.clone()], &[&admin2]), &custom(6));
    c.set_now(t + 3 * DAY - 1);
    r.refused("SetConfig: nor in the last second before it", c.send(&[ix.clone()], &[&admin2]), &custom(6));
    let back = set_config_ix(c, &admin.pubkey(), &config, &admin.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    r.ok("SetConfig: until then the admin in force can take the handover back (it names itself)", c.send(&[back], &[&admin]));
    r.check("SetConfig: nothing is pending any more", c.data(&config)[224..264] == [0; 40], String::new());
    c.set_now(t + 3 * DAY);
    r.refused("SetConfig: the handover taken back never takes effect", c.send(&[ix.clone()], &[&admin2]), &custom(6));
    let t = c.now();
    let again = set_config_ix(c, &admin.pubkey(), &config, &admin2.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    c.send(&[again.clone()], &[&admin]).unwrap();
    c.set_now(t + DAY);
    c.send(&[again], &[&admin]).unwrap();
    r.check("SetConfig: the same handover sent again keeps its time", c.u64_at(&config, 256) == t + DELAY, String::new());
    c.set_now(t + DELAY);
    let old = set_config_ix(c, &admin.pubkey(), &config, &admin.pubkey(), &checker.pubkey(), &fee, DELAY, GRACE);
    r.refused("SetConfig: from its time the old admin no longer can", c.send(&[old], &[&admin]), &custom(6));
    r.ok("SetConfig: and the new admin can", c.send(&[ix], &[&admin2]));
    r.check("SetConfig: it is then recorded as the admin, nothing pending", c.key_at(&config, 8) == admin2.pubkey() && c.data(&config)[224..264] == [0; 40], String::new());
    c.set_now(T0);
}

/// A change of checker takes effect after the config's delay: until then the old checker awards, the new does not.
fn checker_rotation(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    let sponsor = c.wallet();
    let b = post_sol(c, &m, sponsor, c.now() + 30 * DAY, SOL).unwrap();
    let prover = c.wallet();
    submit(c, &b, &prover, &prover.pubkey()).unwrap();
    let new_checker = c.wallet();
    let t = c.now();
    let ix = set_config_ix(c, &m.admin.pubkey(), &m.config, &m.admin.pubkey(), &new_checker.pubkey(), &m.fee_vault, DELAY, GRACE);
    r.ok("checker rotation: SetConfig with a new checker", c.send(&[ix], &[&m.admin]));
    r.check("checker rotation: the new key is pending until now + delay; the old one stays",
        c.key_at(&m.config, 40) == m.checker.pubkey() && c.key_at(&m.config, 160) == new_checker.pubkey() && c.u64_at(&m.config, 192) == t + DELAY, String::new());
    let ix = set_config_ix(c, &m.admin.pubkey(), &m.config, &m.admin.pubkey(), &new_checker.pubkey(), &m.fee_vault, DELAY, GRACE);
    c.set_now(t + DAY);
    c.send(&[ix], &[&m.admin]).unwrap();
    r.check("checker rotation: sending the same change again keeps its time", c.u64_at(&m.config, 192) == t + DELAY, String::new());
    let commit = commitment(&b.key, &prover.pubkey(), b"archive");
    let ix = award_ix(c, &new_checker.pubkey(), &m.config, &b.key, &prover.pubkey(), 0, &commit, &[7; 32]);
    r.refused("checker rotation: the new checker cannot award before its time", c.send(&[ix], &[&new_checker]), &custom(5));
    c.set_now(t + DELAY);
    let ix = award_ix(c, &m.checker.pubkey(), &m.config, &b.key, &prover.pubkey(), 0, &commit, &[7; 32]);
    r.refused("checker rotation: the old checker cannot award from that time", c.send(&[ix], &[&m.checker]), &custom(5));
    let ix = award_ix(c, &new_checker.pubkey(), &m.config, &b.key, &prover.pubkey(), 0, &commit, &[7; 32]);
    r.ok("checker rotation: the new checker awards from that time", c.send(&[ix], &[&new_checker]));
    let ix = set_config_ix(c, &m.admin.pubkey(), &m.config, &m.admin.pubkey(), &new_checker.pubkey(), &m.fee_vault, DELAY, GRACE);
    c.send(&[ix], &[&m.admin]).unwrap();
    r.check("checker rotation: the next SetConfig makes it the checker and clears the pending change",
        c.key_at(&m.config, 40) == new_checker.pubkey() && c.data(&m.config)[160..200] == [0; 40], String::new());
}

// ---------------------------------------------------------------- post

fn post_tests(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let t = c.now();
    let before = c.lamports(&s);
    let b = post_sol(c, &m, sponsor, t + 30 * DAY, 2 * SOL);
    r.ok("Post SOL: createAccount + Post + transfer in one transaction", b.as_ref().map(|_| vec![]).map_err(|e| e.clone()));
    let b = b.unwrap();
    let d = c.data(&b.key);
    r.check("Post SOL: the record (magic, OPEN, SOL, config, sponsor, refund_to = sponsor, no vault, fee vault, base = rent, expiry, grace, delay, hashes)",
        c.u64_at(&b.key, 0) == 0x3259544e424d504c && d[8] == 1 && d[9] == 0 && d[10] == 0 && c.u32_at(&b.key, 12) == 0
            && c.key_at(&b.key, 16) == m.config && c.key_at(&b.key, 48) == s && c.key_at(&b.key, 80) == s && d[112..144] == [0; 32]
            && c.key_at(&b.key, 144) == m.fee_vault && c.u64_at(&b.key, 176) == rent(BOUNTY) && c.u64_at(&b.key, 184) == t + 30 * DAY
            && c.u64_at(&b.key, 192) == GRACE && c.u64_at(&b.key, 200) == DELAY
            && d[208..240] == HASHES[0] && d[240..272] == HASHES[1] && d[272..304] == HASHES[2] && d[304..336] == HASHES[3] && d[336..464] == [0; 128],
        String::new());
    r.check("Post SOL: the bounty holds rent + reward; the sponsor paid exactly that", c.lamports(&b.key) == rent(BOUNTY) + 2 * SOL
        && before - c.lamports(&b.key.clone()) == c.lamports(&s), format!("{} lamports", c.lamports(&b.key)));
    let cb = canon_base(c, &m.config).0;
    c.record_ix("PostSol", &post_sol_ix(c, &s, &b.key, &m.config, t + 30 * DAY),
        &format!("{{\"canonBase\":\"{cb}\",\"sponsor\":\"{s}\",\"bounty\":\"{}\",\"config\":\"{}\",\"kind\":0,\"expiry\":{},\"programId\":\"{}\",\"buildHash\":\"{}\",\"statementHash\":\"{}\",\"envHash\":\"{}\"}}",
            b.key, m.config, t + 30 * DAY, hex(&HASHES[0]), hex(&HASHES[1]), hex(&HASHES[2]), hex(&HASHES[3])));
    c.record_account("bountySolOpen", &b.key);

    // failures
    let sp = c.wallet();
    let k = Address::new_unique();
    c.svm.set_account(k, Account { lamports: rent(BOUNTY), data: vec![0; BOUNTY], owner: c.market, ..Default::default() }).unwrap();
    let mut ix = post_sol_ix(c, &sp.pubkey(), &k, &m.config, t + DAY);
    ix.accounts[1].is_signer = false;
    r.refused("Post: an unsigned bounty account with an expiry (only a canonical bounty may be unsigned, and it has no expiry in the data)", c.send(&[ix.clone()], &[&sp]), &custom(10));
    ix.data[3..11].copy_from_slice(&[0; 8]);
    r.refused("Post: an unsigned bounty account that is not the statement's canonical address", c.send(&[ix], &[&sp]), "");
    // re-posting: an initialized bounty's image put under a fresh keypair, which signs
    let kp = Keypair::new();
    let mut img = c.account(&b.key);
    img.lamports = rent(BOUNTY);
    c.svm.set_account(kp.pubkey(), img).unwrap();
    let ix = post_sol_ix(c, &sp.pubkey(), &kp.pubkey(), &m.config, t + DAY);
    r.refused("Post: an initialized bounty account", c.send(&[ix], &[&sp, &kp]), "AccountAlreadyInitialized");
    let kp = Keypair::new();
    let ixs = [c.create_account(&sp.pubkey(), &kp.pubkey(), BOUNTY, &SYSTEM), post_sol_ix(c, &sp.pubkey(), &kp.pubkey(), &m.config, t + DAY)];
    r.refused("Post: a bounty account the market does not own", c.send(&ixs, &[&sp, &kp]), "IllegalOwner");
    let kp = Keypair::new();
    let ixs = [c.create_account(&sp.pubkey(), &kp.pubkey(), BOUNTY - 1, &c.market), post_sol_ix(c, &sp.pubkey(), &kp.pubkey(), &m.config, t + DAY)];
    r.refused("Post: a bounty account of the wrong size", c.send(&ixs, &[&sp, &kp]), "InvalidAccountData");
    r.refused("Post: expiry now (not in the future)", { let w = c.wallet(); post_sol(c, &m, w, t, SOL) }.map(|_| vec![]), &custom(10));
    r.refused("Post: expiry in the past", { let w = c.wallet(); post_sol(c, &m, w, t - 1, SOL) }.map(|_| vec![]), &custom(10));
    r.refused("Post: expiry beyond two years", { let w = c.wallet(); post_sol(c, &m, w, t + 63_158_401, SOL) }.map(|_| vec![]), &custom(10));
    r.ok("Post: expiry exactly two years ahead", { let w = c.wallet(); post_sol(c, &m, w, t + 63_158_400, SOL) }.map(|_| vec![]));
    let w = c.wallet();
    let kp = Keypair::new();
    let mut ix = post_sol_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY);
    ix.data[1] = 2;
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), ix];
    r.refused("Post: kind 2", c.send(&ixs, &[&w, &kp]), &custom(9));
    let w = c.wallet();
    let kp = Keypair::new();
    let fake_config = Address::new_unique();
    c.svm.set_account(fake_config, Account { lamports: rent(CONFIG), data: vec![0; CONFIG], owner: c.market, ..Default::default() }).unwrap();
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), post_sol_ix(c, &w.pubkey(), &kp.pubkey(), &fake_config, t + DAY)];
    r.refused("Post: an uninitialized config", c.send(&ixs, &[&w, &kp]), &custom(14));
}

/// Post $LEAN and its vault checks: each bad vault is the good one's image with one thing changed.
fn post_lean_tests(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    let t = c.now();
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let b = post_lean(c, &m, sponsor, None, t + 30 * DAY, 5_000_000);
    r.ok("Post $LEAN: createAccount + vault + Post + transferChecked in one transaction", b.as_ref().map(|_| vec![]).map_err(|e| e.clone()));
    let b = b.unwrap();
    let d = c.data(&b.key);
    r.check("Post $LEAN: the record (kind 1, vault bump, refund_owner = the sponsor, vault, no fee vault) and the vault holds the reward",
        d[9] == 1 && d[10] == b.bump && c.key_at(&b.key, 80) == b.refund_owner && c.key_at(&b.key, 112) == b.vault && d[144..176] == [0; 32]
            && c.balance(&b.vault) == 5_000_000 && c.account(&b.vault).data.len() == 170, format!("vault {} bytes", c.account(&b.vault).data.len()));
    let cb = canon_base(c, &m.config).0;
    c.record_ix("PostLean", &post_lean_ix(c, &s, &b.key, &m.config, t + 30 * DAY, &b.refund_owner, &b.vault, &b.vault_auth, b.bump),
        &format!("{{\"canonBase\":\"{cb}\",\"sponsor\":\"{s}\",\"bounty\":\"{}\",\"config\":\"{}\",\"kind\":1,\"expiry\":{},\"programId\":\"{}\",\"buildHash\":\"{}\",\"statementHash\":\"{}\",\"envHash\":\"{}\",\"refundOwner\":\"{}\",\"vault\":\"{}\",\"vaultAuth\":\"{}\",\"bump\":{},\"market\":\"{}\",\"leanMint\":\"{}\"}}",
            b.key, m.config, t + 30 * DAY, hex(&HASHES[0]), hex(&HASHES[1]), hex(&HASHES[2]), hex(&HASHES[3]), b.refund_owner, b.vault, b.vault_auth, b.bump, c.market, m.mint));
    c.record_account("bountyLeanOpen", &b.key);

    // a fresh bounty keypair with its vault (made, empty), and Post sent with a changed vault image
    let try_vault = |c: &mut Chain, r: &mut Report, what: &str, change: &dyn Fn(&mut Vec<u8>), want: &str| {
        let w = c.wallet();
        let src = c.ata(&TOKEN_2022, &m.mint, &w.pubkey());
        let kp = Keypair::new();
        let (auth, bump) = Address::find_program_address(&[b"vlt1", kp.pubkey().as_ref()], &c.market);
        let vault = c.ata(&TOKEN_2022, &m.mint, &auth);
        let mut acc = c.account(&vault);
        change(&mut acc.data);
        c.svm.set_account(vault, acc).unwrap();
        let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), post_lean_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY, &src, &vault, &auth, bump)];
        r.refused(what, c.send(&ixs, &[&w, &kp]), want);
    };
    let other_mint = c.lean_mint();
    try_vault(c, r, "Post $LEAN: a vault of another mint", &|d| d[0..32].copy_from_slice(other_mint.as_ref()), &custom(8));
    try_vault(c, r, "Post $LEAN: a vault owned by another key", &|d| d[32..64].copy_from_slice(Address::new_unique().as_ref()), &custom(8));
    try_vault(c, r, "Post $LEAN: a vault with a delegate", &|d| { d[72] = 1; d[76..108].copy_from_slice(Address::new_unique().as_ref()); }, &custom(8));
    try_vault(c, r, "Post $LEAN: a vault with a close authority", &|d| { d[129] = 1; d[133..165].copy_from_slice(Address::new_unique().as_ref()); }, &custom(8));
    try_vault(c, r, "Post $LEAN: a vault not initialized", &|d| d[108] = 0, &custom(8));

    // the vault's owner is not the bounty's PDA: an ordinary address the program cannot sign for
    let w = c.wallet();
    let src = c.ata(&TOKEN_2022, &m.mint, &w.pubkey());
    let kp = Keypair::new();
    let auth = Address::new_unique();
    let vault = c.ata(&TOKEN_2022, &m.mint, &auth);
    let (_, bump) = Address::find_program_address(&[b"vlt1", kp.pubkey().as_ref()], &c.market);
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), post_lean_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY, &src, &vault, &auth, bump)];
    r.refused("Post $LEAN: vault_auth not the PDA of [\"vlt1\", bounty]", c.send(&ixs, &[&w, &kp]), "PrivilegeEscalation");
    // the right PDA with another bump
    let kp = Keypair::new();
    let (auth, bump) = Address::find_program_address(&[b"vlt1", kp.pubkey().as_ref()], &c.market);
    let vault = c.ata(&TOKEN_2022, &m.mint, &auth);
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), post_lean_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY, &src, &vault, &auth, bump.wrapping_sub(1))];
    r.refused("Post $LEAN: a bump that does not derive vault_auth", c.send(&ixs, &[&w, &kp]), "");
    // vault_auth a key that signed (it could pass the allocation whatever its address)
    let kp = Keypair::new();
    let signer = Keypair::new();
    let vault = c.ata(&TOKEN_2022, &m.mint, &signer.pubkey());
    let mut ix = post_lean_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY, &src, &vault, &signer.pubkey(), 255);
    ix.accounts[7].is_signer = true;
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), ix];
    r.refused("Post $LEAN: vault_auth signed the transaction", c.send(&ixs, &[&w, &kp, &signer]), &custom(8));
    let kp = Keypair::new();
    let (auth, bump) = Address::find_program_address(&[b"vlt1", kp.pubkey().as_ref()], &c.market);
    let vault = c.ata(&TOKEN_2022, &m.mint, &auth);
    let mut ix = post_lean_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY, &src, &vault, &auth, bump);
    ix.accounts[3] = meta(TOKEN, false, false);
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), ix];
    r.refused("Post $LEAN: account 3 not the System program", c.send(&ixs, &[&w, &kp]), "IncorrectProgramId");
    let ixs = [c.create_account(&w.pubkey(), &kp.pubkey(), BOUNTY, &c.market), post_lean_ix(c, &w.pubkey(), &kp.pubkey(), &m.config, t + DAY, &src, &vault, &auth, bump)];
    r.ok("Post $LEAN: the same accounts, right, go through", c.send(&ixs, &[&w, &kp]));
}

// ---------------------------------------------------------------- submit, award, veto

fn award_tests(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    let t = c.now();
    let sponsor = c.wallet();
    let b = post_sol(c, &m, sponsor, t + 10 * DAY, SOL).unwrap();
    let prover = c.wallet();
    let p = prover.pubkey();
    let logs = submit(c, &b, &prover, &p);
    r.check("Submit: the first submission (payee = the prover, account 2 repeating account 0) logs index 0",
        logs.as_ref().map(|l| l.iter().any(|x| x == "Program log: 0x4c504d53, 0x0, 0x0, 0x0, 0x0")).unwrap_or(false), format!("{logs:?}"));
    let payee2 = c.wallet().pubkey();
    let logs = submit(c, &b, &prover, &payee2);
    r.check("Submit: the second logs index 1, the count is 2", logs.map(|l| l.iter().any(|x| x == "Program log: 0x4c504d53, 0x1, 0x0, 0x0, 0x0")).unwrap_or(false)
        && c.u32_at(&b.key, 12) == 2, String::new());
    let commit = commitment(&b.key, &payee2, b"archive");
    c.record_ix("Submit", &submit_ix(c, &p, &b.key, &payee2, &commit),
        &format!("{{\"prover\":\"{p}\",\"bounty\":\"{}\",\"payee\":\"{payee2}\",\"archiveSha256\":\"{}\",\"commitment\":\"{}\"}}", b.key, hex(&sha(&[b"archive"])), hex(&commit)));
    let mut ix = submit_ix(c, &p, &b.key, &p, &commit);
    ix.accounts[0].is_signer = false;
    r.refused("Submit: the prover did not sign", c.send(&[ix], &[]), "MissingRequiredSignature");

    // award failures
    let other = c.wallet();
    let ix = award_ix(c, &other.pubkey(), &m.config, &b.key, &payee2, 1, &commit, &[9; 32]);
    r.refused("Award: signed by another key than the checker", c.send(&[ix], &[&other]), &custom(5));
    let mut ix = award_ix(c, &m.checker.pubkey(), &m.config, &b.key, &payee2, 1, &commit, &[9; 32]);
    ix.accounts[0].is_signer = false;
    r.refused("Award: the checker did not sign", c.send(&[ix], &[]), "MissingRequiredSignature");
    r.refused("Award: index 2 of 2 submissions", award(c, &m, &b, &payee2, 2), &custom(12));
    r.refused("Award: payee = the sponsor", award(c, &m, &b, &b.sponsor.pubkey(), 1), &custom(11));
    r.refused("Award: payee = the fee vault", award(c, &m, &b, &m.fee_vault, 1), &custom(11));
    r.refused("Award: payee = the bounty (a repeated account: BadPayee, as every payee Award never takes)", award(c, &m, &b, &b.key, 1), &custom(11));
    let mut ix = award_ix(c, &m.checker.pubkey(), &m.config, &b.key, &payee2, 1, &commit, &[9; 32]);
    ix.accounts[3].is_writable = false;
    r.refused("Award SOL: a payee not passed writable", c.send(&[ix], &[&m.checker]), &custom(11));
    r.refused("Award SOL: payee = the System program (the runtime lets no reserved address be written)", award(c, &m, &b, &SYSTEM, 1), &custom(11));
    r.refused("Award SOL: payee = the Clock sysvar", award(c, &m, &b, &address!("SysvarC1ock11111111111111111111111111111111"), 1), &custom(11));
    let m2 = market(c, None);
    let ix = award_ix(c, &m2.checker.pubkey(), &m2.config, &b.key, &payee2, 1, &commit, &[9; 32]);
    r.refused("Award: through another config (its own checker)", c.send(&[ix], &[&m2.checker]), &custom(7));
    let verdict = [0x5au8; 32];
    let ix = award_ix(c, &m.checker.pubkey(), &m.config, &b.key, &payee2, 1, &commit, &verdict);
    c.record_ix("Award", &ix, &format!("{{\"checker\":\"{}\",\"config\":\"{}\",\"bounty\":\"{}\",\"payee\":\"{payee2}\",\"index\":1,\"commitment\":\"{}\",\"verdictHash\":\"{}\"}}",
        m.checker.pubkey(), m.config, b.key, hex(&commit), hex(&verdict)));
    c.set_now(t + 3 * DAY);
    r.ok("Award: the checker awards index 1", c.send(&[ix], &[&m.checker]));
    let d = c.data(&b.key);
    r.check("Award: AWARDED, winner, commitment, verdict hash, award time and index recorded",
        d[8] == 2 && c.key_at(&b.key, 336) == payee2 && d[368..400] == commit && d[400..432] == verdict
            && c.u64_at(&b.key, 432) == t + 3 * DAY && c.u32_at(&b.key, 440) == 1, String::new());
    c.record_account("bountySolAwarded", &b.key);
    r.refused("Award: an awarded bounty", award(c, &m, &b, &payee2, 0), &custom(1));
    r.refused("Submit: to an awarded bounty", submit(c, &b, &prover, &p), &custom(1));
    r.refused("Refund: an awarded bounty, even after expiry + grace", {
        c.set_now(t + 30 * DAY);
        let ix = refund_sol_ix(c, &b.key, &b.sponsor.pubkey(), false);
        let res = c.send(&[ix], &[]);
        c.set_now(t + 3 * DAY);
        res
    }, &custom(1));

    // veto
    let ix = veto_ix(c, &other.pubkey(), &m.config, &b.key);
    r.refused("Veto: signed by another key than the admin", c.send(&[ix], &[&other]), &custom(6));
    let ix = veto_ix(c, &m.admin.pubkey(), &m.config, &b.key);
    c.record_ix("Veto", &ix, &format!("{{\"admin\":\"{}\",\"config\":\"{}\",\"bounty\":\"{}\"}}", m.admin.pubkey(), m.config, b.key));
    c.set_now(t + 3 * DAY + DELAY - 1);
    r.ok("Veto: the admin vetoes in the last second of the window", c.send(&[ix], &[&m.admin]));
    let d = c.data(&b.key);
    r.check("Veto: the bounty is OPEN again, the award forgotten, the submissions kept", d[8] == 1 && d[336..448] == [0; 112] && c.u32_at(&b.key, 12) == 2, String::new());
    r.refused("Veto: a bounty not awarded", c.send(&[veto_ix(c, &m.admin.pubkey(), &m.config, &b.key)], &[&m.admin]), &custom(2));
    r.ok("Award: index 0 after the veto", award(c, &m, &b, &p, 0));
    c.set_now(c.now() + DELAY);
    r.refused("Veto: when the window is over (now = award time + delay)", c.send(&[veto_ix(c, &m.admin.pubkey(), &m.config, &b.key)], &[&m.admin]), &custom(3));

    // timing of Submit and Award
    let sponsor = c.wallet();
    let t = c.now();
    let b = post_sol(c, &m, sponsor, t + DAY, SOL).unwrap();
    submit(c, &b, &prover, &p).unwrap();
    c.set_now(t + DAY);
    r.refused("Submit: at expiry", submit(c, &b, &prover, &p), &custom(3));
    c.set_now(t + DAY + GRACE - 1);
    let p2 = c.wallet().pubkey();
    r.ok("Award: in the last second of the grace period", award(c, &m, &b, &p2, 0));
    let sponsor = c.wallet();
    let t = c.now();
    let b = post_sol(c, &m, sponsor, t + DAY, SOL).unwrap();
    submit(c, &b, &prover, &p).unwrap();
    c.set_now(t + DAY + GRACE);
    r.refused("Award: at expiry + grace", award(c, &m, &b, &p, 0), &custom(3));
}

// ---------------------------------------------------------------- release

/// Posts a SOL bounty, tops it up to `escrow` lamports above base (a plain transfer), awards it, releases it.
fn release_case(r: &mut Report, c: &mut Chain, m: &Market, escrow: u64, record: bool) {
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let t = c.now();
    let b = post_sol(c, m, sponsor, t + 10 * DAY, 0).unwrap();
    if escrow > 0 {
        if escrow < 100 * SOL {
            let top = c.wallet();
            let ix = c.transfer(&top.pubkey(), &b.key, escrow);
            c.send(&[ix], &[&top]).unwrap();
        } else {
            let mut acc = c.account(&b.key);
            acc.lamports += escrow;
            c.svm.set_account(b.key, acc).unwrap();
        }
    }
    let prover = c.wallet();
    let winner = c.wallet().pubkey();
    submit(c, &b, &prover, &winner).unwrap();
    award(c, m, &b, &winner, 0).unwrap();
    let before = [c.lamports(&b.key), c.lamports(&winner), c.lamports(&m.fee_vault), c.lamports(&s)];
    let ix = release_sol_ix(c, &b.key, &winner, &m.fee_vault, &s);
    c.set_now(c.now() + DELAY - 1);
    let early = c.send(&[ix.clone()], &[]);
    if escrow == SOL { r.refused("Release: one second before award time + delay", early, &custom(4)); }
    c.set_now(c.now() + 1);
    if record {
        c.record_ix("ReleaseSol", &ix, &format!("{{\"bounty\":\"{}\",\"winner\":\"{winner}\",\"feeVault\":\"{}\",\"sponsor\":\"{s}\"}}", b.key, m.fee_vault));
    }
    let res = c.send(&[ix], &[]);
    let after = [c.lamports(&b.key), c.lamports(&winner), c.lamports(&m.fee_vault), c.lamports(&s)];
    let f = escrow / 20;
    let ok = res.is_ok() && after[0] == 0 && c.svm.get_account(&b.key).map(|a| a.data.is_empty()).unwrap_or(true)
        && after[1] - before[1] == escrow - f && after[2] - before[2] == f && after[3] - before[3] == rent(BOUNTY)
        && before.iter().map(|&x| x as u128).sum::<u128>() == after.iter().map(|&x| x as u128).sum::<u128>();
    r.check(&format!("Release SOL, escrow {escrow}: winner gets {}, fee vault {f}, sponsor the rent; lamports conserved, bounty gone", escrow - f),
        ok, format!("{res:?}").chars().take(100).collect());
}

fn release_tests(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    for (i, e) in [0u64, 1, 19, 20, 21, SOL, 1 << 63].into_iter().enumerate() {
        release_case(r, c, &m, e, i == 5);
    }
    // wrong accounts
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let b = post_sol(c, &m, sponsor, c.now() + 10 * DAY, SOL).unwrap();
    let prover = c.wallet();
    let winner = c.wallet().pubkey();
    submit(c, &b, &prover, &winner).unwrap();
    award(c, &m, &b, &winner, 0).unwrap();
    c.set_now(c.now() + DELAY);
    let x = c.wallet().pubkey();
    r.refused("Release: another winner", c.send(&[release_sol_ix(c, &b.key, &x, &m.fee_vault, &s)], &[]), &custom(7));
    r.refused("Release: another fee vault", c.send(&[release_sol_ix(c, &b.key, &winner, &x, &s)], &[]), &custom(7));
    r.refused("Release: another sponsor", c.send(&[release_sol_ix(c, &b.key, &winner, &m.fee_vault, &x)], &[]), &custom(7));
    r.refused("Release: the winner given twice", c.send(&[release_sol_ix(c, &b.key, &winner, &winner, &s)], &[]), "InvalidAccountData");
    let lean = release_lean_ix(c, &Bounty { key: b.key, sponsor: Keypair::new(), vault: Address::new_unique(), vault_auth: Address::new_unique(), bump: 0, refund_to: x, refund_owner: x }, &winner, &m.mint);
    r.refused("Release: a SOL bounty with the $LEAN accounts", c.send(&[lean], &[]), "NotEnoughAccountKeys");
    r.ok("Release: the right accounts, then", c.send(&[release_sol_ix(c, &b.key, &winner, &m.fee_vault, &s)], &[]));
    r.refused("Release: a closed bounty", c.send(&[release_sol_ix(c, &b.key, &winner, &m.fee_vault, &s)], &[]), "IllegalOwner");
    let w = c.wallet();
    let open = post_sol(c, &m, w, c.now() + 10 * DAY, SOL).unwrap();
    r.refused("Release: an open bounty", c.send(&[release_sol_ix(c, &open.key, &winner, &m.fee_vault, &open.sponsor.pubkey())], &[]), &custom(2));
}

// ---------------------------------------------------------------- refund

fn refund_tests(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    let t = c.now();
    // cancel
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let start = c.lamports(&s);
    let b = post_sol(c, &m, sponsor, t + 10 * DAY, 3 * SOL).unwrap();
    let top = c.wallet();
    let ix = c.transfer(&top.pubkey(), &b.key, SOL);
    c.send(&[ix], &[&top]).unwrap();
    let ix = refund_sol_ix(c, &b.key, &s, true);
    c.record_ix("RefundSol", &ix, &format!("{{\"bounty\":\"{}\",\"sponsor\":\"{s}\",\"sponsorSigns\":true}}", b.key));
    let res = c.send(&[ix], &[&b.sponsor]);
    r.check("Refund: the sponsor cancels before any submission: reward, top-up and rent back, bounty gone",
        res.is_ok() && c.lamports(&b.key) == 0 && c.lamports(&s) == start + SOL, format!("{res:?}"));
    // cancel refused after one submission; then refunds after expiry + grace by anyone
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let b = post_sol(c, &m, sponsor, t + 10 * DAY, SOL).unwrap();
    let prover = c.wallet();
    submit(c, &b, &prover, &prover.pubkey()).unwrap();
    r.refused("Refund: cancel after a submission", c.send(&[refund_sol_ix(c, &b.key, &s, true)], &[&b.sponsor]), &custom(13));
    r.refused("Refund: by a third party before expiry + grace", c.send(&[refund_sol_ix(c, &b.key, &s, false)], &[]), &custom(4));
    c.set_now(t + 10 * DAY + GRACE - 1);
    r.refused("Refund: one second before expiry + grace", c.send(&[refund_sol_ix(c, &b.key, &s, false)], &[]), &custom(4));
    c.set_now(t + 10 * DAY + GRACE);
    let x = c.wallet().pubkey();
    r.refused("Refund: to another account than the sponsor", c.send(&[refund_sol_ix(c, &b.key, &x, false)], &[]), &custom(7));
    r.refused("Refund: the bounty given twice", c.send(&[refund_sol_ix(c, &b.key, &b.key, false)], &[]), "InvalidAccountData");
    let before = c.lamports(&s) + c.lamports(&b.key);
    let res = c.send(&[refund_sol_ix(c, &b.key, &s, false)], &[]);
    r.check("Refund: anyone, at expiry + grace: everything to the sponsor, no fee, bounty gone",
        res.is_ok() && c.lamports(&b.key) == 0 && c.lamports(&s) == before, format!("{res:?}"));
    r.refused("Submit: to a closed bounty", submit(c, &b, &prover, &prover.pubkey()), "IllegalOwner");
}

// ---------------------------------------------------------------- $LEAN bounties

fn lean_flow(r: &mut Report, c: &mut Chain) {
    let m = market(c, None);
    let t = c.now();
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let b = post_lean(c, &m, sponsor, None, t + 10 * DAY, 7_000_000).unwrap();
    // a top-up: anyone's transferChecked into the vault
    let top = c.wallet();
    let top_acc = c.ata(&TOKEN_2022, &m.mint, &top.pubkey());
    c.mint_to(&TOKEN_2022, &m.mint, &top_acc, 1_000_000);
    let ix = c.transfer_checked(&TOKEN_2022, &top_acc, &m.mint, &b.vault, &top.pubkey(), 1_000_000, 6);
    c.send(&[ix], &[&top]).unwrap();
    let prover = c.wallet();
    let p_acc = c.ata(&TOKEN_2022, &m.mint, &prover.pubkey());
    submit(c, &b, &prover, &prover.pubkey()).unwrap();
    r.refused("Submit $LEAN: a payee that is a token account, not a wallet", submit(c, &b, &prover, &p_acc), &custom(11));
    r.refused("Submit $LEAN: a payee that is another program's account (the config)", submit(c, &b, &prover, &m.config), &custom(11));
    // the payee of a $LEAN bounty is a wallet's key: Release pays any $LEAN account that wallet owns
    let other_mint = c.lean_mint();
    let wrong = c.ata(&TOKEN_2022, &other_mint, &prover.pubkey());
    r.ok("Award $LEAN: to the prover's wallet", award(c, &m, &b, &prover.pubkey(), 0));
    r.check("Award $LEAN: the winner recorded is the wallet", c.key_at(&b.key, 336) == prover.pubkey(), String::new());
    c.set_now(c.now() + DELAY);
    let ix = release_lean_ix(c, &b, &p_acc, &m.mint);
    let mut bad = ix.clone();
    bad.accounts[6] = meta(TOKEN, false, false);
    r.refused("Release $LEAN: SPL Token as the token program", c.send(&[bad], &[]), "IncorrectProgramId");
    let mut bad = ix.clone();
    bad.accounts[5] = meta(other_mint, false, false);
    r.refused("Release $LEAN: another mint", c.send(&[bad], &[]), &custom(7));
    let mut bad = ix.clone();
    bad.accounts[3] = meta(wrong, false, true);
    r.refused("Release $LEAN: another vault", c.send(&[bad], &[]), &custom(7));
    let mut bad = ix.clone();
    bad.accounts[1] = meta(top_acc, false, true);
    r.refused("Release $LEAN: into a $LEAN account the winner does not own", c.send(&[bad], &[]), &custom(7));
    let mut bad = ix.clone();
    bad.accounts[1] = meta(wrong, false, true);
    r.refused("Release $LEAN: into the winner's account of another mint", c.send(&[bad], &[]), &custom(7));
    let mut bad = ix.clone();
    bad.accounts[1] = meta(prover.pubkey(), false, true);
    r.refused("Release $LEAN: into the winner's wallet itself", c.send(&[bad], &[]), &custom(7));
    c.record_ix("ReleaseLean", &ix, &format!("{{\"bounty\":\"{}\",\"to\":\"{p_acc}\",\"sponsor\":\"{s}\",\"vault\":\"{}\",\"vaultAuth\":\"{}\",\"mint\":\"{}\"}}",
        b.key, b.vault, b.vault_auth, m.mint));
    let fee_before = c.lamports(&m.fee_vault);
    let lamports_before = c.lamports(&s) + c.lamports(&b.key) + c.lamports(&b.vault);
    let res = c.send(&[ix], &[]);
    r.check("Release $LEAN: the whole vault (reward + top-up) to the winner, no fee, the vault closed and the rents to the sponsor",
        res.is_ok() && c.balance(&p_acc) == 8_000_000 && c.lamports(&b.vault) == 0 && c.lamports(&b.key) == 0
            && c.lamports(&s) == lamports_before && c.lamports(&m.fee_vault) == fee_before, format!("{res:?}"));

    // refund of a $LEAN bounty: cancel, and expiry refund by anyone
    for cancel in [true, false] {
        let sponsor = c.wallet();
        let s = sponsor.pubkey();
        let t = c.now();
        let b = post_lean(c, &m, sponsor, None, t + DAY, 3_000_000).unwrap();
        if !cancel {
            submit(c, &b, &prover, &prover.pubkey()).unwrap();
            r.refused("Refund $LEAN: too early", c.send(&[refund_lean_ix(c, &b, &m.mint, false)], &[]), &custom(4));
            c.set_now(t + DAY + GRACE);
            let mut bad = refund_lean_ix(c, &b, &m.mint, false);
            bad.accounts[2] = meta(p_acc, false, true);
            r.refused("Refund $LEAN: to an account the refund owner does not own", c.send(&[bad], &[]), &custom(7));
        }
        let ix = refund_lean_ix(c, &b, &m.mint, cancel);
        if cancel {
            c.record_ix("RefundLean", &ix, &format!("{{\"bounty\":\"{}\",\"sponsor\":\"{s}\",\"to\":\"{}\",\"vault\":\"{}\",\"vaultAuth\":\"{}\",\"mint\":\"{}\",\"sponsorSigns\":true}}",
                b.key, b.refund_to, b.vault, b.vault_auth, m.mint));
        }
        let lam = c.lamports(&s) + c.lamports(&b.key) + c.lamports(&b.vault);
        let res = if cancel { c.send(&[ix], &[&b.sponsor]) } else { c.send(&[ix], &[]) };
        r.check(&format!("Refund $LEAN ({}): the vault to refund_to, closed, all rents to the sponsor", if cancel { "cancel" } else { "expiry, by anyone" }),
            res.is_ok() && c.balance(&b.refund_to) == 3_000_000 && c.lamports(&b.vault) == 0 && c.lamports(&b.key) == 0 && c.lamports(&s) == lam,
            format!("{res:?}"));
    }
}

// ---------------------------------------------------------------- treasury

fn t_init_ix(c: &Chain, admin: &Address, tconfig: &Address, auth: &Address, wsol: &Address, lean_acct: &Address, mint: &Address,
             market_config: &Address, amm: &Address, pool: &Address, buyback: &Address, bump: u8, max_in: u64, interval: u64) -> Instruction {
    let mut d = vec![0u8, bump];
    d.extend_from_slice(&max_in.to_le_bytes());
    d.extend_from_slice(&interval.to_le_bytes());
    Instruction {
        program_id: c.treasury,
        accounts: vec![meta(*admin, true, false), meta(*tconfig, true, true), meta(*auth, false, true), meta(*wsol, false, false),
            meta(*lean_acct, false, false), meta(*mint, false, false), meta(c.market, false, false), meta(*market_config, false, false),
            meta(*amm, false, false), meta(*pool, false, false), meta(*buyback, false, false), meta(SYSTEM, false, false)],
        data: d,
    }
}
fn t_set_ix(c: &Chain, admin: &Address, tconfig: &Address, new_admin: &Address, buyback: &Address, max_in: u64, interval: u64) -> Instruction {
    let mut d = vec![1u8];
    d.extend_from_slice(&max_in.to_le_bytes());
    d.extend_from_slice(&interval.to_le_bytes());
    Instruction { program_id: c.treasury, accounts: vec![meta(*admin, true, false), meta(*tconfig, false, true), meta(*new_admin, false, false), meta(*buyback, false, false)], data: d }
}

struct Pool { key: Address, auth: Address, vault_a: Address, vault_b: Address }

struct Treasury {
    admin: Keypair,
    buyback: Keypair,
    tconfig: Address,
    auth: Address,
    wsol: Address,
    lean_acct: Address,
    amm: Address,
    pool: Pool,
}

/// A SOL / $LEAN pool of the Lean AMM, opened with OpenPool and filled with a first deposit (`sol`, `lean`).
fn amm_pool(c: &mut Chain, mint: &Address, sol: u64, lean: u64) -> Pool {
    let key = Keypair::new();
    c.svm.set_account(key.pubkey(), Account { lamports: rent(256), data: vec![0; 256], owner: c.amm, ..Default::default() }).unwrap();
    let (auth, bump) = Address::find_program_address(&[b"auth", key.pubkey().as_ref()], &c.amm);
    let vault_a = c.ata(&TOKEN, &NATIVE_MINT, &auth);
    let vault_b = c.ata(&TOKEN_2022, mint, &auth);
    let lp = c.mint(&TOKEN, 9, &auth);
    let mut d = vec![0u8, bump];
    d.extend_from_slice(&100u16.to_le_bytes());
    let open = Instruction {
        program_id: c.amm,
        accounts: vec![meta(key.pubkey(), true, true), meta(auth, false, true), meta(NATIVE_MINT, false, false), meta(*mint, false, false),
            meta(vault_a, false, false), meta(vault_b, false, false), meta(lp, false, false), meta(SYSTEM, false, false),
            meta(TOKEN, false, false), meta(TOKEN, false, false), meta(TOKEN_2022, false, false)],
        data: d,
    };
    c.send(&[open], &[&key]).expect("the AMM pool does not open");
    // the first deposit, from a provider's wSOL and $LEAN
    let lp_user = c.wallet();
    let u = lp_user.pubkey();
    c.fund(&u, sol);
    let ua = c.ata(&TOKEN, &NATIVE_MINT, &u);
    let ub = c.ata(&TOKEN_2022, mint, &u);
    let ul = c.ata(&TOKEN, &lp, &u);
    c.mint_to(&TOKEN_2022, mint, &ub, lean);
    let wrap = [c.transfer(&u, &ua, sol), Instruction { program_id: TOKEN, accounts: vec![meta(ua, false, true)], data: vec![17] }];
    c.send(&wrap, &[&lp_user]).expect("wSOL is not wrapped");
    let mut d = vec![1u8];
    for v in [sol, lean, 0u64] { d.extend_from_slice(&v.to_le_bytes()); }
    let dep = Instruction {
        program_id: c.amm,
        accounts: vec![meta(u, true, false), meta(key.pubkey(), false, true), meta(auth, false, false), meta(NATIVE_MINT, false, false),
            meta(*mint, false, false), meta(vault_a, false, true), meta(vault_b, false, true), meta(ua, false, true), meta(ub, false, true),
            meta(lp, false, true), meta(ul, false, true), meta(TOKEN, false, false), meta(TOKEN, false, false), meta(TOKEN_2022, false, false)],
        data: d,
    };
    c.send(&[dep], &[&lp_user]).expect("the first deposit fails");
    Pool { key: key.pubkey(), auth, vault_a, vault_b }
}

fn buyback_ix(c: &Chain, t: &Treasury, mint: &Address, amount: u64, min_out: u64) -> Instruction {
    let mut d = vec![2u8];
    d.extend_from_slice(&amount.to_le_bytes());
    d.extend_from_slice(&min_out.to_le_bytes());
    Instruction {
        program_id: c.treasury,
        accounts: vec![meta(t.buyback.pubkey(), true, false), meta(t.tconfig, false, true), meta(t.auth, false, true), meta(t.wsol, false, true),
            meta(t.lean_acct, false, true), meta(t.amm, false, false), meta(t.pool.key, false, true), meta(t.pool.auth, false, false),
            meta(NATIVE_MINT, false, false), meta(*mint, false, false), meta(t.pool.vault_a, false, true), meta(t.pool.vault_b, false, true),
            meta(TOKEN, false, false), meta(TOKEN_2022, false, false), meta(SYSTEM, false, false)],
        data: d,
    }
}
fn fund_ix(c: &Chain, t: &Treasury, b: &Bounty, mint: &Address, amount: u64) -> Instruction {
    let mut d = vec![3u8];
    d.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: c.treasury,
        accounts: vec![meta(t.admin.pubkey(), true, false), meta(t.tconfig, false, false), meta(t.auth, false, false), meta(t.lean_acct, false, true),
            meta(b.key, false, false), meta(b.vault, false, true), meta(*mint, false, false), meta(TOKEN_2022, false, false)],
        data: d,
    }
}

const MAX_IN: u64 = 10_000_000;
const INTERVAL: u64 = 3600;

/// A treasury config made with Init (createAccount first), its wSOL and $LEAN accounts made beforehand.
fn make_treasury(c: &mut Chain, tconfig: &Keypair, market_config: &Address, mint: &Address, amm: Address, pool: Pool) -> Result<Treasury, String> {
    let admin = c.wallet();
    let buyback = c.wallet();
    let (auth, bump) = Address::find_program_address(&[b"trs1", tconfig.pubkey().as_ref()], &c.treasury);
    let wsol = c.ata(&TOKEN, &NATIVE_MINT, &auth);
    let lean_acct = c.ata(&TOKEN_2022, mint, &auth);
    let create = c.create_account(&c.payer.pubkey(), &tconfig.pubkey(), 336, &c.treasury);
    let init = t_init_ix(c, &admin.pubkey(), &tconfig.pubkey(), &auth, &wsol, &lean_acct, mint, market_config, &amm, &pool.key, &buyback.pubkey(), bump, MAX_IN, INTERVAL);
    c.send(&[create, init], &[&admin, tconfig])?;
    Ok(Treasury { admin, buyback, tconfig: tconfig.pubkey(), auth, wsol, lean_acct, amm, pool })
}

fn swap_out(res_in: u64, res_out: u64, amount: u64, fee: u64) -> u64 {
    let after = amount as u128 * (10000 - fee) as u128 / 10000;
    (after * res_out as u128 / (res_in as u128 + after)) as u64
}

fn treasury_tests(r: &mut Report, c: &mut Chain) {
    // the official setup: the market's fee vault is the treasury config
    let tkey = Keypair::new();
    let m = market(c, Some(tkey.pubkey()));
    let pool = amm_pool(c, &m.mint, 2 * SOL, 230_000_000_000);
    let t = make_treasury(c, &tkey, &m.config, &m.mint, c.amm, pool);
    r.ok("Treasury Init: config, wSOL and $LEAN accounts of its PDA, the official market config, the Lean AMM pool", t.as_ref().map(|_| vec![]).map_err(|e| e.clone()));
    let t = t.unwrap();
    let d = c.data(&t.tconfig);
    let (_, bump) = Address::find_program_address(&[b"trs1", t.tconfig.as_ref()], &c.treasury);
    r.check("Treasury Init: every field recorded, base = its lamports",
        c.u64_at(&t.tconfig, 0) == 0x31595352544d504c && c.key_at(&t.tconfig, 8) == t.admin.pubkey() && c.key_at(&t.tconfig, 40) == t.buyback.pubkey()
            && c.key_at(&t.tconfig, 72) == c.market && c.key_at(&t.tconfig, 104) == c.amm && c.key_at(&t.tconfig, 136) == t.pool.key
            && c.key_at(&t.tconfig, 168) == t.wsol && c.key_at(&t.tconfig, 200) == t.lean_acct && c.key_at(&t.tconfig, 232) == m.mint
            && d[264] == bump && d[265] == 6 && c.u64_at(&t.tconfig, 272) == rent(336) && c.u64_at(&t.tconfig, 280) == MAX_IN
            && c.u64_at(&t.tconfig, 288) == INTERVAL && c.u64_at(&t.tconfig, 296) == 0 && c.key_at(&t.tconfig, 304) == m.config, String::new());
    c.record_ix("TreasuryInit", &t_init_ix(c, &t.admin.pubkey(), &t.tconfig, &t.auth, &t.wsol, &t.lean_acct, &m.mint, &m.config, &c.amm, &t.pool.key, &t.buyback.pubkey(), bump, MAX_IN, INTERVAL),
        &format!("{{\"admin\":\"{}\",\"tconfig\":\"{}\",\"auth\":\"{}\",\"bump\":{bump},\"wsol\":\"{}\",\"leanAcct\":\"{}\",\"leanMint\":\"{}\",\"marketProgram\":\"{}\",\"marketConfig\":\"{}\",\"ammProgram\":\"{}\",\"pool\":\"{}\",\"buybackAuthority\":\"{}\",\"maxIn\":{MAX_IN},\"interval\":{INTERVAL},\"treasury\":\"{}\"}}",
            t.admin.pubkey(), t.tconfig, t.auth, t.wsol, t.lean_acct, m.mint, c.market, m.config, c.amm, t.pool.key, t.buyback.pubkey(), c.treasury));
    c.record_account("treasuryConfig", &t.tconfig);

    // Init failures: each with one account changed
    let init_fail = |c: &mut Chain, r: &mut Report, what: &str, f: &dyn Fn(&mut Instruction, &Address), extra: Option<&Keypair>, want: &str| {
        let k = Keypair::new();
        let admin = c.wallet();
        let (auth, bump) = Address::find_program_address(&[b"trs1", k.pubkey().as_ref()], &c.treasury);
        let wsol = c.ata(&TOKEN, &NATIVE_MINT, &auth);
        let lean_acct = c.ata(&TOKEN_2022, &m.mint, &auth);
        let create = c.create_account(&c.payer.pubkey(), &k.pubkey(), 336, &c.treasury);
        let mut init = t_init_ix(c, &admin.pubkey(), &k.pubkey(), &auth, &wsol, &lean_acct, &m.mint, &m.config, &c.amm, &t.pool.key, &Address::new_unique(), bump, MAX_IN, INTERVAL);
        f(&mut init, &auth);
        let mut signers = vec![&admin, &k];
        if let Some(x) = extra { signers.push(x); }
        r.refused(what, c.send(&[create, init], &signers), want);
    };
    let other_config = market(c, None).config;
    let plain_sol = c.wallet().pubkey();
    let other_mint = c.lean_mint();
    let foreign_pool = amm_pool(c, &other_mint, SOL, 1_000_000);
    init_fail(c, r, "Treasury Init: a market config of another mint", &|ix, _| ix.accounts[7] = meta(other_config, false, false), None, &custom(14));
    let not_market = Address::new_unique();
    c.svm.set_account(not_market, Account { lamports: rent(CONFIG), data: c.data(&m.config), owner: c.treasury, ..Default::default() }).unwrap();
    init_fail(c, r, "Treasury Init: a market config not owned by the market program", &|ix, _| ix.accounts[7] = meta(not_market, false, false), None, &custom(14));
    init_fail(c, r, "Treasury Init: a wSOL account that is not a token account", &|ix, _| ix.accounts[3] = meta(plain_sol, false, false), None, &custom(8));
    init_fail(c, r, "Treasury Init: a pool of another mint", &|ix, _| ix.accounts[9] = meta(foreign_pool.key, false, false), None, &custom(7));
    let ka = Keypair::new();
    let kak = ka.pubkey();
    init_fail(c, r, "Treasury Init: the authority signed (it could pass the allocation whatever its address)", &|ix, _| ix.accounts[2] = meta(kak, true, true), Some(&ka), &custom(8));
    let lean_of_other = c.ata(&TOKEN_2022, &m.mint, &Address::new_unique());
    init_fail(c, r, "Treasury Init: a $LEAN account of another owner", &|ix, _| ix.accounts[4] = meta(lean_of_other, false, false), None, &custom(8));
    init_fail(c, r, "Treasury Init: not the PDA's bump", &|ix, _| ix.data[1] = ix.data[1].wrapping_sub(1), None, "");

    // fees arrive: a SOL bounty of the official config released, 5% to the treasury config
    let base = c.u64_at(&t.tconfig, 272);
    let sponsor = c.wallet();
    let b = post_sol(c, &m, sponsor, c.now() + 10 * DAY, 100_000_000).unwrap();
    let prover = c.wallet();
    submit(c, &b, &prover, &prover.pubkey()).unwrap();
    award(c, &m, &b, &prover.pubkey(), 0).unwrap();
    c.set_now(c.now() + DELAY);
    c.send(&[release_sol_ix(c, &b.key, &prover.pubkey(), &t.tconfig, &b.sponsor.pubkey())], &[]).unwrap();
    r.check("Treasury: a released SOL bounty pays its 5% fee into the treasury config", c.lamports(&t.tconfig) == base + 5_000_000, format!("{} above base", c.lamports(&t.tconfig) - base));

    // buyback
    let amount = 4_000_000u64;
    let (ra, rb) = (c.u64_at(&t.pool.key, 208), c.u64_at(&t.pool.key, 216));
    let out = swap_out(ra, rb, amount, 100);
    r.refused("Buyback: over max_in", c.send(&[buyback_ix(c, &t, &m.mint, MAX_IN + 1, 1)], &[&t.buyback]), &custom(15));
    r.refused("Buyback: amount 0", c.send(&[buyback_ix(c, &t, &m.mint, 0, 1)], &[&t.buyback]), &custom(15));
    r.refused("Buyback: min_out 0", c.send(&[buyback_ix(c, &t, &m.mint, amount, 0)], &[&t.buyback]), &custom(15));
    r.refused("Buyback: more than the fees (would dip below base)", c.send(&[buyback_ix(c, &t, &m.mint, 5_000_001, 1)], &[&t.buyback]), &custom(17));
    let x = c.wallet();
    let mut ix = buyback_ix(c, &t, &m.mint, amount, 1);
    ix.accounts[0] = meta(x.pubkey(), true, false);
    r.refused("Buyback: signed by another key than the buyback authority", c.send(&[ix], &[&x]), &custom(6));
    let mut ix = buyback_ix(c, &t, &m.mint, amount, 1);
    ix.accounts[6] = meta(foreign_pool.key, false, true);
    r.refused("Buyback: another pool", c.send(&[ix], &[&t.buyback]), &custom(7));
    let mut ix = buyback_ix(c, &t, &m.mint, amount, 1);
    ix.accounts[4] = meta(lean_of_other, false, true);
    r.refused("Buyback: another $LEAN account", c.send(&[ix], &[&t.buyback]), &custom(7));
    let mut ix = buyback_ix(c, &t, &m.mint, amount, 1);
    ix.accounts[10] = meta(foreign_pool.vault_a, false, true);
    r.refused("Buyback: another vault (the AMM refuses)", c.send(&[ix], &[&t.buyback]), "");
    r.refused("Buyback: min_out above what the pool pays (the AMM refuses)", c.send(&[buyback_ix(c, &t, &m.mint, amount, out + 1)], &[&t.buyback]), "InvalidArgument");
    let ix = buyback_ix(c, &t, &m.mint, amount, out);
    c.record_ix("Buyback", &ix, &format!("{{\"buybackAuthority\":\"{}\",\"tconfig\":\"{}\",\"auth\":\"{}\",\"wsol\":\"{}\",\"leanAcct\":\"{}\",\"ammProgram\":\"{}\",\"pool\":\"{}\",\"ammAuth\":\"{}\",\"leanMint\":\"{}\",\"vaultIn\":\"{}\",\"vaultOut\":\"{}\",\"amount\":{amount},\"minOut\":{out}}}",
        t.buyback.pubkey(), t.tconfig, t.auth, t.wsol, t.lean_acct, t.amm, t.pool.key, t.pool.auth, m.mint, t.pool.vault_a, t.pool.vault_b));
    let before = (c.lamports(&t.tconfig), c.balance(&t.lean_acct), c.balance(&t.wsol));
    let res = c.send(&[ix], &[&t.buyback]);
    r.check("Buyback: fees → wSOL → the AMM pool → $LEAN in lean_acct, exactly the pool's quote; wSOL back to its rent",
        res.is_ok() && before.0 - c.lamports(&t.tconfig) == amount && c.balance(&t.lean_acct) - before.1 == out && c.balance(&t.wsol) == before.2
            && c.u64_at(&t.tconfig, 296) == c.now(), format!("{out} $LEAN for {amount} lamports; {res:?}").chars().take(160).collect());
    r.refused("Buyback: before interval has passed", c.send(&[buyback_ix(c, &t, &m.mint, 100_000, 1)], &[&t.buyback]), &custom(4));
    c.set_now(c.now() + INTERVAL);
    r.ok("Buyback: again once interval has passed", c.send(&[buyback_ix(c, &t, &m.mint, 100_000, 1)], &[&t.buyback]));

    // Set
    let ix = t_set_ix(c, &x.pubkey(), &t.tconfig, &x.pubkey(), &t.buyback.pubkey(), 1, 1);
    r.refused("Treasury Set: signed by another key than the admin", c.send(&[ix], &[&x]), &custom(6));
    let nb = c.wallet();
    let ix = t_set_ix(c, &t.admin.pubkey(), &t.tconfig, &t.admin.pubkey(), &nb.pubkey(), 2 * MAX_IN, 60);
    c.record_ix("TreasurySet", &ix, &format!("{{\"admin\":\"{}\",\"tconfig\":\"{}\",\"newAdmin\":\"{}\",\"buybackAuthority\":\"{}\",\"maxIn\":{},\"interval\":60}}",
        t.admin.pubkey(), t.tconfig, t.admin.pubkey(), nb.pubkey(), 2 * MAX_IN));
    r.ok("Treasury Set: same admin (repeated), a new buyback authority and limits", c.send(&[ix], &[&t.admin]));
    r.check("Treasury Set: recorded", c.key_at(&t.tconfig, 40) == nb.pubkey() && c.u64_at(&t.tconfig, 280) == 2 * MAX_IN && c.u64_at(&t.tconfig, 288) == 60, String::new());

    // Fund: a $LEAN bounty posted by the treasury admin, refund to the treasury's $LEAN account
    let lean_now = c.balance(&t.lean_acct);
    let tb = post_lean(c, &m, t.admin.insecure_clone(), Some((t.auth, t.lean_acct)), c.now() + 10 * DAY, 0).unwrap();
    let ix = fund_ix(c, &t, &tb, &m.mint, 1000);
    c.record_ix("Fund", &ix, &format!("{{\"admin\":\"{}\",\"tconfig\":\"{}\",\"auth\":\"{}\",\"leanAcct\":\"{}\",\"bounty\":\"{}\",\"vault\":\"{}\",\"leanMint\":\"{}\",\"amount\":1000}}",
        t.admin.pubkey(), t.tconfig, t.auth, t.lean_acct, tb.key, tb.vault, m.mint));
    let res = c.send(&[ix], &[&t.admin]);
    r.check("Fund: 1,000 $LEAN from the treasury into the bounty's vault", res.is_ok() && c.balance(&tb.vault) == 1000 && c.balance(&t.lean_acct) == lean_now - 1000, format!("{res:?}"));
    let w = c.wallet();
    let other_bounty = post_lean(c, &m, w, None, c.now() + 10 * DAY, 0).unwrap();
    r.refused("Fund: a bounty whose refund is not the treasury's", c.send(&[fund_ix(c, &t, &other_bounty, &m.mint, 10)], &[&t.admin]), &custom(7));
    let sol_b = post_sol(c, &m, t.admin.insecure_clone(), c.now() + 10 * DAY, 0).unwrap();
    let fake = Bounty { key: sol_b.key, sponsor: Keypair::new(), vault: tb.vault, vault_auth: tb.vault_auth, bump: 0, refund_to: t.lean_acct, refund_owner: t.auth };
    r.refused("Fund: a SOL bounty", c.send(&[fund_ix(c, &t, &fake, &m.mint, 10)], &[&t.admin]), &custom(9));
    let mut img = c.account(&tb.key);
    img.owner = c.amm;
    let foreign = Address::new_unique();
    c.svm.set_account(foreign, img).unwrap();
    let fake = Bounty { key: foreign, sponsor: Keypair::new(), vault: tb.vault, vault_auth: tb.vault_auth, bump: 0, refund_to: t.lean_acct, refund_owner: t.auth };
    r.refused("Fund: a bounty of another program", c.send(&[fund_ix(c, &t, &fake, &m.mint, 10)], &[&t.admin]), "IllegalOwner");
    let m2 = market(c, None);
    let mut img = c.account(&tb.key);
    img.data[16..48].copy_from_slice(m2.config.as_ref());
    let other_cfg = Address::new_unique();
    c.svm.set_account(other_cfg, img).unwrap();
    let fake = Bounty { key: other_cfg, sponsor: Keypair::new(), vault: tb.vault, vault_auth: tb.vault_auth, bump: 0, refund_to: t.lean_acct, refund_owner: t.auth };
    r.refused("Fund: a bounty of another market config", c.send(&[fund_ix(c, &t, &fake, &m.mint, 10)], &[&t.admin]), &custom(7));
    let ix = fund_ix(c, &t, &tb, &m.mint, 10);
    let mut bad = ix.clone();
    bad.accounts[0] = meta(x.pubkey(), true, false);
    r.refused("Fund: signed by another key than the admin", c.send(&[bad], &[&x]), &custom(6));
    c.send(&[refund_lean_ix(c, &tb, &m.mint, true)], &[&tb.sponsor]).unwrap();
    r.check("Fund: the cancelled treasury bounty refunds its $LEAN to the treasury", c.balance(&t.lean_acct) == lean_now && c.lamports(&tb.key) == 0, String::new());
    r.refused("Fund: a closed bounty", c.send(&[fund_ix(c, &t, &tb, &m.mint, 10)], &[&t.admin]), "IllegalOwner");

    // a stub in the AMM's place that takes nothing and pays nothing: the program's own min_out check refuses
    let skey = Keypair::new();
    let m3 = market(c, Some(skey.pubkey()));
    let spool = Address::new_unique();
    let mut pd = vec![0u8; 256];
    pd[0..8].copy_from_slice(b"LEANAMM1");
    pd[16..48].copy_from_slice(NATIVE_MINT.as_ref());
    pd[48..80].copy_from_slice(m3.mint.as_ref());
    c.svm.set_account(spool, Account { lamports: rent(256), data: pd, owner: c.stub, ..Default::default() }).unwrap();
    let stub = c.stub;
    let st = make_treasury(c, &skey, &m3.config, &m3.mint, stub, Pool { key: spool, auth: Address::new_unique(), vault_a: Address::new_unique(), vault_b: Address::new_unique() }).unwrap();
    c.fund(&st.tconfig, 5_000_000);
    let res = c.send(&[buyback_ix(c, &st, &m3.mint, 1_000_000, 1)], &[&st.buyback]);
    r.refused("Buyback: an AMM that pays less than min_out (a stub paying nothing): the program's own check refuses", res, &custom(16));
}

fn main() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let read = |p: &str| std::fs::read(root.join(p)).unwrap_or_else(|e| panic!("{p}: {e} (run make first)"));
    let (market, treasury, amm, stub) = (read("build/market.so"), read("build/treasury.so"), read("tests/programs/lean_amm.so"), read("build/amm_stub.so"));
    for so in [&market, &treasury] {
        assert_eq!(u32::from_le_bytes(so[48..52].try_into().unwrap()), 3, "not sBPF v3");
    }
    println!("market.so {} bytes, treasury.so {} bytes, lean_amm.so {} bytes\n", market.len(), treasury.len(), amm.len());
    let mut r = Report { passed: 0, failed: 0 };
    let mut c = Chain::new(&market, &treasury, &amm, &stub);
    config_tests(&mut r, &mut c);
    checker_rotation(&mut r, &mut c);
    post_tests(&mut r, &mut c);
    post_lean_tests(&mut r, &mut c);
    award_tests(&mut r, &mut c);
    release_tests(&mut r, &mut c);
    refund_tests(&mut r, &mut c);
    lean_flow(&mut r, &mut c);
    treasury_tests(&mut r, &mut c);
    if std::env::var("MAINNET_ELF").is_ok() { println!("token programs: mainnet's own builds\n"); }
    vaults::all(&mut r, &mut c, &root.join("farm/tests/fixtures"));
    redteam::run(&mut r, &mut c);
    // the second red team's tests (targeted cases, the alias matrix, the dispatch fuzz), with the outcomes of the fixed build
    rt2::run(&mut r, &mut c, &root.join("farm/tests/fixtures"));
    // the third red team's cases, with the outcomes of the fixed build (M2, L1, the zero key), and a random run of SetConfigs
    rt3::run(&mut r, &mut c, &root);
    if let Ok(path) = std::env::var("FIXTURES") {
        let body = format!("{{\"market\":\"{}\",\"treasury\":\"{}\",\"amm\":\"{}\",\"entries\":[\n{}\n]}}\n", c.market, c.treasury, c.amm, c.fx.join(",\n"));
        std::fs::write(&path, body).unwrap();
        println!("\nwrote {} fixtures to {path}", c.fx.len());
    }
    println!("\n{} passed, {} failed", r.passed, r.failed);
    std::process::exit(if r.failed == 0 { 0 } else { 1 });
}
