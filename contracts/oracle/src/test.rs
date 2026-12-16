extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    Env,
};

fn err(x: Error) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(x as u32)
}

fn setup() -> (Env, NavOracleClient<'static>, Address, Asset) {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(1_000_000);
    let admin = Address::generate(&e);
    let id = e.register(
        NavOracle,
        (
            admin.clone(),
            Asset::Other(symbol_short!("USD")),
            8u32,
            43_200u32,
        ),
    );
    let c = NavOracleClient::new(&e, &id);
    let publisher = Address::generate(&e);
    c.set_publisher(&publisher, &true);
    let asset = Asset::Stellar(Address::generate(&e));
    (e, c, publisher, asset)
}

#[test]
fn metadata_matches_redstone_layout() {
    let (_e, c, _p, _a) = setup();
    assert_eq!(c.decimals(), 8);
    assert_eq!(c.resolution(), 43_200);
    assert_eq!(c.base(), Asset::Other(symbol_short!("USD")));
    assert_eq!(c.assets().len(), 0);
}

#[test]
fn publish_and_read_history() {
    let (e, c, p, a) = setup();
    assert_eq!(c.lastprice(&a), None);
    c.set_price(&p, &a, &115_691_246, &999_000);
    c.set_price(&p, &a, &115_700_000, &999_500);
    e.ledger().set_timestamp(1_000_100);
    c.set_price(&p, &a, &115_710_000, &1_000_100);
    assert_eq!(c.assets().len(), 1);
    assert_eq!(c.lastprice(&a).unwrap().price, 115_710_000);
    assert_eq!(c.price(&a, &999_700).unwrap().price, 115_700_000);
    assert_eq!(c.price(&a, &998_000), None);
    let last2 = c.prices(&a, &2).unwrap();
    assert_eq!(last2.len(), 2);
    assert_eq!(last2.get(0).unwrap().timestamp, 1_000_100);
}

#[test]
fn history_is_bounded() {
    let (e, c, p, a) = setup();
    for i in 0..(HISTORY + 10) {
        e.ledger().set_timestamp(1_000_000 + i as u64);
        c.set_price(&p, &a, &(100 + i as i128), &(1_000_000 + i as u64));
    }
    assert_eq!(c.prices(&a, &1000).unwrap().len(), HISTORY);
}

#[test]
fn rejects_bad_updates() {
    let (e, c, p, a) = setup();
    let stranger = Address::generate(&e);
    assert_eq!(
        c.try_set_price(&stranger, &a, &1, &999_000),
        Err(Ok(err(Error::NotPublisher)))
    );
    assert_eq!(
        c.try_set_price(&p, &a, &0, &999_000),
        Err(Ok(err(Error::BadPrice)))
    );
    assert_eq!(
        c.try_set_price(&p, &a, &1, &(1_000_000 + MAX_CLOCK_SKEW + 1)),
        Err(Ok(err(Error::FutureTimestamp)))
    );
    c.set_price(&p, &a, &1, &999_000);
    assert_eq!(
        c.try_set_price(&p, &a, &2, &999_000),
        Err(Ok(err(Error::StaleUpdate)))
    );
    c.set_publisher(&p, &false);
    assert_eq!(
        c.try_set_price(&p, &a, &2, &999_001),
        Err(Ok(err(Error::NotPublisher)))
    );
}

#[test]
fn only_admin_manages_publishers() {
    let e = Env::default();
    let admin = Address::generate(&e);
    let id = e.register(
        NavOracle,
        (
            admin.clone(),
            Asset::Other(symbol_short!("USD")),
            8u32,
            43_200u32,
        ),
    );
    let c = NavOracleClient::new(&e, &id);
    let p = Address::generate(&e);
    assert!(c.try_set_publisher(&p, &true).is_err());
}
