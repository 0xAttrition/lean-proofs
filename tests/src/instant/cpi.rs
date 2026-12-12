//! Offline nested Submit regression for the instant market. Only public metadata
//! from this synthetic transaction goes into the ignored JS compatibility trace.

use super::*;

// The existing test crate has no base58 dependency. Convert the short instruction
// byte arrays to the JSON transaction encoding without introducing a new crate.
fn base58(data: &[u8]) -> String {
    const DIGITS: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut digits = Vec::<u8>::new();
    for byte in data {
        let mut carry = u16::from(*byte);
        for digit in &mut digits {
            carry += u16::from(*digit) * 256;
            *digit = (carry % 58) as u8;
            carry /= 58;
        }
        while carry != 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    let mut result = "1".repeat(data.iter().take_while(|b| **b == 0).count());
    result.extend(digits.iter().rev().map(|i| DIGITS[*i as usize] as char));
    result
}

fn compiled_ix(program: u8, accounts: &[u8], bytes: &[u8], height: u8) -> String {
    let data = base58(bytes);
    format!(r#"{{"programIdIndex":{program},"accounts":{accounts:?},"data":"{data}","stackHeight":{height}}}"#)
}

#[test]
#[ignore = "requires the synthetic Submit wrapper and instant market, run make instant-test"]
fn nested_submit_records_a_pda_prover_between_direct_submissions() {
    let (mut c, _) = fresh(INSTANT);
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    // The wrapper can call only this fixed synthetic program address.
    c.market = Address::new_from_array([0x71; 32]);
    let proxy = Address::new_unique();
    let elf = std::fs::read(root.join("..").join(INSTANT)).unwrap();
    let wrapper = std::fs::read(root.join("target/submit-cpi.so")).unwrap();
    c.svm.add_program(c.market, &elf).unwrap();
    c.svm.add_program(proxy, &wrapper).unwrap();
    let m = market(&mut c, None);
    let b = canonical_sol(&mut c, &m, 9, SOL);
    let bounty = b.key;
    let expiry = c.u64_at(&bounty, 184);
    let (prover, bump) = Address::find_program_address(&[], &proxy);
    let payee = Address::new_unique();
    let alice = c.wallet();
    let bob = c.wallet();
    let parties = [(alice.pubkey(), alice.pubkey()), (prover, payee), (bob.pubkey(), bob.pubkey())];
    let submit = |index: u32| {
        let (who, to) = parties[index as usize];
        let mut ix = submit_ix(&c, &who, &bounty, &to, &[index as u8 + 1; 32]);
        ix.data.extend_from_slice(&index.to_le_bytes());
        ix.data.extend_from_slice(&expiry.to_le_bytes());
        ix
    };
    let first = submit(0);
    let nested = submit(1);
    let last = submit(2);
    let mut outer = nested.clone();
    outer.program_id = proxy;
    outer.accounts[0].is_signer = false;
    outer.accounts.push(meta(c.market, false, false));
    outer.data.insert(0, bump);

    // A stale index fails even inside the wrapper. A stale expiry in the second
    // instruction rolls back the successful direct Submit that precedes it.
    let mut expected_state = c.data(&bounty);
    fails(c.send(std::slice::from_ref(&outer), &[]), "Custom(12)");
    let mut wrong_expiry = outer.clone();
    wrong_expiry.data[38..].copy_from_slice(&(expiry - 1).to_le_bytes());
    fails(c.send(&[first.clone(), wrong_expiry], &[&alice]), "InstructionError(1, Custom(10))");
    assert_eq!(c.data(&bounty), expected_state);

    c.svm.expire_blockhash();
    let msg = Message::new(&[first, outer, last], Some(&c.payer.pubkey()));
    let tx = Transaction::new(&[&c.payer, &alice, &bob], msg.clone(), c.svm.latest_blockhash());
    let signatures = tx.signatures.iter().map(ToString::to_string).collect::<Vec<_>>();
    let metadata = c.svm.send_transaction(tx).map_err(|e| e.err).unwrap();
    expected_state[12..16].copy_from_slice(&3_u32.to_le_bytes());
    assert_eq!(c.data(&bounty), expected_state);
    assert_eq!(c.lamports(&bounty), rent(BOUNTY) + SOL);
    let required = msg.header.num_required_signatures;
    assert_eq!(required, 3);
    assert!(!msg.account_keys[..required as usize].contains(&prover));
    assert_eq!(metadata.inner_instructions.len(), 3);
    assert!(metadata.inner_instructions[0].is_empty() && metadata.inner_instructions[2].is_empty());
    assert_eq!(metadata.inner_instructions[1].len(), 1);
    let recorded = &metadata.inner_instructions[1][0];
    assert_eq!(recorded.stack_height, 2);
    let inner = &recorded.instruction;
    let key = |i: u8| msg.account_keys[usize::from(i)];
    assert_eq!(key(inner.program_id_index), c.market);
    assert_eq!(inner.accounts.iter().copied().map(key).collect::<Vec<_>>(), [prover, bounty, payee]);
    assert_eq!(inner.data, nested.data);

    // Use LiteSVM's actual account indices and CPI bytes. No log-based fallback
    // or on-chain history is available to the JS parser in this fixture.
    let market = c.market;
    let clock = c.svm.get_sysvar::<Clock>();
    let slot = clock.slot;
    let time = clock.unix_timestamp;
    let keys = msg.account_keys.iter().map(ToString::to_string).collect::<Vec<_>>();
    let top = msg.instructions.iter().map(|ix| compiled_ix(ix.program_id_index, &ix.accounts, &ix.data, 1))
        .collect::<Vec<_>>().join(",");
    let inner = compiled_ix(inner.program_id_index, &inner.accounts, &inner.data, recorded.stack_height);
    let expected = parties.iter().enumerate().map(|(i, (who, to))| {
        let commitment = hex(&[i as u8 + 1; 32]);
        format!(r#"{{"bounty":"{bounty}","payee":"{to}","prover":"{who}","commitment":"{commitment}","index":{i},"expiry":{expiry},"blockTime":{time}}}"#)
    }).collect::<Vec<_>>().join(",");
    let trace = format!(r#"{{
      "market":"{market}","bounty":"{bounty}","expiry":{expiry},
      "proxy":"{proxy}","prover":"{prover}","payee":"{payee}","expected":[{expected}],
      "tx":{{
        "slot":{slot},"blockTime":{time},
        "meta":{{"err":null,"logMessages":null,"innerInstructions":[{{"index":1,"instructions":[{inner}]}}]}},
        "transaction":{{"signatures":{signatures:?},"message":{{
          "header":{{"numRequiredSignatures":{required},"numReadonlySignedAccounts":{rs},"numReadonlyUnsignedAccounts":{ru}}},
          "accountKeys":{keys:?},"instructions":[{top}]
        }}}}
      }}
    }}
"#, rs=msg.header.num_readonly_signed_accounts, ru=msg.header.num_readonly_unsigned_accounts);
    std::fs::write(root.join("target/instant-cpi.json"), trace).unwrap();
}
