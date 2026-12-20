//! Random operation sequences against the full stack (facility, fund, oracle,
//! SAC tokens), issuer freezes and clawbacks included. After every step the
//! pool's accounting identities must hold, and the fund shares the facility
//! holds must match what its books say is pledged or seized.
use super::*;
use proptest::prelude::*;
use std::vec;
use std::vec::Vec as StdVec;

#[derive(Clone, Debug)]
enum Op {
    Deposit(u32),
    Withdraw(u8),
    Queue(u8),
    Process,
    Pledge(u32),
    Release(u32),
    Draw(u32, u8),
    Repay(u8, u32),
    Inbound(u8, u32),
    Roll(u8, u8),
    Warp(u32),
    Nav(i8),
    Call,
    Cure,
    Liquidate,
    Buy(u32),
    Redeem,
    Claim,
    Resolve,
    Clawback(u32),
    Freeze(bool),
    AfterHours(u16),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (1u32..200_000).prop_map(Op::Deposit),
        (1u8..=100).prop_map(Op::Withdraw),
        (1u8..=100).prop_map(Op::Queue),
        Just(Op::Process),
        (1u32..100_000).prop_map(Op::Pledge),
        (1u32..100_000).prop_map(Op::Release),
        ((1u32..150_000), (1u8..=7)).prop_map(|(a, d)| Op::Draw(a, d)),
        (any::<u8>(), (1u32..150_000)).prop_map(|(i, a)| Op::Repay(i, a)),
        (any::<u8>(), (1u32..150_000)).prop_map(|(i, a)| Op::Inbound(i, a)),
        (any::<u8>(), (1u8..=7)).prop_map(|(i, d)| Op::Roll(i, d)),
        (60u32..(3 * 86_400)).prop_map(Op::Warp),
        (-30i8..=10).prop_map(Op::Nav),
        Just(Op::Call),
        Just(Op::Cure),
        Just(Op::Liquidate),
        (1u32..200_000).prop_map(Op::Buy),
        Just(Op::Redeem),
        Just(Op::Claim),
        Just(Op::Resolve),
        (1u32..50_000).prop_map(Op::Clawback),
        any::<bool>().prop_map(Op::Freeze),
        (0u16..=10_000).prop_map(Op::AfterHours),
    ]
}

/// A draw, roll or release that succeeds leaves the debt within the limit the
/// calendar allows at that moment: the full limit while the fund's market is
/// open, the after-hours share while it is closed.
fn within_limit_now(t: &T, n: usize) {
    let p = t.fac.position(&t.borrower);
    let usable = if t.fac.market_open() {
        BPS
    } else {
        t.fac.after_hours() as i128
    };
    assert!(
        p.debt <= p.borrow_limit * usable / BPS,
        "debt {} over the usable limit at step {n}",
        p.debt
    );
}

fn run(ops: StdVec<Op>) {
    let t = T::new();
    let l2 = Address::generate(&t.e);
    t.usdc.mint(&l2, &(1_000_000 * U));
    t.usdc.mint(&t.borrower, &(1_000_000 * U));
    let lenders = [t.lender.clone(), l2.clone()];
    let mut draws: StdVec<u64> = StdVec::new();
    let mut nav = NAV0;
    let mut last_price = t.fac.share_price();
    let mut last_losses = 0i128;
    for (n, o) in ops.into_iter().enumerate() {
        let who = &lenders[n % 2];
        let pick = |i: u8| {
            draws
                .get(i as usize % draws.len().max(1))
                .copied()
                .unwrap_or(0)
        };
        match o {
            Op::Deposit(a) => {
                let _ = t.fac.try_deposit(who, &(a as i128 * U));
            }
            Op::Withdraw(pct) => {
                let s = t.fac.shares_of(who) * pct as i128 / 100;
                let _ = t.fac.try_withdraw(who, &s);
            }
            Op::Queue(pct) => {
                let s = t.fac.shares_of(who) * pct as i128 / 100;
                let _ = t.fac.try_request_withdraw(who, &s);
            }
            Op::Process => {
                let _ = t.fac.try_process_queue(&8);
            }
            Op::Pledge(a) => {
                let _ = t.fund.try_subscribe(&t.borrower, &(a as i128 * U));
                let bal = t.tmmf_t.balance(&t.borrower);
                let _ = t.fac.try_deposit_collateral(&t.borrower, &t.tmmf, &bal);
            }
            Op::Release(a) => {
                if let Ok(Ok(())) =
                    t.fac
                        .try_withdraw_collateral(&t.borrower, &t.tmmf, &(a as i128 * U))
                {
                    within_limit_now(&t, n);
                }
            }
            Op::Draw(a, d) => {
                let to = MuxedAddress::from(Address::generate(&t.e));
                if let Ok(Ok(id)) =
                    t.fac
                        .try_draw(&t.borrower, &(a as i128 * U), &(d as u64 * DAYS), &to)
                {
                    draws.push(id);
                    within_limit_now(&t, n);
                }
            }
            Op::Repay(i, a) => {
                let _ = t.fac.try_repay(&t.borrower, &pick(i), &(a as i128 * U));
            }
            Op::Inbound(i, a) => {
                let id = pick(i);
                let w = MuxedAddress::new(t.fac_id.clone(), id);
                let amt = a as i128 * U;
                if t.usdc_t.balance(&t.borrower) >= amt {
                    t.usdc_t.transfer(&t.borrower, &w, &amt);
                    // a draw already closed, or never opened, sends it all back
                    let tx = BytesN::from_array(&t.e, &[(n % 256) as u8; 32]);
                    let from = MuxedAddress::from(t.borrower.clone());
                    let _ = t.fac.try_settle_inbound(&tx, &(n as u32), &id, &amt, &from);
                }
            }
            Op::Roll(i, d) => {
                if let Ok(Ok(_)) = t.fac.try_roll(&pick(i), &(d as u64 * DAYS), &(1_000 * U)) {
                    within_limit_now(&t, n);
                }
            }
            Op::Warp(s) => t.warp(s as u64),
            Op::Nav(pct) => {
                nav = (nav * (100 + pct as i128) / 100).max(1_000);
                t.nav(nav);
            }
            Op::Call => {
                let _ = t.fac.try_margin_call(&t.borrower);
            }
            Op::Cure => {
                let _ = t.fac.try_cure(&t.borrower);
            }
            Op::Liquidate => {
                let _ = t.fac.try_liquidate(&t.borrower);
            }
            Op::Buy(a) => {
                let _ = t.fac.try_buy_collateral(
                    &t.liquidator,
                    &t.borrower,
                    &t.tmmf,
                    &(a as i128 * U),
                    &i128::MAX,
                );
            }
            Op::Redeem => {
                let _ = t
                    .fac
                    .try_redeem_collateral(&t.borrower, &t.tmmf, &(1_000_000 * U));
            }
            Op::Claim => {
                let _ = t.fac.try_claim_redemption(&t.borrower, &0);
            }
            Op::Resolve => {
                let _ = t.fac.try_resolve(&t.borrower);
            }
            Op::Clawback(a) => {
                let _ = t
                    .fund
                    .try_clawback_pledge(&t.fac_id, &t.borrower, &(a as i128 * U));
            }
            Op::AfterHours(bps) => {
                t.fac.set_after_hours(&(bps as u32));
            }
            Op::Freeze(frozen) => {
                if frozen {
                    t.fund.freeze_holder(&t.borrower);
                } else {
                    t.fund.approve_holder(&t.borrower);
                }
            }
        }

        t.invariants();
        let p = t.fac.pool();
        // open draws carry exactly the pool's principal
        let open: i128 = draws
            .iter()
            .filter_map(|id| t.fac.draw_info(id))
            .map(|d| d.principal)
            .sum();
        assert_eq!(open, p.principal, "principal mismatch at step {n}");
        // shares are conserved
        let held: i128 = lenders.iter().map(|l| t.fac.shares_of(l)).sum();
        assert_eq!(held + p.queued, p.shares, "share mismatch at step {n}");
        // the share price only falls when a loss is booked
        let price = t.fac.share_price();
        if p.losses == last_losses {
            assert!(
                price + 1 >= last_price,
                "share price fell {last_price} -> {price} at step {n}"
            );
        }
        last_price = price;
        last_losses = p.losses;
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, .. ProptestConfig::default() })]
    #[test]
    fn accounting_invariants_hold(ops in proptest::collection::vec(op(), 1..60)) {
        run(ops);
    }
}
