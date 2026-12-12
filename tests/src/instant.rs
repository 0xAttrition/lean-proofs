//! Offline checks for the separate market-instant build. Run with `make instant-test`.
//! Fixtures use ephemeral signers in LiteSVM only.

mod cpi;

use super::*;
use vaults::{canonical, contribute, post_canonical_sol_ix, refund_contribution_ix};

const INSTANT: &str = "build/market-instant.so";
// A SOL payout is gross minus floor(gross / 20). This is the smallest gross for one SOL.
const GROSS: u64 = 1_052_631_578;

fn fresh(program: &str) -> (Chain, Market) {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let read =
        |name: &str| std::fs::read(root.join(name)).unwrap_or_else(|_| panic!("missing {name}, run make instant-test"));
    let bytes = read(program);
    assert_eq!(u32::from_le_bytes(bytes[48..52].try_into().unwrap()), 3);
    let mut c =
        Chain::new(&bytes, &read("build/treasury.so"), &read("tests/programs/lean_amm.so"), &read("build/amm_stub.so"));
    let m = market(&mut c, None);
    (c, m)
}

fn canonical_sol(c: &mut Chain, m: &Market, label: u8, amount: u64) -> Bounty {
    let mut hashes = HASHES;
    hashes[2][0] = label;
    let (key, _) = canonical(c, &m.config, 0, &hashes);
    let sponsor = c.wallet();
    let s = sponsor.pubkey();
    let balance = c.lamports(&s);
    let before = c.data(&m.config);
    let now = c.now();
    let post = post_canonical_sol_ix(c, &s, &m.config, &hashes);
    c.send(&[c.transfer(&s, &key, rent(BOUNTY)), post, c.transfer(&s, &key, amount)], &[&sponsor]).unwrap();
    assert_eq!(c.lamports(&s), balance - rent(BOUNTY) - amount);
    assert_eq!(c.lamports(&key), rent(BOUNTY) + amount);
    assert_eq!(c.data(&m.config), before);
    let d = c.data(&key);
    assert_eq!(d.len(), BOUNTY);
    assert_eq!(&d[..10], b"LPMBNTY2\x01\x00");
    assert_eq!(&d[208..336], hashes.concat());
    assert_eq!(c.u64_at(&key, 176), rent(BOUNTY));
    assert_eq!(c.u64_at(&key, 184), now + TERM);
    assert_eq!(c.u64_at(&key, 192), GRACE);
    Bounty {
        key,
        sponsor,
        vault: Address::default(),
        vault_auth: Address::default(),
        bump: 0,
        refund_to: s,
        refund_owner: s,
    }
}

// Read the two guards from the same account snapshot used to build the Submit.
fn guarded_submit_ix(c: &Chain, b: &Bounty, prover: Address, payee: Address) -> Instruction {
    let mut ix = submit_ix(c, &prover, &b.key, &payee, &commitment(&b.key, &payee, b"archive"));
    let data = c.data(&b.key);
    ix.data.extend_from_slice(&data[12..16]);
    ix.data.extend_from_slice(&data[184..192]);
    ix
}

fn submit_instant(c: &mut Chain, b: &Bounty, prover: &Keypair, payee: &Address) -> Result<Vec<String>, String> {
    let ix = guarded_submit_ix(c, b, prover.pubkey(), *payee);
    c.send(&[ix], &[prover])
}

fn bundle(c: &Chain, m: &Market, b: &Bounty, payee: Address, checker: Address) -> [Instruction; 2] {
    let hash = commitment(&b.key, &payee, b"archive");
    let mut award = award_ix(c, &checker, &m.config, &b.key, &payee, 0, &hash, &[0x77; 32]);
    if c.u64_at(&b.key, 200) == 0 {
        award.data.extend_from_slice(&c.u64_at(&b.key, 184).to_le_bytes());
    }
    [award, release_sol_ix(c, &b.key, &payee, &m.fee_vault, &b.sponsor.pubkey())]
}

// Exactly one fee payer/signature for both instructions, as in the checker's transaction.
fn send_bundle(c: &mut Chain, ixs: &[Instruction], checker: &Keypair, valid: bool) -> Result<(), String> {
    c.svm.expire_blockhash();
    let msg = Message::new(ixs, Some(&checker.pubkey()));
    let mut tx = Transaction::new(&[checker], msg, c.svm.latest_blockhash());
    assert_eq!(tx.signatures.len(), 1);
    if !valid {
        tx.signatures[0] = Default::default();
    }
    c.svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}", e.err))
}

fn fails<T>(result: Result<T, String>, expected: &str) {
    let err = result.err().expect("unexpected success");
    assert!(err.contains(expected), "expected {expected}, got {err}");
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn guarded_submit_binds_the_current_index_and_expiry_and_pays_one_sol_gross() {
    let (mut c, m) = fresh(INSTANT);
    let b = canonical_sol(&mut c, &m, 7, SOL);
    let prover = c.wallet();
    let payee = Address::new_unique();
    let first = guarded_submit_ix(&c, &b, prover.pubkey(), payee);
    assert_eq!(first.data.len(), 45);
    assert_eq!(first.data[0], 3);
    assert_eq!(first.data[1..33], commitment(&b.key, &payee, b"archive"));
    assert_eq!(first.data[33..37], 0_u32.to_le_bytes());
    assert_eq!(first.data[37..], (T0 + TERM).to_le_bytes());
    let before = c.data(&b.key);
    for size in [1, 32, 33, 34, 37, 41, 44, 46, 77] {
        let mut wrong = first.clone();
        wrong.data.resize(size, 0);
        fails(c.send(&[wrong], &[&prover]), "InvalidInstructionData");
    }
    for i in 33..45 {
        let mut wrong = first.clone();
        wrong.data[i] ^= 1;
        fails(c.send(&[wrong], &[&prover]), if i < 37 { "Custom(12)" } else { "Custom(10)" });
    }
    let mut unsigned = first.clone();
    unsigned.accounts[0].is_signer = false;
    fails(c.send(&[unsigned], &[]), "MissingRequiredSignature");
    let bad_payee = guarded_submit_ix(&c, &b, prover.pubkey(), b.sponsor.pubkey());
    fails(c.send(&[bad_payee], &[&prover]), "Custom(11)");
    fails(c.send(&[first.clone(), first.clone()], &[&prover]), "InstructionError(1, Custom(12))");
    assert_eq!(c.data(&b.key), before);
    c.send(std::slice::from_ref(&first), &[&prover]).unwrap();
    let mut expected = before;
    expected[12..16].copy_from_slice(&1_u32.to_le_bytes());
    assert_eq!(c.data(&b.key), expected);
    // The previously valid instruction is stale. A fresh read succeeds, with
    // the prover now choosing their own account for the second commitment.
    fails(c.send(&[first], &[&prover]), "Custom(12)");
    assert_eq!(c.data(&b.key), expected);
    submit_instant(&mut c, &b, &prover, &prover.pubkey()).unwrap();
    assert_eq!(c.u32_at(&b.key, 12), 2);
    assert_eq!(c.lamports(&b.key), rent(BOUNTY) + SOL);
    let fee = c.lamports(&m.fee_vault);
    let ixs = bundle(&c, &m, &b, payee, m.checker.pubkey());
    send_bundle(&mut c, &ixs, &m.checker, true).unwrap();
    assert_eq!(c.lamports(&payee), 950_000_000);
    assert_eq!(c.lamports(&m.fee_vault), fee + 50_000_000);
    assert_eq!(c.lamports(&b.key), 0);
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn guarded_submits_are_sequential_in_one_transaction_and_do_not_wrap() {
    let (mut c, m) = fresh(INSTANT);
    let b = canonical_sol(&mut c, &m, 8, SOL);
    let first = c.wallet();
    let second = c.wallet();
    let ix0 = guarded_submit_ix(&c, &b, first.pubkey(), first.pubkey());
    let mut ix1 = guarded_submit_ix(&c, &b, second.pubkey(), second.pubkey());
    ix1.data[33..37].copy_from_slice(&1_u32.to_le_bytes());
    c.send(&[ix0, ix1], &[&first, &second]).unwrap();
    assert_eq!(c.u32_at(&b.key, 12), 2);

    // Jump directly to the last representable counter in this offline fixture.
    let mut image = c.account(&b.key);
    image.data[12..16].copy_from_slice(&(u32::MAX - 1).to_le_bytes());
    c.svm.set_account(b.key, image).unwrap();
    submit_instant(&mut c, &b, &first, &first.pubkey()).unwrap();
    assert_eq!(c.u32_at(&b.key, 12), u32::MAX);
    let full = c.data(&b.key);
    fails(submit_instant(&mut c, &b, &second, &second.pubkey()), "ArithmeticOverflow");
    assert_eq!(c.data(&b.key), full);
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn atomic_award_pays_one_sol_and_closes_exactly_once() {
    let (mut c, m) = fresh(INSTANT);
    assert_eq!(GROSS - GROSS / 20, SOL);
    assert_eq!(GROSS - 1 - (GROSS - 1) / 20, SOL - 1);
    let prover = c.wallet();
    let payee = Address::new_unique();
    let b = canonical_sol(&mut c, &m, 1, GROSS);
    assert_eq!(c.u64_at(&b.key, 200), 0);
    let ixs = bundle(&c, &m, &b, payee, m.checker.pubkey());
    fails(send_bundle(&mut c, &ixs, &m.checker, true), "Custom(12)");
    submit_instant(&mut c, &b, &prover, &payee).unwrap();
    let sponsor = b.sponsor.pubkey();
    let balances = |c: &Chain| [c.lamports(&b.key), c.lamports(&payee), c.lamports(&m.fee_vault), c.lamports(&sponsor)];
    let before = balances(&c);
    let state = c.data(&b.key);
    assert_eq!(ixs[0].data.len(), 77);
    for size in [1, 68, 69, 70, 76, 78, 85] {
        let mut bad = ixs.clone();
        bad[0].data.resize(size, 0);
        fails(send_bundle(&mut c, &bad, &m.checker, true), "InvalidInstructionData");
    }
    for i in 69..77 {
        let mut bad = ixs.clone();
        bad[0].data[i] ^= 1;
        fails(send_bundle(&mut c, &bad, &m.checker, true), "Custom(10)");
    }
    fails(c.send(&ixs[1..], &[]), "Custom(2)");
    fails(send_bundle(&mut c, &ixs, &m.checker, false), "SignatureFailure");
    let other = c.wallet();
    let wrong_checker = bundle(&c, &m, &b, payee, other.pubkey());
    fails(send_bundle(&mut c, &wrong_checker, &other, true), "Custom(5)");
    let mut unsigned = ixs.clone();
    unsigned[0].accounts[0].is_signer = false;
    fails(c.send(&unsigned, &[]), "MissingRequiredSignature");
    let mut wrong_config = ixs.clone();
    let another = market(&mut c, None);
    wrong_config[0].accounts[1].pubkey = another.config;
    fails(send_bundle(&mut c, &wrong_config, &m.checker, true), "Custom(7)");
    let mut bad_payee = ixs.clone();
    bad_payee[0].accounts[3].pubkey = sponsor;
    fails(send_bundle(&mut c, &bad_payee, &m.checker, true), "Custom(11)");
    for index in 1..=3 {
        let mut bad_release = ixs.clone();
        bad_release[1].accounts[index].pubkey = other.pubkey();
        fails(send_bundle(&mut c, &bad_release, &m.checker, true), "InstructionError(1, Custom(7))");
        assert_eq!(c.data(&b.key), state);
        assert_eq!(balances(&c), before);
    }
    // Even a failure after both instructions restores the open bounty and all payouts.
    let duplicate = [ixs[0].clone(), ixs[1].clone(), ixs[1].clone()];
    fails(send_bundle(&mut c, &duplicate, &m.checker, true), "InstructionError(2,");
    assert_eq!(c.data(&b.key), state);
    assert_eq!(balances(&c), before);
    send_bundle(&mut c, &ixs, &m.checker, true).unwrap();
    assert_eq!(c.now(), T0);
    let paid = [0, SOL, before[2] + GROSS / 20, before[3] + rent(BOUNTY)];
    assert_eq!(balances(&c), paid);
    assert!(send_bundle(&mut c, &ixs, &m.checker, true).is_err());
    assert!(c.send(&ixs[1..], &[]).is_err());
    assert_eq!(balances(&c), paid);
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn standalone_release_and_receipt_settlement_cannot_change_the_award() {
    let (mut c, m) = fresh(INSTANT);
    let b = canonical_sol(&mut c, &m, 2, GROSS);
    let contributor = c.wallet();
    let prev = c.lamports(&contributor.pubkey());
    let receipt = contribute(&mut c, &m, &b, &contributor, None, MIN_SOL).unwrap();
    let prover = c.wallet();
    let payee = prover.pubkey();
    let before = c.lamports(&payee);
    let fee = c.lamports(&m.fee_vault);
    submit_instant(&mut c, &b, &prover, &payee).unwrap();
    let ixs = bundle(&c, &m, &b, payee, m.checker.pubkey());
    send_bundle(&mut c, &ixs[..1], &m.checker, true).unwrap();
    assert_eq!(c.data(&b.key)[8], 2);
    assert_eq!(c.u64_at(&b.key, 432), c.now());
    let veto = veto_ix(&c, &m.admin.pubkey(), &m.config, &b.key);
    fails(c.send(&[veto], &[&m.admin]), "Custom(3)");
    let release = release_sol_ix(&c, &b.key, &payee, &m.fee_vault, &b.sponsor.pubkey());
    c.send(std::slice::from_ref(&release), &[]).unwrap();
    let total = GROSS + MIN_SOL;
    assert_eq!(c.lamports(&payee), before + total - total / 20);
    assert_eq!(c.lamports(&m.fee_vault), fee + total / 20);
    assert_eq!(c.data(&b.key)[8], 4);
    assert_eq!(c.lamports(&b.key), rent(BOUNTY));
    assert_eq!(c.u64_at(&b.key, 456), 0);
    fails(c.send(&[release], &[]), "Custom(2)");
    let settle = refund_contribution_ix(&c, &b.key, &receipt, &contributor.pubkey());
    c.send(&[settle], &[]).unwrap();
    assert_eq!(c.lamports(&contributor.pubkey()), prev - MIN_SOL);
    c.send(&[refund_sol_ix(&c, &b.key, &b.sponsor.pubkey(), false)], &[]).unwrap();
    assert_eq!(c.lamports(&b.key), 0);
    assert_eq!(c.lamports(&payee), before + total - total / 20);
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn expiry_refunds_all_stakes_and_rent_without_fee() {
    let (mut c, m) = fresh(INSTANT);
    let b = canonical_sol(&mut c, &m, 3, GROSS);
    let sponsor = b.sponsor.pubkey();
    let contributor = c.wallet();
    let prev = c.lamports(&contributor.pubkey());
    let fee = c.lamports(&m.fee_vault);
    let receipt = contribute(&mut c, &m, &b, &contributor, None, MIN_SOL).unwrap();
    let prover = c.wallet();
    submit_instant(&mut c, &b, &prover, &prover.pubkey()).unwrap();
    let refund = refund_sol_ix(&c, &b.key, &sponsor, false);
    c.set_now(T0 + TERM);
    fails(submit_instant(&mut c, &b, &prover, &prover.pubkey()), "Custom(3)");
    c.set_now(T0 + TERM + GRACE - 1);
    fails(c.send(std::slice::from_ref(&refund), &[]), "Custom(4)");
    c.set_now(T0 + TERM + GRACE);
    let ixs = bundle(&c, &m, &b, prover.pubkey(), m.checker.pubkey());
    fails(send_bundle(&mut c, &ixs, &m.checker, true), "Custom(3)");
    c.send(std::slice::from_ref(&refund), &[]).unwrap();
    assert_eq!(c.lamports(&sponsor), 10 * SOL - rent(BOUNTY));
    let settle = refund_contribution_ix(&c, &b.key, &receipt, &contributor.pubkey());
    c.send(&[settle, refund], &[]).unwrap();
    assert_eq!(c.lamports(&contributor.pubkey()), prev);
    assert_eq!(c.lamports(&sponsor), 10 * SOL);
    assert_eq!(c.lamports(&m.fee_vault), fee);
    assert_eq!(c.lamports(&b.key), 0);
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn only_the_instant_canonical_sol_path_skips_the_veto_window() {
    for program in ["build/market.so", "build/market-devnet.so", INSTANT] {
        let (mut c, m) = fresh(program);
        let b = if program == INSTANT {
            let sponsor = c.wallet();
            post_sol(&mut c, &m, sponsor, T0 + TERM, GROSS).unwrap()
        } else {
            canonical_sol(&mut c, &m, 4, GROSS)
        };
        assert_eq!(c.u64_at(&b.key, 200), DELAY);
        let p = c.wallet();
        fails(submit_instant(&mut c, &b, &p, &p.pubkey()), "InvalidInstructionData");
        assert_eq!(c.u32_at(&b.key, 12), 0);
        submit(&mut c, &b, &p, &p.pubkey()).unwrap();
        let ixs = bundle(&c, &m, &b, p.pubkey(), m.checker.pubkey());
        let mut extended = ixs.clone();
        extended[0].data.extend_from_slice(&c.u64_at(&b.key, 184).to_le_bytes());
        fails(send_bundle(&mut c, &extended, &m.checker, true), "InvalidInstructionData");
        fails(send_bundle(&mut c, &ixs, &m.checker, true), "InstructionError(1, Custom(4))");
        assert_eq!(c.data(&b.key)[8], 1);
        award(&mut c, &m, &b, &p.pubkey(), 0).unwrap();
        c.set_now(T0 + DELAY - 1);
        fails(c.send(&ixs[1..], &[]), "Custom(4)");
        c.send(&[veto_ix(&c, &m.admin.pubkey(), &m.config, &b.key)], &[&m.admin]).unwrap();
        assert_eq!(c.data(&b.key)[8], 1);
    }

    let (mut c, m) = fresh(INSTANT);
    let sponsor = c.wallet();
    let (post, key, _, _) = rt3::post_canon_lean(&mut c, &m, &sponsor, &HASHES);
    c.send(&post, &[&sponsor]).unwrap();
    assert_eq!(c.data(&key)[9], 1);
    assert_eq!(c.u64_at(&key, 200), DELAY);
    let sponsor = c.wallet();
    let b = post_lean(&mut c, &m, sponsor, None, T0 + TERM, MIN_LEAN).unwrap();
    assert_eq!(c.u64_at(&b.key, 200), DELAY);
    let p = c.wallet();
    fails(submit_instant(&mut c, &b, &p, &p.pubkey()), "InvalidInstructionData");
    submit(&mut c, &b, &p, &p.pubkey()).unwrap();
    c.set_now(T0 + TERM + GRACE);
    c.send(&[refund_lean_ix(&c, &b, &m.mint, false)], &[]).unwrap();
    assert_eq!(c.balance(&b.refund_to), MIN_LEAN);
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn signed_award_does_not_carry_over_to_reposted_vault() {
    let (mut c, m) = fresh(INSTANT);
    let b = canonical_sol(&mut c, &m, 6, GROSS);
    let sponsor = b.sponsor.pubkey();
    let prover = c.wallet();
    let payee = prover.pubkey();
    let previous_submit = guarded_submit_ix(&c, &b, payee, payee);
    submit_instant(&mut c, &b, &prover, &payee).unwrap();
    let end = c.u64_at(&b.key, 184) + GRACE;
    c.set_now(end - 1);
    c.svm.expire_blockhash();
    let blockhash = c.svm.latest_blockhash();
    let previous = bundle(&c, &m, &b, payee, m.checker.pubkey());
    let msg = Message::new(&previous, Some(&m.checker.pubkey()));
    let signed = Transaction::new(&[&m.checker], msg, blockhash);
    assert!(c.svm.simulate_transaction(signed.clone()).is_ok());

    // Keep the same live blockhash, sponsor, payee, vault address, statement and index.
    c.set_now(end);
    let refund = refund_sol_ix(&c, &b.key, &sponsor, false);
    c.svm
        .send_transaction(Transaction::new(&[&c.payer], Message::new(&[refund], Some(&c.payer.pubkey())), blockhash))
        .unwrap();
    let mut hashes = HASHES;
    hashes[2][0] = 6;
    let post = post_canonical_sol_ix(&c, &sponsor, &m.config, &hashes);
    let sol = [c.transfer(&sponsor, &b.key, rent(BOUNTY)), post, c.transfer(&sponsor, &b.key, GROSS)];
    c.svm.send_transaction(Transaction::new(&[&b.sponsor], Message::new(&sol, Some(&sponsor)), blockhash)).unwrap();
    let stale = Transaction::new(&[&prover], Message::new(&[previous_submit], Some(&payee)), blockhash);
    fails(c.svm.send_transaction(stale).map_err(|e| format!("{:?}", e.err)), "InstructionError(0, Custom(10))");
    assert_eq!(c.u32_at(&b.key, 12), 0);
    let ix = guarded_submit_ix(&c, &b, payee, payee);
    c.svm.send_transaction(Transaction::new(&[&prover], Message::new(&[ix], Some(&payee)), blockhash)).unwrap();
    assert_eq!(c.u32_at(&b.key, 12), 1);
    assert_eq!(c.u64_at(&b.key, 184), end + TERM);
    assert_eq!(c.svm.latest_blockhash(), blockhash);
    let old = c.svm.send_transaction(signed).map_err(|e| format!("{:?}", e.err));
    fails(old, "InstructionError(0, Custom(10))");
    assert_eq!(c.data(&b.key)[8], 1);
    assert_eq!(c.lamports(&b.key), rent(BOUNTY) + GROSS);
    let replacement = bundle(&c, &m, &b, payee, m.checker.pubkey());
    assert_eq!(&previous[0].data[..69], &replacement[0].data[..69]);
    assert_ne!(&previous[0].data[69..], &replacement[0].data[69..]);
    send_bundle(&mut c, &replacement, &m.checker, true).unwrap();
}

#[test]
#[ignore = "requires the separate market-instant build"]
fn key_rotation_waits_for_the_old_floor_after_a_delay_reduction() {
    let (mut c, m) = fresh(INSTANT);
    let old = m.admin.pubkey();
    let previous = m.checker.pubkey();
    let admin = c.wallet();
    let checker = c.wallet();
    let change = |c: &Chain, admin: Address, next: Address, key: Address, delay: u64| {
        set_config_ix(c, &admin, &m.config, &next, &key, &m.fee_vault, delay, GRACE)
    };
    for delay in [0, DELAY - 1] {
        fails(rt3::market_with(&mut c, delay), "Custom(14)");
        fails(c.send(&[change(&c, old, old, previous, delay)], &[&m.admin]), "Custom(14)");
    }
    let longer = 30 * DAY;
    c.send(&[change(&c, old, old, previous, longer)], &[&m.admin]).unwrap();
    let b = canonical_sol(&mut c, &m, 5, GROSS);
    assert_eq!(c.u64_at(&b.key, 200), 0);
    c.send(
        &[change(&c, old, old, previous, DELAY), change(&c, old, admin.pubkey(), checker.pubkey(), DELAY)],
        &[&m.admin],
    )
    .unwrap();
    let due = T0 + longer;
    assert_eq!(c.u64_at(&m.config, 144), DELAY);
    assert_eq!(c.u32_at(&m.config, 140) as u64, due);
    assert_eq!(c.u64_at(&m.config, 192), due);
    assert_eq!(c.u64_at(&m.config, 256), due);
    c.set_now(due - 1);
    let p = c.wallet();
    submit_instant(&mut c, &b, &p, &p.pubkey()).unwrap();
    let first = bundle(&c, &m, &b, p.pubkey(), previous);
    let next = bundle(&c, &m, &b, p.pubkey(), checker.pubkey());
    fails(send_bundle(&mut c, &next, &checker, true), "Custom(5)");
    let set = change(&c, admin.pubkey(), admin.pubkey(), checker.pubkey(), DELAY);
    fails(c.send(std::slice::from_ref(&set), &[&admin]), "Custom(6)");
    c.set_now(due);
    fails(send_bundle(&mut c, &first, &m.checker, true), "Custom(5)");
    send_bundle(&mut c, &next, &checker, true).unwrap();
    assert_eq!(c.lamports(&p.pubkey()), 11 * SOL);
    c.send(&[set], &[&admin]).unwrap();
}
