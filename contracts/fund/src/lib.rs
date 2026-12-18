//! Transfer agent for a tokenized money market fund.
//!
//! The fund's shares are a classic Stellar asset issued with AUTH_REQUIRED,
//! AUTH_REVOCABLE and AUTH_CLAWBACK_ENABLED. The issuer hands the admin role
//! of the asset's Stellar Asset Contract (SAC) to this contract, which then:
//! - onboards investors (`approve_holder` -> SAC `set_authorized`),
//! - freezes or claws back holdings on the manager's order, including shares
//!   a holder pledged to a lending contract (`clawback_pledge`),
//! - sells shares at NAV for the cash token (`subscribe`),
//! - buys them back at NAV after a settlement delay (`request_redeem`, `claim`).
//!
//! Only holders the manager approved can receive shares: the SAC rejects any
//! transfer to an unapproved address, whatever contract initiates it.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error,
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, ContractExecutable, Env, IntoVal, Symbol,
};

/// A lending contract that holds pledged shares and books them per borrower
/// (the Nostro facility).
#[contractclient(name = "PledgeHolderClient")]
pub trait PledgeHolder {
    fn issuer_clawback(e: Env, asset: Address, borrower: Address, amount: i128);
}

pub const NAV_DECIMALS: u32 = 8;
pub const NAV_SCALE: i128 = 100_000_000;

const DAY_LEDGERS: u32 = 17_280;
// Rent is paid for the whole length of an extension, and testnet rent rose
// steeply once its state passed the target size (a fresh 56 KB code entry
// cost 429.5 XLM to extend to 120 days, the cap on one transaction's fee).
// Entries in use are extended on access, by a month at most; an entry idle
// for longer is archived and restored automatically when next used.
const TTL_MIN: u32 = 15 * DAY_LEDGERS;
const TTL_MAX: u32 = 30 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    BadNav = 2,
    UnknownTicket = 3,
    NotReady = 4,
    InsufficientLiquidity = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Ticket {
    pub owner: Address,
    pub shares: i128,
    pub cash: i128,
    pub ready_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NavData {
    pub nav: i128,
    pub timestamp: u64,
}

#[contracttype]
enum Key {
    Manager,
    Shares,
    Cash,
    Nav,
    Delay,
    NextTicket,
    Pending,
    Ticket(u64),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NavStruck {
    pub nav: i128,
    pub timestamp: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HolderStatus {
    #[topic]
    pub holder: Address,
    pub authorized: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Subscribed {
    #[topic]
    pub investor: Address,
    pub cash: i128,
    pub shares: i128,
    pub nav: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedemptionRequested {
    #[topic]
    pub holder: Address,
    pub ticket: u64,
    pub shares: i128,
    pub cash: i128,
    pub ready_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedemptionPaid {
    #[topic]
    pub owner: Address,
    pub ticket: u64,
    pub cash: i128,
}

#[contract]
pub struct TreasuryFund;

#[contractimpl]
impl TreasuryFund {
    /// `shares` is the SAC of the fund's classic asset; its admin must be
    /// transferred to this contract (`set_admin`) before onboarding holders.
    pub fn __constructor(
        e: Env,
        manager: Address,
        shares: Address,
        cash: Address,
        nav: i128,
        settlement_delay: u64,
    ) {
        if nav <= 0 {
            panic_with_error!(&e, Error::BadNav);
        }
        let s = e.storage().instance();
        s.set(&Key::Manager, &manager);
        s.set(&Key::Shares, &shares);
        s.set(&Key::Cash, &cash);
        s.set(
            &Key::Nav,
            &NavData {
                nav,
                timestamp: e.ledger().timestamp(),
            },
        );
        s.set(&Key::Delay, &settlement_delay);
        s.set(&Key::NextTicket, &1u64);
        s.set(&Key::Pending, &0i128);
    }

    // ----- holder registry (issuer controls) -----

    pub fn approve_holder(e: Env, holder: Address) {
        manager(&e).require_auth();
        sac(&e).set_authorized(&holder, &true);
        HolderStatus {
            holder,
            authorized: true,
        }
        .publish(&e);
    }

    pub fn freeze_holder(e: Env, holder: Address) {
        manager(&e).require_auth();
        sac(&e).set_authorized(&holder, &false);
        HolderStatus {
            holder,
            authorized: false,
        }
        .publish(&e);
    }

    pub fn clawback(e: Env, holder: Address, amount: i128) {
        manager(&e).require_auth();
        sac(&e).clawback(&holder, &amount);
    }

    /// Claw back `amount` shares that `borrower` pledged to the lending
    /// contract `lender`, which takes them off that borrower's books in the
    /// same call. Clawing back from `lender` directly would leave its books
    /// counting shares it no longer holds.
    pub fn clawback_pledge(e: Env, lender: Address, borrower: Address, amount: i128) {
        manager(&e).require_auth();
        if amount <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        // The lender calls the asset's clawback, which needs this contract's
        // authorization as the asset admin: grant it for that call only.
        let shares = shares_addr(&e);
        e.authorize_as_current_contract(vec![
            &e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: shares.clone(),
                    fn_name: Symbol::new(&e, "clawback"),
                    args: vec![&e, lender.into_val(&e), amount.into_val(&e)],
                },
                sub_invocations: vec![&e],
            }),
        ]);
        PledgeHolderClient::new(&e, &lender).issuer_clawback(&shares, &borrower, &amount);
    }

    pub fn is_holder(e: Env, holder: Address) -> bool {
        sac(&e).authorized(&holder)
    }

    // ----- NAV -----

    /// Strike the NAV (8 decimals, cash per share).
    pub fn set_nav(e: Env, nav: i128) {
        manager(&e).require_auth();
        if nav <= 0 {
            panic_with_error!(&e, Error::BadNav);
        }
        let d = NavData {
            nav,
            timestamp: e.ledger().timestamp(),
        };
        e.storage().instance().set(&Key::Nav, &d);
        bump(&e);
        NavStruck {
            nav,
            timestamp: d.timestamp,
        }
        .publish(&e);
    }

    pub fn nav(e: Env) -> NavData {
        e.storage().instance().get(&Key::Nav).unwrap()
    }

    // ----- primary market -----

    /// Buy shares at NAV with `cash` units of the cash token.
    pub fn subscribe(e: Env, investor: Address, cash: i128) -> i128 {
        investor.require_auth();
        if cash <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let nav = Self::nav(e.clone()).nav;
        let shares = cash * NAV_SCALE / nav;
        if shares <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        cash_token(&e).transfer(&investor, e.current_contract_address(), &cash);
        sac(&e).mint(&investor, &shares);
        bump(&e);
        Subscribed {
            investor,
            cash,
            shares,
            nav,
        }
        .publish(&e);
        shares
    }

    /// Burn `shares` now and lock their cash value at the current NAV. The
    /// cash is paid by `claim` once the settlement delay has passed.
    pub fn request_redeem(e: Env, holder: Address, shares: i128) -> u64 {
        holder.require_auth();
        if shares <= 0 {
            panic_with_error!(&e, Error::BadAmount);
        }
        let nav = Self::nav(e.clone()).nav;
        let cash = shares * nav / NAV_SCALE;
        TokenClient::new(&e, &shares_addr(&e)).burn(&holder, &shares);
        let s = e.storage().instance();
        let id: u64 = s.get(&Key::NextTicket).unwrap();
        s.set(&Key::NextTicket, &(id + 1));
        let pending: i128 = s.get(&Key::Pending).unwrap();
        s.set(&Key::Pending, &(pending + cash));
        let ready_at = e.ledger().timestamp() + s.get::<_, u64>(&Key::Delay).unwrap();
        let t = Ticket {
            owner: holder.clone(),
            shares,
            cash,
            ready_at,
        };
        let k = Key::Ticket(id);
        e.storage().persistent().set(&k, &t);
        e.storage().persistent().extend_ttl(&k, TTL_MIN, TTL_MAX);
        bump(&e);
        RedemptionRequested {
            holder,
            ticket: id,
            shares,
            cash,
            ready_at,
        }
        .publish(&e);
        id
    }

    /// Pay a matured redemption ticket to its owner. Anyone may call.
    pub fn claim(e: Env, ticket: u64) -> i128 {
        let k = Key::Ticket(ticket);
        let t: Ticket = match e.storage().persistent().get(&k) {
            Some(t) => t,
            None => panic_with_error!(&e, Error::UnknownTicket),
        };
        if e.ledger().timestamp() < t.ready_at {
            panic_with_error!(&e, Error::NotReady);
        }
        let token = cash_token(&e);
        if token.balance(&e.current_contract_address()) < t.cash {
            panic_with_error!(&e, Error::InsufficientLiquidity);
        }
        e.storage().persistent().remove(&k);
        let s = e.storage().instance();
        let pending: i128 = s.get(&Key::Pending).unwrap();
        s.set(&Key::Pending, &(pending - t.cash));
        token.transfer(&e.current_contract_address(), &t.owner, &t.cash);
        bump(&e);
        RedemptionPaid {
            owner: t.owner,
            ticket,
            cash: t.cash,
        }
        .publish(&e);
        t.cash
    }

    pub fn ticket(e: Env, ticket: u64) -> Option<Ticket> {
        e.storage().persistent().get(&Key::Ticket(ticket))
    }

    /// Cash owed on open redemption tickets.
    pub fn pending(e: Env) -> i128 {
        e.storage().instance().get(&Key::Pending).unwrap()
    }

    pub fn settlement_delay(e: Env) -> u64 {
        e.storage().instance().get(&Key::Delay).unwrap()
    }

    pub fn shares_token(e: Env) -> Address {
        shares_addr(&e)
    }

    pub fn cash_token(e: Env) -> Address {
        e.storage().instance().get(&Key::Cash).unwrap()
    }

    // ----- administration -----

    pub fn set_settlement_delay(e: Env, delay: u64) {
        manager(&e).require_auth();
        e.storage().instance().set(&Key::Delay, &delay);
    }

    pub fn manager(e: Env) -> Address {
        manager(&e)
    }

    pub fn set_manager(e: Env, new_manager: Address) {
        manager(&e).require_auth();
        e.storage().instance().set(&Key::Manager, &new_manager);
    }

    pub fn upgrade(e: Env, wasm_hash: BytesN<32>) {
        manager(&e).require_auth();
        e.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }
}

fn manager(e: &Env) -> Address {
    e.storage().instance().get(&Key::Manager).unwrap()
}

fn shares_addr(e: &Env) -> Address {
    e.storage().instance().get(&Key::Shares).unwrap()
}

fn sac(e: &Env) -> StellarAssetClient<'_> {
    StellarAssetClient::new(e, &shares_addr(e))
}

fn cash_token(e: &Env) -> TokenClient<'_> {
    TokenClient::new(
        e,
        &e.storage()
            .instance()
            .get::<_, Address>(&Key::Cash)
            .unwrap(),
    )
}

fn bump(e: &Env) {
    e.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
}

#[cfg(test)]
mod test;
