//! The third red team's cases (/home/ubuntu/vaults-redteam3/tests/src/rt3.rs), each turned to assert what the fixed
//! build does: M2 (a lowered delay holds key changes back until the old delay has passed: `hold`), L1 (a payee given
//! twice at Award, the checker's key or the config, is `BadPayee`; the config is refused at Submit), the zero key
//! refused as a new admin or checker, and the facts that stay (the stalemate of a copied admin key, DESIGN §10.5;
//! minimums read at Contribute, §10.12; a non-canonical base bump, which the page refuses). Plus a random run of
//! SetConfig sequences against the bound `keyWait_seq` proves of the model.
use super::*;
use super::vaults::{canonical, post_canonical_sol_ix, contribute, contribute_sol_ix, real_market, load_fixture, lean_wallet, LEAN};
use super::rt2::{lean_bounty, st, raw_token, release_lean_to};

fn setc(c: &Chain, admin: &Address, config: &Address, new_admin: &Address, checker: &Address, fee_vault: &Address, t: [u64; 5]) -> Instruction {
    let mut d = vec![1u8];
    for v in t { d.extend_from_slice(&v.to_le_bytes()); }
    Instruction { program_id: c.market, accounts: vec![meta(*admin, true, false), meta(*config, false, true), meta(*new_admin, false, false), meta(*checker, false, false), meta(*fee_vault, false, true)], data: d }
}
fn terms(delay: u64) -> [u64; 5] { [delay, GRACE, MIN_SOL, MIN_LEAN, TERM] }
fn initc(c: &Chain, admin: &Address, config: &Address, checker: &Address, fv: &Address, mint: &Address, delay: u64, base: Address, bump: u8) -> Instruction {
    let mut d = vec![0u8];
    for v in [delay, GRACE, MIN_SOL, MIN_LEAN, TERM] { d.extend_from_slice(&v.to_le_bytes()); }
    d.push(bump);
    Instruction { program_id: c.market, accounts: vec![meta(*admin, true, false), meta(*config, true, true), meta(*checker, false, false), meta(*fv, false, true), meta(*mint, false, false),
        meta(base, false, true), meta(SYSTEM, false, false)], data: d }
}
pub(super) fn market_with(c: &mut Chain, delay: u64) -> Result<Market, String> {
    let admin = c.wallet(); let checker = c.wallet(); let mint = c.lean_mint();
    let fee_vault = Address::new_unique(); c.fund(&fee_vault, SOL);
    let config = Keypair::new();
    let (base, bump) = canon_base(c, &config.pubkey());
    let ixs = [c.create_account(&c.payer.pubkey(), &config.pubkey(), CONFIG, &c.market), initc(c, &admin.pubkey(), &config.pubkey(), &checker.pubkey(), &fee_vault, &mint, delay, base, bump)];
    c.send(&ixs, &[&admin, &config])?;
    Ok(Market { admin, checker, config: config.pubkey(), fee_vault, mint })
}
fn kc(k: &Keypair) -> Keypair { k.insecure_clone() }

// ------------------------------------------------------------------ A: the floor, in both builds
fn floor(r: &mut Report, c: &mut Chain, root: &std::path::Path) {
    println!("\n---- A: the delay floor in the two .so files ----");
    r.refused("A mainnet build: InitConfig(delay = 172,799) is refused", market_with(c, 172_799).map(|_| vec![]), "Custom(14)");
    r.check("A mainnet build: InitConfig(delay = 172,800) is accepted", market_with(c, 172_800).is_ok(), String::new());
    r.refused("A mainnet build: InitConfig(delay = 30 days + 1) is refused", market_with(c, 30 * DAY + 1).map(|_| vec![]), "Custom(14)");
    let m = market_with(c, 172_800).unwrap();
    let (a, ch, fv) = (m.admin.pubkey(), m.checker.pubkey(), m.fee_vault);
    r.refused("A mainnet build: SetConfig(delay = 172,799) is refused", c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(172_799))], &[&m.admin]), "Custom(14)");
    r.refused("A mainnet build: SetConfig(delay = 0) is refused", c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(0))], &[&m.admin]), "Custom(14)");
    r.refused("A mainnet build: one transaction SetConfig(delay 30) then SetConfig(delay 2 d) is refused whole", c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(30)), setc(c, &a, &m.config, &a, &ch, &fv, terms(172_800))], &[&m.admin]), "Custom(14)");
    r.check("A the config's delay is still 172,800", c.u64_at(&m.config, 144) == 172_800, String::new());
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 30 * DAY, SOL).unwrap();
    r.check("A a bounty posted copies delay 172,800 (offset 200)", c.u64_at(&b.key, 200) == 172_800, format!("{}", c.u64_at(&b.key, 200)));
    r.ok("A SetConfig(delay = 30 d) accepted", c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(30 * DAY))], &[&m.admin]));
    r.check("A the earlier bounty keeps 172,800", c.u64_at(&b.key, 200) == 172_800, String::new());
    // the devnet build, on a chain of its own
    let read = |p: &str| std::fs::read(root.join(p)).unwrap();
    let (mk, dv) = (read("build/market.so"), read("build/market-devnet.so"));
    let diff: Vec<usize> = (0..mk.len()).filter(|i| mk[*i] != dv[*i]).collect();
    r.check("A the two builds have one length and differ in 6 bytes: two 32-bit immediates 172800 -> 30", mk.len() == dv.len() && diff == vec![4740, 4741, 4742, 5276, 5277, 5278]
        && mk[4740..4744] == 172_800u32.to_le_bytes() && dv[4740..4744] == 30u32.to_le_bytes() && mk[5276..5280] == 172_800u32.to_le_bytes() && dv[5276..5280] == 30u32.to_le_bytes(), format!("{diff:?}"));
    let mut d = Chain::new(&dv, &read("build/treasury.so"), &read("tests/programs/lean_amm.so"), &read("build/amm_stub.so"));
    r.refused("A devnet build: InitConfig(delay = 29) is refused", market_with(&mut d, 29).map(|_| vec![]), "Custom(14)");
    r.check("A devnet build: InitConfig(delay = 30) is accepted", market_with(&mut d, 30).is_ok(), String::new());
}

// ------------------------------------------------------------------ B/C/D: pending admin and checker
fn handover(r: &mut Report, c: &mut Chain) {
    println!("\n---- B: a config that advertises 30 days: the wait a thief really faces ----");
    let m = market_with(c, 30 * DAY).unwrap();
    let (a, ch, fv) = (m.admin.pubkey(), m.checker.pubkey(), m.fee_vault);
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 300 * DAY, SOL).unwrap();
    let alice = c.wallet();
    contribute(c, &m, &b, &alice, None, 5 * SOL).unwrap();
    r.check("B the vault records a 30-day veto window", c.u64_at(&b.key, 200) == 30 * DAY, String::new());
    let thief_admin = c.wallet(); let thief_checker = c.wallet();
    let (ta, tc) = (thief_admin.pubkey(), thief_checker.pubkey());
    let t0 = c.now();
    // the thief holds a copy of the admin key
    let res = c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(2 * DAY)), setc(c, &a, &m.config, &ta, &tc, &fv, terms(2 * DAY))], &[&m.admin]);
    r.ok("B one transaction: SetConfig(delay 30 d -> 2 d, same keys), SetConfig(thief's checker, thief's admin)", res);
    let (nf, af) = (c.u64_at(&m.config, 192), c.u64_at(&m.config, 256));
    r.check("M2 B: both are due at now + 30 days, the delay in force when the first SetConfig was sent (lowering first no longer undoes max(old, new)); hold = now + 30 d", nf == t0 + 30 * DAY && af == t0 + 30 * DAY && c.u32_at(&m.config, 140) as u64 == t0 + 30 * DAY, format!("next_from-t0={} admin_from-t0={}", nf - t0, af - t0));
    r.check("M2 B: the delay for bounties posted afterwards is 2 days at once", c.u64_at(&m.config, 144) == 2 * DAY, String::new());
    // boundary
    println!("\n---- C: the instant of handover ----");
    c.set_now(af - 1);
    r.refused("C at admin_from - 1: the pending admin's SetConfig is refused", c.send(&[setc(c, &ta, &m.config, &ta, &tc, &fv, terms(2 * DAY))], &[&thief_admin]), "Custom(6)");
    let commit = commitment(&b.key, &ta, b"x");
    r.ok("C at admin_from - 1: anyone submits (the thief, payee itself)", c.send(&[submit_ix(c, &ta, &b.key, &ta, &commit)], &[&thief_admin]));
    r.refused("C at next_from - 1: the pending checker's Award is refused", c.send(&[award_ix(c, &tc, &m.config, &b.key, &ta, 0, &commit, &[1; 32])], &[&thief_checker]), "Custom(5)");
    let snap = c.svm.clone();
    c.set_now(af);
    r.refused("C at admin_from exactly: the old admin's SetConfig (taking it back) is refused", c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(2 * DAY))], &[&m.admin]), "Custom(6)");
    r.refused("C at next_from exactly: the old checker's Award is refused", c.send(&[award_ix(c, &ch, &m.config, &b.key, &ta, 0, &commit, &[1; 32])], &[&m.checker]), "Custom(5)");
    r.ok("C at next_from exactly: the thief's checker awards to the thief", c.send(&[award_ix(c, &tc, &m.config, &b.key, &ta, 0, &commit, &[1; 32])], &[&thief_checker]));
    r.refused("C the old admin key can no longer veto, from the same second on (the handover is in force)", c.send(&[veto_ix(c, &a, &m.config, &b.key)], &[&m.admin]), "Custom(6)");
    c.set_now(af + 29 * DAY);
    r.refused("C 29 days into the vault's 30-day veto window the old admin key still cannot veto", c.send(&[veto_ix(c, &a, &m.config, &b.key)], &[&m.admin]), "Custom(6)");
    c.set_now(af + 30 * DAY - 1);
    r.refused("C Release one second before award + the vault's delay is refused", c.send(&[release_sol_ix(c, &b.key, &ta, &fv, &b.sponsor.pubkey())], &[]), "Custom(4)");
    c.set_now(af + 30 * DAY);
    let before = c.lamports(&ta);
    let res = c.send(&[release_sol_ix(c, &b.key, &ta, &fv, &b.sponsor.pubkey())], &[]);
    r.check("C uncountered: the thief is paid at t0 + 30 d + the vault's own delay (30 d); the owner had the first 30 days to act", res.is_ok() && c.lamports(&ta) > before + 5 * SOL && af == t0 + 30 * DAY, format!("{res:?} total wait {} s", af + 30 * DAY - t0));
    // the counter
    c.svm = snap;
    c.set_now(af - 1);
    r.ok("D at admin_from - 1 the owner names the keys in force again", c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(2 * DAY))], &[&m.admin]));
    r.check("D both pending keys are cleared", c.u64_at(&m.config, 192) == 0 && c.u64_at(&m.config, 256) == 0, String::new());
    let res = c.send(&[setc(c, &a, &m.config, &ta, &tc, &fv, terms(2 * DAY))], &[&m.admin]);
    r.check("D the thief (same key) names them again in the next second: a new wait (2 d, the hold being past) starts, and so on (the stalemate of DESIGN §10.5)", res.is_ok() && c.u64_at(&m.config, 256) == af - 1 + 2 * DAY, String::new());
    // shorten / restart
    let t = c.now();
    c.set_now(t + DAY);
    c.send(&[setc(c, &a, &m.config, &ta, &tc, &fv, terms(2 * DAY))], &[&m.admin]).unwrap();
    r.check("D the same change sent again a day later keeps its time", c.u64_at(&m.config, 256) == t + 2 * DAY && c.u64_at(&m.config, 192) == t + 2 * DAY, String::new());
    let other = Address::new_unique();
    c.send(&[setc(c, &a, &m.config, &other, &tc, &fv, terms(2 * DAY))], &[&m.admin]).unwrap();
    r.check("D another admin named: its wait starts anew (now + 2 d); the pending checker keeps its time", c.u64_at(&m.config, 256) == t + 3 * DAY && c.u64_at(&m.config, 192) == t + 2 * DAY, String::new());
    // raise then lower in one transaction, with a pending key
    let res = c.send(&[setc(c, &a, &m.config, &other, &tc, &fv, terms(30 * DAY)), setc(c, &a, &m.config, &other, &tc, &fv, terms(2 * DAY))], &[&m.admin]);
    r.check("D delay raised and lowered in one transaction leaves the pending times as they were", res.is_ok() && c.u64_at(&m.config, 256) == t + 3 * DAY && c.u64_at(&m.config, 192) == t + 2 * DAY, String::new());
    // the minimum is read live
    println!("\n---- H: what SetConfig changes for vaults already open ----");
    let bob = c.wallet();
    let res = c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, [2 * DAY, GRACE, u64::MAX, u64::MAX, TERM])], &[&m.admin]);
    r.ok("H SetConfig(min_sol = u64::MAX)", res);
    r.refused("L2 H: Contribute to a vault that was open before is refused under the new minimum: the minimums are read at Contribute (DESIGN §10.12 says so: the admin can stop contributions to open vaults, never move what is in them)", contribute(c, &m, &b, &bob, None, 5 * SOL).map(|_| vec![]), "Custom(18)");
}

// ------------------------------------------------------------------ E: canonical addresses
fn sys_seed_ix(tag: u32, from: Option<&Address>, account: &Address, base: &Address, seed: &[u8], lamports: Option<u64>, space: Option<u64>, owner: &Address) -> Instruction {
    let mut d = tag.to_le_bytes().to_vec();
    d.extend_from_slice(base.as_ref());
    d.extend_from_slice(&(seed.len() as u64).to_le_bytes());
    d.extend_from_slice(seed);
    if let Some(l) = lamports { d.extend_from_slice(&l.to_le_bytes()); }
    if let Some(s) = space { d.extend_from_slice(&s.to_le_bytes()); }
    d.extend_from_slice(owner.as_ref());
    let mut accounts = vec![];
    if let Some(f) = from { accounts.push(meta(*f, true, true)); }
    accounts.push(meta(*account, false, true));
    accounts.push(meta(*base, false, false));
    Instruction { program_id: SYSTEM, accounts, data: d }
}
fn seed_of(kind: u8, h: &[[u8; 32]; 4]) -> [u8; 32] { let mut s = sha(&[&[kind], &h[0], &h[1], &h[2], &h[3]]); for b in s.iter_mut() { *b &= 0x7f; } s }
fn rnd(x: &mut u64) -> [[u8; 32]; 4] {
    let mut h = [[0u8; 32]; 4];
    for k in h.iter_mut() { for b in k.iter_mut() { *x ^= *x << 13; *x ^= *x >> 7; *x ^= *x << 17; *b = *x as u8; } }
    h
}
pub(super) fn post_canon_lean(c: &mut Chain, m: &Market, s: &Keypair, h: &[[u8; 32]; 4]) -> (Vec<Instruction>, Address, Address, Address) {
    let (bounty, _) = canonical(c, &m.config, 1, h);
    let (vault_auth, bump) = Address::find_program_address(&[b"vlt1", bounty.as_ref()], &c.market);
    let vault = Chain::ata_address(&TOKEN_2022, &m.mint, &vault_auth);
    let sp = s.pubkey();
    let post = Instruction { program_id: c.market, accounts: vec![meta(sp, true, false), meta(bounty, false, true), meta(m.config, false, false), meta(SYSTEM, false, false), meta(canon_base(c, &m.config).0, false, false),
        meta(sp, false, false), meta(vault, false, false), meta(vault_auth, false, true)], data: post_data_of(1, bump, 0, h, 0) };
    (vec![c.transfer(&sp, &bounty, rent(BOUNTY)), c.create_ata(&TOKEN_2022, &m.mint, &vault_auth), post], bounty, vault, vault_auth)
}
fn canon(r: &mut Report, c: &mut Chain, real: &Market) {
    println!("\n---- E: the canonical address (System 'with seed', base = PDA [\"cbs1\", config, bump]) ----");
    let m = market(c, None);
    let (base, bump) = canon_base(c, &m.config);
    r.check("E the config records canon_base = find_program_address([\"cbs1\", config]) and its bump", c.key_at(&m.config, 264) == base && c.data(&m.config)[137] == bump, String::new());
    let h = HASHES;
    let seed = seed_of(0, &h);
    let (addr, _) = canonical(c, &m.config, 0, &h);
    let att = c.wallet(); let at = att.pubkey();
    // squatting through the System program without the base's signature
    r.refused("E squat: System CreateAccountWithSeed at the canonical address (base not a signer) is refused", c.send(&[sys_seed_ix(3, Some(&at), &addr, &base, &seed, Some(rent(BOUNTY)), Some(464), &c.market)], &[&att]), "MissingRequiredSignature");
    r.refused("E squat: System AllocateWithSeed is refused", c.send(&[sys_seed_ix(9, None, &addr, &base, &seed, None, Some(464), &c.market)], &[]), "MissingRequiredSignature");
    r.refused("E squat: System AssignWithSeed is refused", c.send(&[sys_seed_ix(10, None, &addr, &base, &seed, None, None, &c.market)], &[]), "MissingRequiredSignature");
    // a second config trying to use the first one's base
    let cfg2 = Keypair::new();
    let ixs = [c.create_account(&c.payer.pubkey(), &cfg2.pubkey(), CONFIG, &c.market), initc(c, &at, &cfg2.pubkey(), &Address::new_unique(), &m.fee_vault, &m.mint, DELAY, base, bump)];
    r.refused("E InitConfig of a second config naming the first config's base is refused", c.send(&ixs, &[&att, &cfg2]), "");
    let m2 = market(c, None);
    let mut ix = post_canonical_sol_ix(c, &at, &m2.config, &h);
    ix.accounts[1].pubkey = addr; ix.accounts[4].pubkey = base;
    r.refused("E Post under config 2 at config 1's canonical address with config 1's base is refused", c.send(&[c.transfer(&at, &addr, rent(BOUNTY)), ix], &[&att]), "Custom(7)");
    let mut ix = post_canonical_sol_ix(c, &at, &m.config, &h);
    ix.accounts[2].pubkey = m2.config;
    r.refused("E Post naming config 2 but config 1's base and address is refused", c.send(&[c.transfer(&at, &addr, rent(BOUNTY)), ix], &[&att]), "Custom(7)");
    // a non-canonical bump for the base
    let cfg3 = Keypair::new();
    let mut alt = None;
    for b in (0..bump).rev() { if let Ok(a) = Address::create_program_address(&[b"cbs1", cfg3.pubkey().as_ref(), &[b]], &c.market) { alt = Some((a, b)); break; } }
    let (abase, ab) = { let (fb, fbump) = canon_base(c, &cfg3.pubkey()); let _ = fb; alt.filter(|x| x.1 != fbump).unwrap_or_else(|| {
        let mut o = None; for b in (0..fbump).rev() { if let Ok(a) = Address::create_program_address(&[b"cbs1", cfg3.pubkey().as_ref(), &[b]], &c.market) { o = Some((a, b)); break; } } o.unwrap() }) };
    let ixs = [c.create_account(&c.payer.pubkey(), &cfg3.pubkey(), CONFIG, &c.market), initc(c, &at, &cfg3.pubkey(), &Address::new_unique(), &m.fee_vault, &m.mint, DELAY, abase, ab)];
    let res = c.send(&ixs, &[&att, &cfg3]);
    println!("     (non-canonical base bump {ab} vs canonical {}: {res:?})", canon_base(c, &cfg3.pubkey()).1);
    r.check("E InitConfig takes a base with a bump that is not the one find_program_address gives (the program cannot check that; the config records the base it proved, and the site refuses such a config: verify.js checkConfig)", res.is_ok() && c.key_at(&cfg3.pubkey(), 264) == abase && abase != canon_base(c, &cfg3.pubkey()).0, format!("{res:?}"));
    // lamports sent beforehand are the first poster's
    let donor = c.wallet();
    c.send(&[c.transfer(&donor.pubkey(), &addr, 3 * SOL)], &[&donor]).unwrap();
    let before = c.lamports(&at);
    let res = c.send(&[post_canonical_sol_ix(c, &at, &m.config, &h), refund_sol_ix(c, &addr, &at, true)], &[&att]);
    r.check("E lamports at a canonical address before it is posted are the first poster's (its base): Post + cancel in one transaction takes them (no one sends them but by a plain transfer, DESIGN §10.7)", res.is_ok() && c.lamports(&at) == before + 3 * SOL && c.lamports(&addr) == 0, format!("{res:?} gain {}", c.lamports(&at) as i128 - before as i128));
    // random statements: the address formula, both kinds, zero bytes in the seed
    let mut x = 0x9e3779b97f4a7c15u64; let (mut okc, mut zero, mut n) = (0, 0, 0);
    for i in 0..120 {
        let h = rnd(&mut x); let kind = (i % 2) as u8; n += 1;
        if seed_of(kind, &h).iter().any(|b| *b == 0) { zero += 1; }
        let s = c.wallet();
        let (a, _) = canonical(c, &m.config, kind, &h);
        let res = if kind == 0 { c.send(&[c.transfer(&s.pubkey(), &a, rent(BOUNTY)), post_canonical_sol_ix(c, &s.pubkey(), &m.config, &h)], &[&s]) }
            else { let (ixs, ..) = post_canon_lean(c, &m, &s, &h); c.send(&ixs, &[&s]) };
        if res.is_ok() && st(c, &a) == 1 && c.account(&a).owner == c.market && c.data(&a).len() == 464 && c.data(&a)[208..336] == h.concat()[..] { okc += 1; } else { println!("     case {i}: {res:?}"); }
    }
    r.check("E 120 random statements (SOL and $LEAN): Post makes the bounty at sha256(base ‖ seed&0x7f ‖ program), seeds with NUL bytes included", okc == n && zero > 0, format!("{okc}/{n}, {zero} seeds had a 0x00 byte"));
    // wrong kind in the seed; expiry not 0
    let h2 = rnd(&mut x);
    let (a0, _) = canonical(c, &m.config, 0, &h2);
    let s = c.wallet();
    let (mut ixs, ..) = post_canon_lean(c, &m, &s, &h2);
    ixs[0] = c.transfer(&s.pubkey(), &a0, rent(BOUNTY)); ixs[2].accounts[1].pubkey = a0;
    r.refused("E a $LEAN Post at the SOL statement's canonical address is refused (kind is in the seed)", c.send(&ixs, &[&s]), "Custom(7)");
    // canonical $LEAN alias pairs
    let h3 = rnd(&mut x);
    let s = c.wallet();
    let (ixs, ..) = post_canon_lean(c, &m, &s, &h3);
    let (mut through, mut tried) = (vec![], 0);
    for i in 0..8 { for j in 0..8 { if i == j { continue; }
        let snap = c.svm.clone();
        let mut v = ixs.clone();
        let src = v[2].accounts[i].clone();
        v[2].accounts[j].pubkey = src.pubkey; if src.pubkey != s.pubkey() { v[2].accounts[j].is_signer = false; } else { v[2].accounts[j].is_signer = v[2].accounts[j].is_signer || j == 0; }
        tried += 1;
        let res = c.send(&v, &[&s]);
        if res.is_ok() { through.push((i, j)); }
        c.svm = snap;
    } }
    r.check("E canonical $LEAN Post, every account replaced by every other (56 pairs): only refund_owner := sponsor (the described repeat) goes through", through.iter().all(|p| *p == (0, 5) || *p == (5, 0)), format!("{tried} tried, through: {through:?} ((5,0) is the same described repeat: refund_owner is the sponsor here)"));
    // the zombie of a closed canonical bounty
    let h4 = rnd(&mut x);
    let (a4, _) = canonical(c, &m.config, 0, &h4);
    let s1 = c.wallet(); let s2 = c.wallet();
    c.send(&[c.transfer(&s1.pubkey(), &a4, rent(BOUNTY)), post_canonical_sol_ix(c, &s1.pubkey(), &m.config, &h4)], &[&s1]).unwrap();
    let res = c.send(&[refund_sol_ix(c, &a4, &s1.pubkey(), true), c.transfer(&s1.pubkey(), &a4, 1)], &[&s1]);
    r.refused("E a cancel followed by a 1-lamport transfer to the emptied account in the same transaction fails (rent)", res, "");
    let res = c.send(&[refund_sol_ix(c, &a4, &s1.pubkey(), true), c.transfer(&s1.pubkey(), &a4, rent(BOUNTY))], &[&s1]);
    r.check("E cancel + a rent-sized transfer in one transaction leaves a zeroed 464-byte account of the program", res.is_ok() && c.data(&a4).len() == 464 && c.data(&a4).iter().all(|b| *b == 0) && c.account(&a4).owner == c.market, format!("{res:?}"));
    let res = c.send(&[post_canonical_sol_ix(c, &s2.pubkey(), &m.config, &h4)], &[&s2]);
    r.check("E and anyone posts the statement there again (it becomes that poster's base)", res.is_ok() && c.key_at(&a4, 48) == s2.pubkey() && c.u64_at(&a4, 448) == 0, format!("{res:?}"));
    let _ = real;
}

// ------------------------------------------------------------------ F/G: payees, nothing to pay
fn payees(r: &mut Report, c: &mut Chain, real: &Market) {
    println!("\n---- F: payees between Submit, Award and Release ----");
    let m = market(c, None);
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 30 * DAY, SOL).unwrap();
    let alice = c.wallet();
    contribute(c, &m, &b, &alice, None, SOL).unwrap();
    let p = c.wallet();
    let ck = m.checker.pubkey();
    let res = submit(c, &b, &p, &ck);
    let idx = c.u32_at(&b.key, 12).wrapping_sub(1);
    let aw = award(c, &m, &b, &ck, idx);
    r.check("L1 F: SOL payee = the checker's key: Submit takes it (Submit cannot know the checker, which may change); Award refuses it as BadPayee", res.is_ok() && aw.as_ref().err().is_some_and(|e| e.contains("Custom(11)")), format!("submit {res:?} award {aw:?}"));
    r.refused("L1 F: SOL payee = the config account: Submit refuses it (BadPayee)", submit(c, &b, &p, &m.config).map(|_| vec![]), "Custom(11)");
    r.check("F the bounty is still open", st(c, &b.key) == 1, String::new());
    // $LEAN: 'none yet' at Submit, a token account before Award
    let lb = lean_bounty(c, real, c.now() + 30 * DAY, 5_000_000);
    let payee = Keypair::new();
    let res = submit(c, &lb, &p, &payee.pubkey());
    r.ok("F $LEAN: Submit with a payee address that has no account yet", res);
    let snap = c.svm.clone();
    let ixs = [c.create_account(&c.payer.pubkey(), &payee.pubkey(), 165, &TOKEN_2022), super::rt2::tok_init3(&payee.pubkey(), &real.mint, &p.pubkey())];
    c.send(&ixs, &[&payee]).unwrap();
    r.refused("F the payee's own key turns the address into a token account before Award: Award is refused (bad payee), nothing locked", award(c, real, &lb, &payee.pubkey(), 0), "Custom(11)");
    r.check("F the bounty stays open", st(c, &lb.key) == 1, String::new());
    c.svm = snap;
    award(c, real, &lb, &payee.pubkey(), 0).unwrap();
    let ixs = [c.create_account(&c.payer.pubkey(), &payee.pubkey(), 165, &TOKEN_2022), super::rt2::tok_init3(&payee.pubkey(), &real.mint, &p.pubkey())];
    c.send(&ixs, &[&payee]).unwrap();
    c.set_now(c.now() + DELAY + 1);
    let to = raw_token(c, &real.mint, &payee.pubkey()).unwrap();
    let res = c.send(&[release_lean_to(c, &lb, &to, &real.mint)], &[]);
    r.check("F after Award the payee's keyholder turns it into a token account: Release still pays (into an account 'owned' by that address: the winner's own loss, no lock for others)", res.is_ok() && c.balance(&to) == 5_000_000, format!("{res:?}"));
    // a third party cannot change a wallet's owner: sending lamports leaves it System-owned
    let lb2 = lean_bounty(c, real, c.now() + 30 * DAY, 5_000_000);
    let w = Keypair::new();
    submit(c, &lb2, &p, &w.pubkey()).unwrap();
    c.fund(&w.pubkey(), 1);
    c.send(&[c.transfer(&p.pubkey(), &w.pubkey(), SOL)], &[&p]).unwrap();
    r.ok("F a third party sending lamports to the 'none yet' payee does not stop the Award", award(c, real, &lb2, &w.pubkey(), 0));

    println!("\n---- G: nothing to pay ----");
    let lb = lean_bounty(c, real, c.now() + 30 * DAY, 0);
    let w = c.wallet();
    super::rt2::win(c, real, &lb, &w.pubkey()).unwrap();
    let junk = Address::new_unique();
    let before = c.lamports(&lb.sponsor.pubkey());
    let (rb, rv) = (c.lamports(&lb.key), c.lamports(&lb.vault));
    let res = c.send(&[release_lean_to(c, &lb, &junk, &real.mint)], &[]);
    r.check("G an awarded $LEAN bounty with an empty vault: Release with any 'to' closes it, both rents to the sponsor", res.is_ok() && c.lamports(&lb.sponsor.pubkey()) == before + rb + rv && c.lamports(&lb.key) == 0 && c.lamports(&lb.vault) == 0, format!("{res:?}"));
    let lb = lean_bounty(c, real, c.now() + 30 * DAY, 1);
    super::rt2::win(c, real, &lb, &w.pubkey()).unwrap();
    r.refused("G with one unit in the vault the same Release is refused: the destination is checked whenever something is paid", c.send(&[release_lean_to(c, &lb, &junk, &real.mint)], &[]), "Custom(7)");
    // somebody adds one unit to an 'empty' awarded vault just before a Release that named no token account
    let lb = lean_bounty(c, real, c.now() + 30 * DAY, 0);
    let (dora, da) = lean_wallet(c, real, 10);
    super::rt2::win(c, real, &lb, &w.pubkey()).unwrap();
    c.send(&[c.transfer_checked(&TOKEN_2022, &da, &real.mint, &lb.vault, &dora.pubkey(), 1, 6)], &[&dora]).unwrap();
    let r1 = c.send(&[release_lean_to(c, &lb, &junk, &real.mint)], &[]);
    let to = raw_token(c, &real.mint, &w.pubkey()).unwrap();
    let r2 = c.send(&[release_lean_to(c, &lb, &to, &real.mint)], &[]);
    r.check("G one unit sent to an empty awarded vault makes the account-less Release fail; a Release naming an account of the winner's goes through (delay only)", r1.is_err() && r2.is_ok(), format!("{r1:?} {r2:?}"));

    println!("\n---- I: a second config (anyone can make one) against the first config's vault ----");
    let evil = market(c, None);
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 30 * DAY, SOL).unwrap();
    submit(c, &b, &p, &p.pubkey()).unwrap();
    let commit = commitment(&b.key, &p.pubkey(), b"archive");
    r.refused("I Award with another config (its own checker signs) is refused", c.send(&[award_ix(c, &evil.checker.pubkey(), &evil.config, &b.key, &p.pubkey(), 0, &commit, &[7; 32])], &[&evil.checker]), "Custom(7)");
    award(c, &m, &b, &p.pubkey(), 0).unwrap();
    r.refused("I Veto with another config (its own admin signs) is refused", c.send(&[veto_ix(c, &evil.admin.pubkey(), &evil.config, &b.key)], &[&evil.admin]), "Custom(7)");
    let rk = Keypair::new();
    let ixs = [c.create_account(&p.pubkey(), &rk.pubkey(), RECEIPT, &c.market), contribute_sol_ix(c, &p.pubkey(), &b.key, &rk.pubkey(), &evil.config, MIN_SOL)];
    r.refused("I Contribute naming another config is refused", c.send(&ixs, &[&p, &rk]), "");
    // an account of another size / magic as config
    let fake = Keypair::new();
    c.svm.set_account(fake.pubkey(), Account { lamports: SOL, data: { let mut d = c.data(&m.config); d[7] = b'2'; d }, owner: c.market, ..Default::default() }).unwrap();
    let s = c.wallet();
    let bk = Keypair::new();
    let ixs = [c.create_account(&s.pubkey(), &bk.pubkey(), BOUNTY, &c.market), post_sol_ix(c, &s.pubkey(), &bk.pubkey(), &fake.pubkey(), c.now() + DAY)];
    r.refused("I Post under an account with the magic LPMCONF2 (program-owned, 296 bytes) is refused", c.send(&ixs, &[&s, &bk]), "Custom(14)");
    let mut d = c.data(&m.config); d.truncate(264);
    c.svm.set_account(fake.pubkey(), Account { lamports: SOL, data: d, owner: c.market, ..Default::default() }).unwrap();
    let ixs = [c.create_account(&s.pubkey(), &bk.pubkey(), BOUNTY, &c.market), post_sol_ix(c, &s.pubkey(), &bk.pubkey(), &fake.pubkey(), c.now() + DAY)];
    r.refused("I Post under a 264-byte program-owned config is refused", c.send(&ixs, &[&s, &bk]), "InvalidAccountData");
    c.svm.set_account(fake.pubkey(), Account { lamports: SOL, data: c.data(&m.config), owner: Address::new_unique(), ..Default::default() }).unwrap();
    let ixs = [c.create_account(&s.pubkey(), &bk.pubkey(), BOUNTY, &c.market), post_sol_ix(c, &s.pubkey(), &bk.pubkey(), &fake.pubkey(), c.now() + DAY)];
    r.refused("I Post under a byte-identical config owned by another program is refused", c.send(&ixs, &[&s, &bk]), "IllegalOwner");
}


// ------------------------------------------------------------------ J: a stolen admin key while the owner holds it too
fn stalemate(r: &mut Report, c: &mut Chain, real: &Market) {
    println!("\n---- J: a copy of the admin key against its owner ----");
    let m = market_with(c, 2 * DAY).unwrap();
    let (a, ch, fv) = (m.admin.pubkey(), m.checker.pubkey(), m.fee_vault);
    let thief = kc(&m.admin);
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 60 * DAY, SOL).unwrap();
    let alice = c.wallet();
    contribute(c, &m, &b, &alice, None, 3 * SOL).unwrap();
    // the owner tries to rotate the admin away from the stolen key
    let fresh = c.wallet(); let fa = fresh.pubkey();
    c.send(&[setc(c, &a, &m.config, &fa, &ch, &fv, terms(2 * DAY))], &[&m.admin]).unwrap();
    r.check("J the owner names a fresh admin key: pending for 2 days", c.key_at(&m.config, 224) == fa, String::new());
    c.set_now(c.now() + 60);
    c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(2 * DAY))], &[&thief]).unwrap();
    r.check("M1 J: the thief (same key) names the admin in force again one minute later: the owner's rotation is cancelled (DESIGN §10.5: the stalemate; the upgrade authority ends it)", c.u64_at(&m.config, 256) == 0 && c.key_at(&m.config, 8) == a, String::new());
    let tk = c.wallet(); let tka = tk.pubkey(); let tc = c.wallet();
    c.send(&[setc(c, &a, &m.config, &tka, &tc.pubkey(), &fv, terms(2 * DAY))], &[&thief]).unwrap();
    let due = c.u64_at(&m.config, 256);
    c.set_now(due - 1);
    c.send(&[setc(c, &a, &m.config, &fa, &ch, &fv, terms(2 * DAY))], &[&m.admin]).unwrap();
    r.check("J ...and the owner, at the last second, replaces the thief's pending admin with its own fresh key (wait restarts: now + 2 d)", c.key_at(&m.config, 224) == fa && c.u64_at(&m.config, 256) == due - 1 + 2 * DAY && c.u64_at(&m.config, 192) == 0, format!("next_from {}", c.u64_at(&m.config, 192)));
    c.set_now(c.now() + 2 * DAY - 1);
    c.send(&[setc(c, &a, &m.config, &tka, &tc.pubkey(), &fv, terms(2 * DAY))], &[&thief]).unwrap();
    r.check("M1 J ...and the thief replaces it back one second before it is due: neither side completes a rotation while the other watches (DESIGN §10.5: only the upgrade authority ends it)", c.key_at(&m.config, 224) == tka && c.key_at(&m.config, 8) == a, String::new());
    // meanwhile the thief vetoes every honest award
    let p = c.wallet();
    submit(c, &b, &p, &p.pubkey()).unwrap();
    let idx = c.u32_at(&b.key, 12) - 1;
    award(c, &m, &b, &p.pubkey(), idx).unwrap();
    r.ok("J meanwhile the thief vetoes the honest checker's award (it holds the admin key in force)", c.send(&[veto_ix(c, &a, &m.config, &b.key)], &[&thief]));
    r.check("J ...the bounty is OPEN again; repeated for every award until expiry: no honest payout while the thief is active", st(c, &b.key) == 1, String::new());

    println!("\n---- K: an admin (or checker) named as the System program: nobody can sign for it ----");
    let m = market_with(c, 2 * DAY).unwrap();
    let (a, ch, fv) = (m.admin.pubkey(), m.checker.pubkey(), m.fee_vault);
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 60 * DAY, SOL).unwrap();
    let nobody = Address::new_unique();
    r.refused("K SetConfig naming the System program's id (32 zero bytes) as the next admin is refused (BadConfig)", c.send(&[setc(c, &a, &m.config, &SYSTEM, &ch, &fv, terms(2 * DAY))], &[&m.admin]), "Custom(14)");
    r.refused("K ...and as the next checker", c.send(&[setc(c, &a, &m.config, &a, &SYSTEM, &fv, terms(2 * DAY))], &[&m.admin]), "Custom(14)");
    r.check("K nothing is pending after them", c.u64_at(&m.config, 192) == 0 && c.u64_at(&m.config, 256) == 0, String::new());
    // a key nobody holds cannot be told from one somebody holds: that one is the admin's to avoid (the watchdog alerts)
    let res = c.send(&[setc(c, &a, &m.config, &a, &nobody, &fv, terms(2 * DAY))], &[&m.admin]);
    r.check("K a key nobody holds as the next checker is taken (no program can tell); it is pending for the delay, and the admin in force takes it back", res.is_ok() && c.key_at(&m.config, 160) == nobody
        && c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(2 * DAY))], &[&m.admin]).is_ok() && c.u64_at(&m.config, 192) == 0, format!("{res:?}"));
    let _ = b;

    println!("\n---- L: payees the program takes at Submit and Award but nobody can use ----");
    let m = market(c, None);
    let s = c.wallet();
    let b = post_sol(c, &m, s, c.now() + 30 * DAY, SOL).unwrap();
    let p = c.wallet();
    let ck = m.checker.pubkey();
    let sres = submit(c, &b, &p, &ck);
    let commit = commitment(&b.key, &ck, b"archive");
    let ares = c.send(&[award_ix(c, &ck, &m.config, &b.key, &ck, 0, &commit, &[1; 32])], &[&m.checker]);
    r.check("L1 L: SOL payee = the checker's key: Award fails with BadPayee (Custom(11)), so the signer's simulation and its rules agree: it refuses the index as bad-payee and later ones are not held back",
        sres.is_ok() && ares.as_ref().err().is_some_and(|e| e.contains("Custom(11)")), format!("award: {ares:?}"));
    // (a Submit made before the config was refused, as on the earlier build: Award refuses it the same way)
    let commit = commitment(&b.key, &m.config, b"archive");
    let ares = c.send(&[award_ix(c, &ck, &m.config, &b.key, &m.config, 0, &commit, &[1; 32])], &[&m.checker]);
    r.check("L1 L: an Award naming the config account as payee fails with BadPayee (Custom(11))", ares.as_ref().err().is_some_and(|e| e.contains("Custom(11)")), format!("award: {ares:?}"));
    let bk = b.key;
    let ares = c.send(&[award_ix(c, &ck, &m.config, &bk, &bk, 0, &commit, &[1; 32])], &[&m.checker]);
    r.check("L1 L: …and the bounty itself as payee likewise", ares.as_ref().err().is_some_and(|e| e.contains("Custom(11)")), format!("award: {ares:?}"));
    // $LEAN payee = the bounty's own vault authority (a System-owned PDA of the market): accepted, paid, stranded
    let lb = lean_bounty(c, real, c.now() + 30 * DAY, 7_000_000);
    let va = lb.vault_auth;
    let sres = submit(c, &lb, &p, &va);
    let ares = award(c, real, &lb, &va, 0);
    c.set_now(c.now() + DELAY + 1);
    let to = raw_token(c, &real.mint, &va).unwrap();
    let rres = c.send(&[release_lean_to(c, &lb, &to, &real.mint)], &[]);
    r.check("L $LEAN payee = the bounty's own vault authority (System-owned, 0 bytes): Submit, Award and Release all succeed, and the prize sits in a token account owned by a PDA no instruction can spend from (self-inflicted by that prover)",
        sres.is_ok() && ares.is_ok() && rres.is_ok() && c.balance(&to) == 7_000_000, format!("{sres:?} {ares:?} {rres:?}"));
    let cb = canon_base(c, &real.config).0;
    let lb = lean_bounty(c, real, c.now() + 30 * DAY, 1);
    r.ok("L the config's canon_base is likewise taken as a $LEAN payee at Submit", submit(c, &lb, &p, &cb));
}

// ------------------------------------------------------------------ M2: sequences of SetConfigs against the bound
/** The admin in force at `now` (a handover that has come due counts), as the program reads it. */
fn admin_at(c: &Chain, config: &Address) -> Address {
    let from = c.u64_at(config, 256);
    if from != 0 && c.now() >= from { c.key_at(config, 224) } else { c.key_at(config, 8) }
}
fn key_wait(r: &mut Report, c: &mut Chain) {
    println!("\n---- M2: no key change is due before t + (the delay in force at t), t the time of any earlier SetConfig ----");
    let m = market_with(c, 30 * DAY).unwrap();
    let (a, ch, fv) = (m.admin.pubkey(), m.checker.pubkey(), m.fee_vault);
    let t0 = c.now();
    c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(2 * DAY))], &[&m.admin]).unwrap();
    c.set_now(t0 + 10);
    let (tak, tc) = (c.wallet(), Address::new_unique());
    let ta = tak.pubkey();
    let res = c.send(&[setc(c, &a, &m.config, &ta, &tc, &fv, terms(2 * DAY))], &[&m.admin]);
    r.check("M2 in two transactions: SetConfig(delay 30 d -> 2 d), and ten seconds later SetConfig(new keys): both due at t0 + 30 d, not t0 + 10 s + 2 d", res.is_ok() && c.u64_at(&m.config, 192) == t0 + 30 * DAY && c.u64_at(&m.config, 256) == t0 + 30 * DAY,
        format!("{res:?} {} {}", c.u64_at(&m.config, 192) as i64 - t0 as i64, c.u64_at(&m.config, 256) as i64 - t0 as i64));
    c.set_now(t0 + 30 * DAY + 1);
    let now = c.now();
    let res = c.send(&[setc(c, &ta, &m.config, &ta, &Address::new_unique(), &fv, terms(2 * DAY))], &[&tak]);
    r.check("M2 once the old delay has passed, the lowered delay is the wait: the admin in force (the handover came due) names a checker due at now + 2 d", res.is_ok() && admin_at(c, &m.config) == ta && c.u64_at(&m.config, 192) == now + 2 * DAY, format!("{res:?}"));
    // a raised delay is in force at once
    let m = market_with(c, 2 * DAY).unwrap();
    let (a, ch, fv) = (m.admin.pubkey(), m.checker.pubkey(), m.fee_vault);
    let t1 = c.now();
    c.send(&[setc(c, &a, &m.config, &a, &ch, &fv, terms(20 * DAY)), setc(c, &a, &m.config, &a, &Address::new_unique(), &fv, terms(20 * DAY))], &[&m.admin]).unwrap();
    r.check("M2 a raised delay is in force at once: a checker named in the same transaction is due at now + 20 d", c.u64_at(&m.config, 192) == t1 + 20 * DAY && c.u32_at(&m.config, 140) == 0, String::new());
    // random sequences: delays, keys, times; one or two SetConfigs a transaction
    let m = market_with(c, 2 * DAY).unwrap();
    let admins = [kc(&m.admin), c.wallet(), c.wallet()];
    let checkers = [m.checker.pubkey(), Address::new_unique(), Address::new_unique()];
    let fv = m.fee_vault;
    let mut x = 0x2545F4914F6CDD1Du64;
    let mut rnd = move |n: u64| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; x % n };
    let delays = [2 * DAY, 3 * DAY, 7 * DAY, 30 * DAY];
    let steps = [0, 60, 3600, DAY, 3 * DAY, 10 * DAY, 31 * DAY];
    let (mut bound, mut checked, mut failed, mut sent) = (0u64, 0u32, Vec::new(), 0u32);
    for i in 0..300 {
        c.set_now(c.now() + steps[rnd(steps.len() as u64) as usize]);
        let signer_key = admin_at(c, &m.config);
        let signer = admins.iter().find(|k| k.pubkey() == signer_key).unwrap();
        let n = 1 + rnd(2);
        let mut ixs = vec![];
        let mut delay_before = c.u64_at(&m.config, 144);
        for _ in 0..n {
            let d = delays[rnd(delays.len() as u64) as usize];
            bound = bound.max(c.now() + delay_before);
            let na = admins[rnd(3) as usize].pubkey(); let nc = checkers[rnd(3) as usize];
            ixs.push(setc(c, &signer_key, &m.config, &na, &nc, &fv, terms(d)));
            delay_before = d;
        }
        let (nf0, af0) = (c.u64_at(&m.config, 192), c.u64_at(&m.config, 256));
        match c.send(&ixs, &[signer]) {
            Ok(_) => sent += 1,
            Err(e) => { failed.push(format!("step {i}: {e}")); continue; }
        }
        for (old, new) in [(nf0, c.u64_at(&m.config, 192)), (af0, c.u64_at(&m.config, 256))] {
            if new != 0 && new != old { checked += 1; if new < bound { failed.push(format!("step {i}: a key due at {new}, before {bound}")); } }
        }
    }
    r.check(&format!("M2 300 random steps ({sent} transactions, one or two SetConfigs each; delays 2 d to 30 d; times 0 s to 31 d apart): each of the {checked} key changes named is due no sooner than t + d for every earlier SetConfig (t its time, d the delay in force then)"),
        failed.is_empty() && checked > 50, failed.iter().take(3).cloned().collect::<Vec<_>>().join("; "));
}

pub fn run(r: &mut Report, c: &mut Chain, root: &std::path::Path) {
    println!("==================== RED TEAM 3 ====================");
    println!("token programs: {}", if std::env::var("MAINNET_ELF").is_ok() { "mainnet's own ELFs" } else { "LiteSVM's bundled (NOT mainnet's)" });
    load_fixture(c, &root.join("farm/tests/fixtures"), &LEAN);
    let real = real_market(c);
    floor(r, c, root);
    handover(r, c);
    canon(r, c, &real);
    payees(r, c, &real);
    stalemate(r, c, &real);
    key_wait(r, c);
    println!("==================== END RED TEAM 3 ====================");
    let _ = kc;
}
