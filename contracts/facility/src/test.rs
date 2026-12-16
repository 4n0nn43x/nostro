extern crate std;

use super::*;
use nostro_fund::{TreasuryFund, TreasuryFundClient};
use nostro_oracle::{Asset as OAsset, NavOracle, NavOracleClient};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, IssuerFlags, Ledger, MockAuth, MockAuthInvoke, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, MuxedAddress,
};

/// One whole unit of a 7-decimal token.
pub const U: i128 = 10_000_000;
/// Wednesday 2026-12-16 15:00 UTC.
pub const WED: u64 = 1_797_433_200;
pub const HOUR: u64 = 3_600;
pub const DAYS: u64 = 86_400;
pub const NAV0: i128 = 115_691_246; // USDY NAV read from RedStone mainnet on 2026-12-16

pub fn err(x: Error) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(x as u32)
}

pub struct T {
    pub e: Env,
    pub fac: FacilityClient<'static>,
    pub fac_id: Address,
    pub oracle: NavOracleClient<'static>,
    pub fund: TreasuryFundClient<'static>,
    pub usdc: StellarAssetClient<'static>,
    pub usdc_t: TokenClient<'static>,
    pub tmmf: Address,
    pub tmmf_t: TokenClient<'static>,
    pub publisher: Address,
    pub lender: Address,
    pub borrower: Address,
    pub liquidator: Address,
}

pub fn params() -> Params {
    Params {
        max_price_age: 36 * HOUR,
        liq_price_age: 4 * DAYS,
        max_tenor: 7 * DAYS,
        grace_period: 24 * HOUR,
        reserve_bps: 1_000,
        auction_start_bps: 100,
        auction_max_bps: 500,
        auction_duration: 6 * HOUR,
    }
}

pub fn calendar() -> Calendar {
    Calendar {
        closed_weekdays: 0b110_0000, // Saturday, Sunday
        utc_offset: -5 * 3_600,      // New York (EST)
        open_from: 0,
        open_to: 86_400,
    }
}

impl T {
    pub fn new() -> T {
        let e = Env::default();
        e.mock_all_auths();
        e.cost_estimate().budget().reset_unlimited();
        e.ledger().set_timestamp(WED);

        let issuer = Address::generate(&e);
        let sac = e.register_stellar_asset_contract_v2(issuer);
        sac.issuer().set_flag(IssuerFlags::RequiredFlag);
        sac.issuer().set_flag(IssuerFlags::RevocableFlag);
        sac.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
        let tmmf = sac.address();
        let usdc_sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
        let usdc = StellarAssetClient::new(&e, &usdc_sac.address());

        let oracle_id = e.register(
            NavOracle,
            (
                Address::generate(&e),
                OAsset::Other(symbol_short!("USD")),
                8u32,
                43_200u32,
            ),
        );
        let oracle = NavOracleClient::new(&e, &oracle_id);
        let publisher = Address::generate(&e);
        oracle.set_publisher(&publisher, &true);

        let fund_id = e.register(
            TreasuryFund,
            (
                Address::generate(&e),
                tmmf.clone(),
                usdc_sac.address(),
                NAV0,
                DAYS,
            ),
        );
        StellarAssetClient::new(&e, &tmmf).set_admin(&fund_id);
        let fund = TreasuryFundClient::new(&e, &fund_id);

        let fac_id = e.register(
            Facility,
            (
                Address::generate(&e),
                Address::generate(&e),
                Address::generate(&e),
                usdc_sac.address(),
                oracle_id,
                params(),
                calendar(),
            ),
        );
        let fac = FacilityClient::new(&e, &fac_id);
        fund.approve_holder(&fac_id);
        fac.set_collateral(&tmmf, &9_000, &9_500, &Some(fund_id.clone()), &true);

        let lender = Address::generate(&e);
        let borrower = Address::generate(&e);
        let liquidator = Address::generate(&e);
        fund.approve_holder(&borrower);
        fund.approve_holder(&liquidator);
        usdc.mint(&lender, &(1_000_000 * U));
        usdc.mint(&borrower, &(300_000 * U));
        usdc.mint(&liquidator, &(500_000 * U));
        fund.subscribe(&borrower, &(200_000 * U));
        fac.set_borrower(&borrower, &(150_000 * U), &800, &true);
        fac.deposit(&lender, &(500_000 * U));

        let t = T {
            usdc_t: TokenClient::new(&e, &usdc_sac.address()),
            tmmf_t: TokenClient::new(&e, &tmmf),
            e,
            fac,
            fac_id,
            oracle,
            fund,
            usdc,
            tmmf,
            publisher,
            lender,
            borrower,
            liquidator,
        };
        t.nav(NAV0);
        t
    }

    pub fn now(&self) -> u64 {
        self.e.ledger().timestamp()
    }

    pub fn warp(&self, secs: u64) {
        self.e.ledger().set_timestamp(self.now() + secs);
    }

    pub fn nav(&self, nav: i128) {
        let a = OAsset::Stellar(self.tmmf.clone());
        if let Some(last) = self.oracle.lastprice(&a) {
            if last.timestamp >= self.now() {
                self.warp(1);
            }
        }
        self.oracle.set_price(
            &self.publisher,
            &OAsset::Stellar(self.tmmf.clone()),
            &nav,
            &self.now(),
        );
    }

    pub fn pledge(&self, shares: i128) {
        self.fac
            .deposit_collateral(&self.borrower, &self.tmmf, &shares);
    }

    pub fn draw(&self, amount: i128, tenor: u64) -> u64 {
        let to = Address::generate(&self.e);
        self.fac
            .draw(&self.borrower, &amount, &tenor, MuxedAddress::from(to))
    }

    /// Check the accounting identities that must hold after any operation.
    pub fn invariants(&self) {
        let p = self.fac.pool();
        let bal = self.usdc_t.balance(&self.fac_id);
        assert!(
            bal >= p.cash + p.owed,
            "balance {bal} < cash {} + owed {}",
            p.cash,
            p.owed
        );
        assert!(p.reserve >= 0 && p.reserve <= p.cash);
        assert!(p.principal >= 0 && p.interest >= 0 && p.in_default >= 0 && p.owed >= 0);
        assert!(self.fac.lender_assets() >= 0);
    }
}

// ---------------- happy path ----------------

#[test]
fn draw_to_muxed_payout_and_repay_by_third_party() {
    let t = T::new();
    t.pledge(100_000 * U);
    let payout = Address::generate(&t.e);
    let m = MuxedAddress::new(payout.clone(), 7u64);
    let id = t.fac.draw(&t.borrower, &(100_000 * U), &(3 * DAYS), &m);
    assert_eq!(t.usdc_t.balance(&payout), 100_000 * U);
    let price0 = t.fac.share_price();

    t.warp(2 * DAYS);
    let debt = t.fac.draw_debt(&id);
    let expected_interest = 100_000 * U * 800 * (2 * DAYS as i128) / (BPS * YEAR);
    assert_eq!(debt, 100_000 * U + expected_interest);

    let sender = Address::generate(&t.e); // e.g. the borrower's US settlement bank
    t.usdc.mint(&sender, &(200_000 * U));
    assert_eq!(t.fac.repay(&sender, &id, &(200_000 * U)), debt);
    assert_eq!(t.usdc_t.balance(&sender), 200_000 * U - debt);
    assert_eq!(t.fac.draw_info(&id), None);
    assert!(t.fac.borrower(&t.borrower).unwrap().draws.is_empty());

    let p = t.fac.pool();
    assert_eq!(p.principal, 0);
    assert_eq!(p.interest, 0);
    assert_eq!(p.reserve, expected_interest / 10);
    assert!(t.fac.share_price() > price0);
    t.invariants();
}

#[test]
fn interest_accrues_linearly_across_draws() {
    let t = T::new();
    t.pledge(150_000 * U);
    let a = t.draw(60_000 * U, 7 * DAYS);
    t.warp(DAYS);
    let b = t.draw(40_000 * U, 7 * DAYS);
    t.warp(DAYS);
    let ia = t.fac.draw_debt(&a) - 60_000 * U;
    let ib = t.fac.draw_debt(&b) - 40_000 * U;
    let p = t.fac.pool();
    assert!(
        (p.interest - (ia + ib)).abs() <= 2,
        "pool {} draws {}",
        p.interest,
        ia + ib
    );
    t.invariants();
}

// ---------------- limits ----------------

#[test]
fn draw_limits() {
    let t = T::new();
    t.pledge(100_000 * U); // 115_691 USDC of NAV, 90% LTV = 104_122
    assert_eq!(
        t.fac
            .try_draw(&t.borrower, &0, &DAYS, MuxedAddress::from(t.lender.clone())),
        Err(Ok(err(Error::BadAmount)))
    );
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &(105_000 * U), &DAYS, &to),
        Err(Ok(err(Error::OverCollateralLimit)))
    );
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &(8 * DAYS), &to),
        Err(Ok(err(Error::BadTenor)))
    );
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &0, &to),
        Err(Ok(err(Error::BadTenor)))
    );
    t.pledge(70_000 * U);
    assert_eq!(
        t.fac.try_draw(&t.borrower, &(150_001 * U), &DAYS, &to),
        Err(Ok(err(Error::OverLimit)))
    );
    let stranger = Address::generate(&t.e);
    assert_eq!(
        t.fac.try_draw(&stranger, &U, &DAYS, &to),
        Err(Ok(err(Error::UnknownBorrower)))
    );
    t.fac
        .set_borrower(&t.borrower, &(150_000 * U), &800, &false);
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::BorrowerInactive)))
    );
    t.fac.set_borrower(&t.borrower, &(150_000 * U), &800, &true);
    t.fac.set_paused(&true);
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::Paused)))
    );
    t.fac.set_paused(&false);
    t.draw(150_000 * U, DAYS);
}

#[test]
fn draw_cannot_exceed_free_liquidity() {
    let t = T::new();
    t.fac
        .withdraw(&t.lender, &(t.fac.shares_of(&t.lender) - 100_000 * U));
    let free = t.fac.free_liquidity();
    t.pledge(150_000 * U);
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &(free + 1), &DAYS, &to),
        Err(Ok(err(Error::InsufficientLiquidity)))
    );
    t.fac.draw(&t.borrower, &free, &DAYS, &to);
}

#[test]
fn unsupported_or_unauthorized_collateral_is_rejected() {
    let t = T::new();
    let other =
        t.e.register_stellar_asset_contract_v2(Address::generate(&t.e));
    StellarAssetClient::new(&t.e, &other.address()).mint(&t.borrower, &U);
    assert_eq!(
        t.fac
            .try_deposit_collateral(&t.borrower, &other.address(), &U),
        Err(Ok(err(Error::UnsupportedCollateral)))
    );
    // The issuer freezes the facility: the asset itself refuses the pledge.
    t.fund.freeze_holder(&t.fac_id);
    assert!(t
        .fac
        .try_deposit_collateral(&t.borrower, &t.tmmf, &U)
        .is_err());
}

// ---------------- calendar and price gates ----------------

#[test]
fn no_new_credit_on_weekends_or_holidays_but_repay_works() {
    let t = T::new();
    t.pledge(100_000 * U);
    let id = t.draw(10_000 * U, 5 * DAYS);
    assert!(t.fac.market_open());
    t.warp(3 * DAYS); // Saturday afternoon in New York
    t.nav(NAV0);
    assert!(!t.fac.market_open());
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::MarketClosed)))
    );
    assert_eq!(
        t.fac.try_roll(&id, &DAYS, &U),
        Err(Ok(err(Error::MarketClosed)))
    );
    t.usdc.mint(&t.borrower, &U);
    t.fac.repay(&t.borrower, &id, &U);

    t.warp(2 * DAYS); // Monday
    t.nav(NAV0);
    assert!(t.fac.market_open());
    let local = t.now() as i64 - 5 * 3_600;
    let today = (local / 86_400) as u32;
    t.fac.set_holidays(&soroban_sdk::vec![&t.e, today], &true);
    assert!(t.fac.is_holiday(&today));
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::MarketClosed)))
    );
    t.fac.set_holidays(&soroban_sdk::vec![&t.e, today], &false);
    t.draw(U, DAYS);
}

#[test]
fn trading_window_is_enforced() {
    let t = T::new();
    t.pledge(10_000 * U);
    // 9:00 to 16:00 New York; WED is 10:00 New York.
    t.fac.set_calendar(&Calendar {
        open_from: 9 * 3_600,
        open_to: 16 * 3_600,
        ..calendar()
    });
    t.draw(U, DAYS);
    t.warp(7 * HOUR); // 17:00 New York
    t.nav(NAV0);
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::MarketClosed)))
    );
}

#[test]
fn stale_or_missing_nav_blocks_new_credit_only() {
    let t = T::new();
    t.pledge(100_000 * U);
    let id = t.draw(10_000 * U, 5 * DAYS);
    t.warp(37 * HOUR);
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::PriceStale)))
    );
    assert_eq!(
        t.fac.try_withdraw_collateral(&t.borrower, &t.tmmf, &U),
        Err(Ok(err(Error::PriceStale)))
    );
    assert!(!t.fac.position(&t.borrower).price_fresh);
    t.fac.repay(&t.borrower, &id, &(20_000 * U));
    // with no debt, collateral is released without a price
    t.fac
        .withdraw_collateral(&t.borrower, &t.tmmf, &(100_000 * U));
    assert_eq!(t.fac.borrower(&t.borrower).unwrap().collateral.len(), 0);
}

#[test]
fn missing_price_is_reported() {
    let t = T::new();
    let issuer = Address::generate(&t.e);
    let sac = t.e.register_stellar_asset_contract_v2(issuer);
    t.fac
        .set_collateral(&sac.address(), &8_000, &9_000, &None, &true);
    StellarAssetClient::new(&t.e, &sac.address()).mint(&t.borrower, &(10 * U));
    t.fac
        .deposit_collateral(&t.borrower, &sac.address(), &(10 * U));
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::PriceMissing)))
    );
}

// ---------------- settlement through muxed contract addresses ----------------

#[test]
fn transfer_to_w_address_is_attributed_by_agent() {
    let t = T::new();
    t.pledge(100_000 * U);
    let id = t.draw(50_000 * U, 3 * DAYS);
    t.warp(DAYS);
    let debt = t.fac.draw_debt(&id);
    // The borrower's bank pays the draw's W address: W(facility, draw id).
    let w = MuxedAddress::new(t.fac_id.clone(), id);
    let bank = Address::generate(&t.e);
    t.usdc.mint(&bank, &(60_000 * U));
    t.usdc_t.transfer(&bank, &w, &debt);
    assert_eq!(t.fac.unallocated(), debt);
    assert_eq!(
        t.fac.try_apply_inbound(&id, &(debt + 1)),
        Err(Ok(err(Error::UnallocatedTooLow)))
    );
    assert_eq!(t.fac.apply_inbound(&id, &debt), debt);
    assert_eq!(t.fac.unallocated(), 0);
    assert_eq!(t.fac.draw_info(&id), None);
    t.invariants();
}

#[test]
fn partial_payments_go_to_interest_first() {
    let t = T::new();
    t.pledge(100_000 * U);
    let id = t.draw(50_000 * U, 3 * DAYS);
    t.warp(DAYS);
    let interest = t.fac.draw_debt(&id) - 50_000 * U;
    t.fac.repay(&t.borrower, &id, &(interest + 1_000 * U));
    let d = t.fac.draw_info(&id).unwrap();
    assert_eq!(d.interest, 0);
    assert_eq!(d.principal, 49_000 * U);
    t.invariants();
}

// ---------------- rolls ----------------

#[test]
fn roll_pays_interest_and_extends_maturity() {
    let t = T::new();
    t.pledge(100_000 * U);
    let id = t.draw(50_000 * U, 2 * DAYS);
    t.warp(DAYS);
    let before = t.usdc_t.balance(&t.borrower);
    let m = t.fac.roll(&id, &(5 * DAYS), &(1_000 * U));
    assert_eq!(m, t.now() + 5 * DAYS);
    let d = t.fac.draw_info(&id).unwrap();
    assert_eq!(d.interest, 0);
    assert_eq!(d.principal, 50_000 * U);
    let paid = before - t.usdc_t.balance(&t.borrower);
    assert!(paid > 0 && paid < 1_000 * U, "only the interest is kept");
    t.warp(6 * DAYS);
    t.nav(NAV0);
    assert_eq!(
        t.fac.try_roll(&id, &DAYS, &(1_000 * U)),
        Err(Ok(err(Error::Overdue)))
    );
}

// ---------------- margin calls ----------------

#[test]
fn nav_drop_margin_call_then_cure_with_more_collateral() {
    let t = T::new();
    t.pledge(100_000 * U);
    t.draw(100_000 * U, 5 * DAYS);
    assert_eq!(
        t.fac.try_margin_call(&t.borrower),
        Err(Ok(err(Error::Healthy)))
    );
    t.warp(HOUR);
    t.nav(NAV0 * 90 / 100);
    assert!(t.fac.position(&t.borrower).health_bps < BPS);
    let deadline = t.fac.margin_call(&t.borrower);
    assert_eq!(deadline, t.now() + 24 * HOUR);
    assert_eq!(
        t.fac.try_margin_call(&t.borrower),
        Err(Ok(err(Error::MarginCallActive)))
    );
    let to = MuxedAddress::from(t.lender.clone());
    assert_eq!(
        t.fac.try_draw(&t.borrower, &U, &DAYS, &to),
        Err(Ok(err(Error::MarginCallActive)))
    );
    assert_eq!(
        t.fac.try_cure(&t.borrower),
        Err(Ok(err(Error::StillUnhealthy)))
    );
    t.pledge(30_000 * U);
    t.fac.cure(&t.borrower);
    assert_eq!(t.fac.position(&t.borrower).call_deadline, 0);
    assert_eq!(
        t.fac.try_cure(&t.borrower),
        Err(Ok(err(Error::NoMarginCall)))
    );
}

#[test]
fn liquidation_waits_for_grace_period() {
    let t = T::new();
    t.pledge(100_000 * U);
    t.draw(100_000 * U, 5 * DAYS);
    t.warp(HOUR);
    t.nav(NAV0 * 90 / 100);
    t.fac.margin_call(&t.borrower);
    assert_eq!(
        t.fac.try_liquidate(&t.borrower),
        Err(Ok(err(Error::GracePeriod)))
    );
    t.warp(24 * HOUR);
    let lender_assets = t.fac.lender_assets();
    let claim = t.fac.liquidate(&t.borrower);
    assert!(claim > 100_000 * U);
    // seizing does not move the share price: the claim replaces the loan
    assert!((t.fac.lender_assets() - lender_assets).abs() <= 2);
    let b = t.fac.borrower(&t.borrower).unwrap();
    assert!(b.defaulted && !b.active && b.draws.is_empty());
    assert_eq!(t.fac.pool().in_default, claim);
    t.invariants();
}

#[test]
fn healthy_borrower_cannot_be_liquidated_after_recovery() {
    let t = T::new();
    t.pledge(100_000 * U);
    t.draw(100_000 * U, 5 * DAYS);
    t.warp(HOUR);
    t.nav(NAV0 * 90 / 100);
    t.fac.margin_call(&t.borrower);
    t.warp(24 * HOUR);
    t.nav(NAV0);
    assert_eq!(
        t.fac.try_liquidate(&t.borrower),
        Err(Ok(err(Error::Healthy)))
    );
}

fn defaulted_by_overdue(t: &T) -> i128 {
    t.pledge(100_000 * U);
    t.draw(80_000 * U, 2 * DAYS);
    t.warp(2 * DAYS + 1);
    t.nav(NAV0);
    t.fac.margin_call(&t.borrower);
    t.warp(24 * HOUR);
    t.nav(NAV0);
    t.fac.liquidate(&t.borrower)
}

// ---------------- auction ----------------

#[test]
fn auction_sells_only_what_the_debt_needs_and_returns_the_rest() {
    let t = T::new();
    let claim = defaulted_by_overdue(&t);
    let q0 = t.fac.quote_buy(&t.borrower, &t.tmmf, &(100_000 * U));
    assert_eq!(q0.discount_bps, 100);
    t.warp(3 * HOUR);
    let q = t.fac.quote_buy(&t.borrower, &t.tmmf, &(100_000 * U));
    assert_eq!(q.discount_bps, 300);
    assert!(q.amount < 100_000 * U);
    assert!(q.cost >= claim && q.cost - claim < U);

    // an address the fund issuer never approved cannot take the shares
    let outsider = Address::generate(&t.e);
    t.usdc.mint(&outsider, &(200_000 * U));
    assert!(t
        .fac
        .try_buy_collateral(
            &outsider,
            &t.borrower,
            &t.tmmf,
            &(100_000 * U),
            &(200_000 * U)
        )
        .is_err());
    assert_eq!(
        t.fac.try_buy_collateral(
            &t.liquidator,
            &t.borrower,
            &t.tmmf,
            &(100_000 * U),
            &(q.cost - 1)
        ),
        Err(Ok(err(Error::SlippageExceeded)))
    );
    let got = t
        .fac
        .buy_collateral(&t.liquidator, &t.borrower, &t.tmmf, &(100_000 * U), &q.cost);
    assert_eq!(t.tmmf_t.balance(&t.liquidator), got.amount);
    let lot = t.fac.lot(&t.borrower).unwrap();
    assert_eq!(lot.debt, 0);
    assert_eq!(t.fac.pool().in_default, 0);

    let before = t.tmmf_t.balance(&t.borrower);
    assert_eq!(t.fac.resolve(&t.borrower), 0);
    assert_eq!(
        t.tmmf_t.balance(&t.borrower) - before,
        100_000 * U - got.amount
    );
    assert_eq!(t.fac.lot(&t.borrower), None);
    assert!(!t.fac.borrower(&t.borrower).unwrap().defaulted);
    assert_eq!(t.fac.pool().owed, 0);
    t.invariants();
}

/// Regression for a bug seen on testnet: the buyer signs at simulation time,
/// the auction price drops before execution, and a transfer of the exact
/// cost would no longer match the signed amount. The buyer signs `max_cost`.
#[test]
fn buyer_signature_survives_a_price_move() {
    let t = T::new();
    defaulted_by_overdue(&t);
    let max_cost = 120_000 * U;
    let amount = 50_000 * U;
    t.warp(2 * HOUR); // the discount grew since the buyer signed
    t.nav(NAV0);
    let usdc = t.usdc_t.address.clone();
    let sub = [MockAuthInvoke {
        contract: &usdc,
        fn_name: "transfer",
        args: (t.liquidator.clone(), t.fac_id.clone(), max_cost).into_val(&t.e),
        sub_invokes: &[],
    }];
    t.e.mock_auths(&[MockAuth {
        address: &t.liquidator,
        invoke: &MockAuthInvoke {
            contract: &t.fac_id,
            fn_name: "buy_collateral",
            args: (
                t.liquidator.clone(),
                t.borrower.clone(),
                t.tmmf.clone(),
                amount,
                max_cost,
            )
                .into_val(&t.e),
            sub_invokes: &sub,
        },
    }]);
    let before = t.usdc_t.balance(&t.liquidator);
    let q = t
        .fac
        .buy_collateral(&t.liquidator, &t.borrower, &t.tmmf, &amount, &max_cost);
    assert_eq!(before - t.usdc_t.balance(&t.liquidator), q.cost);
    assert!(q.cost < max_cost);
}

#[test]
fn auction_discount_is_capped() {
    let t = T::new();
    defaulted_by_overdue(&t);
    t.warp(48 * HOUR);
    t.nav(NAV0);
    assert_eq!(t.fac.quote_buy(&t.borrower, &t.tmmf, &U).discount_bps, 500);
}

// ---------------- redemption with the fund's transfer agent ----------------

#[test]
fn redemption_at_nav_after_auction_window() {
    let t = T::new();
    let claim = defaulted_by_overdue(&t);
    assert_eq!(
        t.fac
            .try_redeem_collateral(&t.borrower, &t.tmmf, &(100_000 * U)),
        Err(Ok(err(Error::AuctionRunning)))
    );
    t.warp(6 * HOUR);
    let ticket = t
        .fac
        .redeem_collateral(&t.borrower, &t.tmmf, &(100_000 * U));
    let lot = t.fac.lot(&t.borrower).unwrap();
    let redeemed = lot.pending.get(0).unwrap().amount;
    assert!(
        redeemed < 100_000 * U,
        "only what the debt needs is redeemed"
    );
    assert_eq!(t.fund.ticket(&ticket).unwrap().owner, t.fac_id);
    assert!(t.fac.try_claim_redemption(&t.borrower, &0).is_err()); // settlement delay
    assert_eq!(
        t.fac.try_resolve(&t.borrower),
        Err(Ok(err(Error::LotNotExhausted)))
    );
    t.warp(DAYS);
    let got = t.fac.claim_redemption(&t.borrower, &0);
    assert!(got >= claim);
    let lot = t.fac.lot(&t.borrower).unwrap();
    assert_eq!(lot.debt, 0);
    let before = t.tmmf_t.balance(&t.borrower);
    t.fac.resolve(&t.borrower);
    assert_eq!(
        t.tmmf_t.balance(&t.borrower) - before,
        100_000 * U - redeemed
    );
    t.invariants();
}

// ---------------- losses ----------------

#[test]
fn shortfall_hits_reserve_first_then_lenders() {
    let t = T::new();
    // build a reserve with a normal loan first
    t.pledge(150_000 * U);
    let id = t.draw(100_000 * U, 7 * DAYS);
    t.warp(6 * DAYS);
    t.nav(NAV0);
    t.usdc.mint(&t.borrower, &(200_000 * U));
    t.fac.repay(&t.borrower, &id, &(200_000 * U));
    let reserve = t.fac.pool().reserve;
    assert!(reserve > 0);

    t.draw(150_000 * U, 2 * DAYS);
    t.warp(HOUR);
    t.nav(NAV0 / 2); // collateral crashes to 50%
    t.fac.margin_call(&t.borrower);
    t.warp(24 * HOUR);
    t.nav(NAV0 / 2);
    let claim = t.fac.liquidate(&t.borrower);
    t.warp(6 * HOUR);
    t.nav(NAV0 / 2);
    let q = t.fac.buy_collateral(
        &t.liquidator,
        &t.borrower,
        &t.tmmf,
        &(150_000 * U),
        &(200_000 * U),
    );
    assert_eq!(q.amount, 150_000 * U);
    let remaining = t.fac.lot(&t.borrower).unwrap().debt;
    assert_eq!(remaining, claim - q.cost);
    let price_before = t.fac.share_price();
    let shortfall = t.fac.resolve(&t.borrower);
    assert_eq!(shortfall, remaining);
    let p = t.fac.pool();
    assert_eq!(p.reserve, 0);
    assert_eq!(p.losses, remaining - reserve);
    assert_eq!(p.in_default, 0);
    assert!(t.fac.share_price() < price_before);
    t.invariants();
}

#[test]
fn defaulted_debt_can_be_settled_in_cash() {
    let t = T::new();
    let claim = defaulted_by_overdue(&t);
    let friend = Address::generate(&t.e);
    t.usdc.mint(&friend, &(claim * 2));
    assert_eq!(
        t.fac.settle_default(&friend, &t.borrower, &(claim * 2)),
        claim
    );
    t.fac.resolve(&t.borrower);
    assert_eq!(t.tmmf_t.balance(&t.fac_id), 0);
    t.invariants();
}

// ---------------- lenders ----------------

#[test]
fn withdrawal_queue_is_fifo_and_fills_from_repayments() {
    let t = T::new();
    let l2 = Address::generate(&t.e);
    t.usdc.mint(&l2, &(100_000 * U));
    t.fac.deposit(&l2, &(100_000 * U));
    t.fac.withdraw(&t.lender, &t.fac.shares_of(&t.lender)); // leave only l2's cash plus nothing
    t.fac.deposit(&t.lender, &(100_000 * U));
    t.pledge(170_000 * U);
    t.fac.set_borrower(&t.borrower, &(200_000 * U), &800, &true);
    let id = t.draw(170_000 * U, 3 * DAYS);
    let s1 = t.fac.shares_of(&l2);
    let s2 = t.fac.shares_of(&t.lender);
    assert_eq!(
        t.fac.try_withdraw(&l2, &s1),
        Err(Ok(err(Error::InsufficientLiquidity)))
    );
    let q1 = t.fac.request_withdraw(&l2, &s1);
    let q2 = t.fac.request_withdraw(&t.lender, &s2);
    assert_eq!((q1, q2), (0, 1));
    assert_eq!(t.fac.free_liquidity(), 0);
    t.warp(DAYS);
    t.usdc.mint(&t.borrower, &(120_000 * U));
    t.fac.repay(&t.borrower, &id, &(120_000 * U));
    assert_eq!(t.fac.process_queue(&10), 1);
    assert_eq!(t.fac.queue_entry(&0), None);
    assert!(t.usdc_t.balance(&l2) >= 100_000 * U);
    let left = t.fac.queue_entry(&1).unwrap().shares;
    assert!(left > 0 && left < s2);
    t.usdc.mint(&t.borrower, &(200_000 * U));
    t.fac.repay(&t.borrower, &id, &(200_000 * U));
    assert_eq!(t.fac.process_queue(&10), 1);
    assert_eq!(t.fac.pool().shares, 0);
    t.invariants();
}

#[test]
fn shares_are_transferable() {
    let t = T::new();
    let other = Address::generate(&t.e);
    let s = t.fac.shares_of(&t.lender);
    t.fac.transfer_shares(&t.lender, &other, &(s / 2));
    assert_eq!(t.fac.shares_of(&other), s / 2);
    assert_eq!(
        t.fac.try_transfer_shares(&other, &t.lender, &s),
        Err(Ok(err(Error::InsufficientShares)))
    );
}

#[test]
fn first_depositor_cannot_inflate_share_price() {
    let t = T::new();
    t.fac.withdraw(&t.lender, &t.fac.shares_of(&t.lender));
    assert_eq!(t.fac.pool().shares, 0);
    let attacker = Address::generate(&t.e);
    t.usdc.mint(&attacker, &(1_000_000 * U));
    t.fac.deposit(&attacker, &1);
    // donation straight to the contract is not counted as pool cash
    t.usdc_t.transfer(&attacker, &t.fac_id, &(100_000 * U));
    let victim = Address::generate(&t.e);
    t.usdc.mint(&victim, &(1_000 * U));
    assert!(t.fac.deposit(&victim, &(1_000 * U)) > 0);
    assert!(t.fac.preview_withdraw(&t.fac.shares_of(&victim)) >= 1_000 * U - 1);
}

#[test]
fn collateral_release_respects_ltv() {
    let t = T::new();
    t.pledge(100_000 * U);
    t.draw(80_000 * U, 3 * DAYS);
    assert_eq!(
        t.fac
            .try_withdraw_collateral(&t.borrower, &t.tmmf, &(30_000 * U)),
        Err(Ok(err(Error::OverCollateralLimit)))
    );
    t.fac
        .withdraw_collateral(&t.borrower, &t.tmmf, &(20_000 * U));
    assert_eq!(
        t.fac
            .try_withdraw_collateral(&t.borrower, &t.tmmf, &(90_000 * U)),
        Err(Ok(err(Error::NotEnoughCollateral)))
    );
}

#[test]
fn reserve_withdrawal_and_params_validation() {
    let t = T::new();
    t.pledge(100_000 * U);
    let id = t.draw(50_000 * U, 3 * DAYS);
    t.warp(2 * DAYS);
    t.nav(NAV0);
    t.fac.repay(&t.borrower, &id, &(60_000 * U));
    let r = t.fac.pool().reserve;
    let to = Address::generate(&t.e);
    t.fac.withdraw_reserve(&to, &r);
    assert_eq!(t.usdc_t.balance(&to), r);
    assert_eq!(
        t.fac.try_withdraw_reserve(&to, &1),
        Err(Ok(err(Error::BadAmount)))
    );
    let mut bad = params();
    bad.auction_start_bps = 600;
    assert_eq!(t.fac.try_set_params(&bad), Err(Ok(err(Error::BadParams))));
    assert_eq!(
        t.fac
            .try_set_collateral(&t.tmmf, &9_600, &9_500, &None, &true),
        Err(Ok(err(Error::BadParams)))
    );
    t.invariants();
}

// ---------------- authorization ----------------

#[test]
fn privileged_calls_need_their_role() {
    let t = T::new();
    t.e.set_auths(&[]);
    let x = Address::generate(&t.e);
    assert!(t.fac.try_set_borrower(&x, &1, &1, &true).is_err());
    assert!(t.fac.try_set_paused(&true).is_err());
    assert!(t.fac.try_set_params(&params()).is_err());
    assert!(t.fac.try_apply_inbound(&1, &1).is_err());
    assert!(t.fac.try_withdraw_reserve(&x, &1).is_err());
    assert!(t
        .fac
        .try_set_holidays(&soroban_sdk::vec![&t.e, 1u32], &true)
        .is_err());
    assert!(t
        .fac
        .try_draw(&t.borrower, &U, &DAYS, MuxedAddress::from(x.clone()))
        .is_err());
}

#[test]
fn draw_requires_borrower_signature() {
    let t = T::new();
    t.pledge(10_000 * U);
    let to = Address::generate(&t.e);
    t.fac.draw(&t.borrower, &U, &DAYS, MuxedAddress::from(to));
    let auths = t.e.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, t.borrower);
}

mod prop;
