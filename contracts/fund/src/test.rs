extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, IssuerFlags, Ledger},
    token::{StellarAssetClient, TokenClient},
    Env,
};

fn err(x: Error) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(x as u32)
}

struct T {
    e: Env,
    fund: TreasuryFundClient<'static>,
    shares: TokenClient<'static>,
    usdc: StellarAssetClient<'static>,
    usdc_t: TokenClient<'static>,
}

fn setup() -> T {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(1_000_000);
    let issuer = Address::generate(&e);
    let sac = e.register_stellar_asset_contract_v2(issuer.clone());
    sac.issuer().set_flag(IssuerFlags::RequiredFlag);
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    sac.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
    let usdc_sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
    let manager = Address::generate(&e);
    let id = e.register(
        TreasuryFund,
        (
            manager,
            sac.address(),
            usdc_sac.address(),
            115_691_246i128,
            86_400u64,
        ),
    );
    StellarAssetClient::new(&e, &sac.address()).set_admin(&id);
    T {
        fund: TreasuryFundClient::new(&e, &id),
        shares: TokenClient::new(&e, &sac.address()),
        usdc: StellarAssetClient::new(&e, &usdc_sac.address()),
        usdc_t: TokenClient::new(&e, &usdc_sac.address()),
        e,
    }
}

#[test]
fn subscribe_requires_approval() {
    let t = setup();
    let inv = Address::generate(&t.e);
    t.usdc.mint(&inv, &10_000_000_000);
    assert!(t.fund.try_subscribe(&inv, &1_000_000_000).is_err());
    t.fund.approve_holder(&inv);
    assert!(t.fund.is_holder(&inv));
    let s = t.fund.subscribe(&inv, &1_156_912_460);
    assert_eq!(s, 1_000_000_000);
    assert_eq!(t.shares.balance(&inv), 1_000_000_000);
}

#[test]
fn redeem_after_settlement_delay() {
    let t = setup();
    let inv = Address::generate(&t.e);
    t.usdc.mint(&inv, &10_000_000_000);
    t.fund.approve_holder(&inv);
    t.fund.subscribe(&inv, &1_156_912_460);
    t.e.ledger().set_timestamp(1_000_000 + 3_600);
    t.fund.set_nav(&116_000_000);
    let id = t.fund.request_redeem(&inv, &500_000_000);
    assert_eq!(t.shares.balance(&inv), 500_000_000);
    assert_eq!(t.fund.pending(), 580_000_000);
    assert_eq!(t.fund.try_claim(&id), Err(Ok(err(Error::NotReady))));
    t.e.ledger().set_timestamp(1_000_000 + 3_600 + 86_400);
    let before = t.usdc_t.balance(&inv);
    assert_eq!(t.fund.claim(&id), 580_000_000);
    assert_eq!(t.usdc_t.balance(&inv) - before, 580_000_000);
    assert_eq!(t.fund.pending(), 0);
    assert_eq!(t.fund.try_claim(&id), Err(Ok(err(Error::UnknownTicket))));
}

#[test]
fn freeze_blocks_transfers_and_clawback_works() {
    let t = setup();
    let a = Address::generate(&t.e);
    let b = Address::generate(&t.e);
    t.usdc.mint(&a, &10_000_000_000);
    t.fund.approve_holder(&a);
    t.fund.approve_holder(&b);
    t.fund.subscribe(&a, &1_156_912_460);
    t.fund.freeze_holder(&a);
    assert!(t.shares.try_transfer(&a, &b, &1).is_err());
    t.fund.clawback(&a, &100_000_000);
    assert_eq!(t.shares.balance(&a), 900_000_000);
    t.fund.approve_holder(&a);
    t.shares.transfer(&a, &b, &1);
}

#[test]
fn unapproved_address_cannot_receive_shares() {
    let t = setup();
    let a = Address::generate(&t.e);
    let outsider = Address::generate(&t.e);
    t.usdc.mint(&a, &10_000_000_000);
    t.fund.approve_holder(&a);
    t.fund.subscribe(&a, &1_156_912_460);
    assert!(t.shares.try_transfer(&a, &outsider, &1).is_err());
}

#[test]
fn bad_inputs() {
    let t = setup();
    let a = Address::generate(&t.e);
    assert_eq!(t.fund.try_set_nav(&0), Err(Ok(err(Error::BadNav))));
    assert_eq!(t.fund.try_subscribe(&a, &0), Err(Ok(err(Error::BadAmount))));
    assert_eq!(
        t.fund.try_request_redeem(&a, &0),
        Err(Ok(err(Error::BadAmount)))
    );
}
