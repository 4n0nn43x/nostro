//! NAV oracle with the SEP-40 read interface.
//!
//! The read side (`base`, `assets`, `decimals`, `resolution`, `lastprice`,
//! `price`, `prices`) matches SEP-40 and the RedStone deployment on Stellar
//! mainnet (8 decimals, `PriceData { price, timestamp }`), so a consumer
//! written against this contract can point at RedStone without a code change.
//! The write side lets allow-listed publishers push a fund's net asset value.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    BytesN, ContractExecutable, Env, Symbol, Vec,
};

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotPublisher = 1,
    BadPrice = 2,
    StaleUpdate = 3,
    FutureTimestamp = 4,
}

#[contracttype]
enum Key {
    Admin,
    Base,
    Decimals,
    Resolution,
    Assets,
    Publisher(Address),
    History(Asset),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PricePublished {
    #[topic]
    pub asset: Asset,
    pub price: i128,
    pub timestamp: u64,
    pub publisher: Address,
}

/// Records kept per asset. Older records are dropped first.
pub const HISTORY: u32 = 96;
/// Publishers may stamp a price at most this far ahead of the ledger clock.
pub const MAX_CLOCK_SKEW: u64 = 60;

const DAY_LEDGERS: u32 = 17_280;
const TTL_MIN: u32 = 30 * DAY_LEDGERS;
const TTL_MAX: u32 = 120 * DAY_LEDGERS;

#[contract]
pub struct NavOracle;

#[contractimpl]
impl NavOracle {
    pub fn __constructor(e: Env, admin: Address, base: Asset, decimals: u32, resolution: u32) {
        let s = e.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Base, &base);
        s.set(&Key::Decimals, &decimals);
        s.set(&Key::Resolution, &resolution);
        s.set(&Key::Assets, &Vec::<Asset>::new(&e));
    }

    // ----- SEP-40 read interface -----

    pub fn base(e: Env) -> Asset {
        bump(&e);
        e.storage().instance().get(&Key::Base).unwrap()
    }

    pub fn assets(e: Env) -> Vec<Asset> {
        bump(&e);
        e.storage().instance().get(&Key::Assets).unwrap()
    }

    pub fn decimals(e: Env) -> u32 {
        bump(&e);
        e.storage().instance().get(&Key::Decimals).unwrap()
    }

    pub fn resolution(e: Env) -> u32 {
        bump(&e);
        e.storage().instance().get(&Key::Resolution).unwrap()
    }

    /// Most recent price, or `None` if the asset was never published.
    pub fn lastprice(e: Env, asset: Asset) -> Option<PriceData> {
        bump(&e);
        let h = history(&e, &asset);
        h.last()
    }

    /// Latest price published at or before `timestamp`.
    pub fn price(e: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        bump(&e);
        let h = history(&e, &asset);
        let mut i = h.len();
        while i > 0 {
            i -= 1;
            let p = h.get_unchecked(i);
            if p.timestamp <= timestamp {
                return Some(p);
            }
        }
        None
    }

    /// Up to `records` most recent prices, newest first.
    pub fn prices(e: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        bump(&e);
        let h = history(&e, &asset);
        if h.is_empty() {
            return None;
        }
        let mut out = Vec::new(&e);
        let mut i = h.len();
        while i > 0 && out.len() < records {
            i -= 1;
            out.push_back(h.get_unchecked(i));
        }
        Some(out)
    }

    // ----- publishing -----

    pub fn set_publisher(e: Env, publisher: Address, enabled: bool) {
        admin(&e).require_auth();
        let k = Key::Publisher(publisher);
        if enabled {
            e.storage().persistent().set(&k, &true);
            e.storage().persistent().extend_ttl(&k, TTL_MIN, TTL_MAX);
        } else {
            e.storage().persistent().remove(&k);
        }
    }

    pub fn is_publisher(e: Env, publisher: Address) -> bool {
        e.storage().persistent().has(&Key::Publisher(publisher))
    }

    /// Publish a price. Timestamps must increase per asset and may not run
    /// ahead of the ledger clock by more than [`MAX_CLOCK_SKEW`].
    pub fn set_price(e: Env, publisher: Address, asset: Asset, price: i128, timestamp: u64) {
        publisher.require_auth();
        let pk = Key::Publisher(publisher.clone());
        if !e.storage().persistent().has(&pk) {
            panic_with_error!(&e, Error::NotPublisher);
        }
        e.storage().persistent().extend_ttl(&pk, TTL_MIN, TTL_MAX);
        if price <= 0 {
            panic_with_error!(&e, Error::BadPrice);
        }
        if timestamp > e.ledger().timestamp() + MAX_CLOCK_SKEW {
            panic_with_error!(&e, Error::FutureTimestamp);
        }
        let mut h = history(&e, &asset);
        if let Some(last) = h.last() {
            if timestamp <= last.timestamp {
                panic_with_error!(&e, Error::StaleUpdate);
            }
        } else {
            let mut assets: Vec<Asset> = e.storage().instance().get(&Key::Assets).unwrap();
            assets.push_back(asset.clone());
            e.storage().instance().set(&Key::Assets, &assets);
        }
        h.push_back(PriceData { price, timestamp });
        while h.len() > HISTORY {
            h.pop_front();
        }
        let hk = Key::History(asset.clone());
        e.storage().persistent().set(&hk, &h);
        e.storage().persistent().extend_ttl(&hk, TTL_MIN, TTL_MAX);
        bump(&e);
        PricePublished {
            asset,
            price,
            timestamp,
            publisher,
        }
        .publish(&e);
    }

    pub fn admin(e: Env) -> Address {
        admin(&e)
    }

    pub fn set_admin(e: Env, new_admin: Address) {
        admin(&e).require_auth();
        e.storage().instance().set(&Key::Admin, &new_admin);
    }

    pub fn upgrade(e: Env, wasm_hash: BytesN<32>) {
        admin(&e).require_auth();
        e.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }
}

fn admin(e: &Env) -> Address {
    e.storage().instance().get(&Key::Admin).unwrap()
}

fn history(e: &Env, asset: &Asset) -> Vec<PriceData> {
    let k = Key::History(asset.clone());
    match e.storage().persistent().get(&k) {
        Some(h) => {
            e.storage().persistent().extend_ttl(&k, TTL_MIN, TTL_MAX);
            h
        }
        None => Vec::new(e),
    }
}

fn bump(e: &Env) {
    e.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
}

#[cfg(test)]
mod test;
