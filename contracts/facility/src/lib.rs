//! Nostro: a prefunding credit line for payment companies, secured by
//! tokenized money market fund shares.
//!
//! Lenders deposit the cash token (USDC) and receive pool shares. Approved
//! borrowers (remittance companies, anchors) pledge fund shares that are
//! issued with AUTH_REQUIRED, draw short-tenor advances to prefund payouts,
//! and repay when their settlement arrives, either directly or by a transfer
//! to the draw's muxed contract address (CAP-84) that the settlement agent
//! attributes.
//!
//! Risk controls:
//! - new credit only on a fresh NAV, in full while the collateral's market is
//!   open and at a reduced share of each limit while it is closed (nights,
//!   weekends, holidays), when seized shares could not be redeemed at once;
//! - margin calls with a cure window, then seizure of the pledged shares;
//! - exit through a Dutch auction to holders the fund issuer approved (the
//!   asset's own AUTH_REQUIRED flag enforces this) or redemption at NAV with
//!   the fund's transfer agent;
//! - a first-loss reserve funded by a share of interest.
//!
//! Issuer controls keep working per borrower inside the pooled balance: a
//! borrower the issuer freezes stops borrowing against its shares, and the
//! issuer can claw back one borrower's pledge with `issuer_clawback`.
#![no_std]

mod types;
pub use types::*;

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contractimpl, contracttype, panic_with_error,
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, ContractExecutable, Env, IntoVal, Map, MuxedAddress, Symbol, TryFromVal,
    Val, Vec,
};

/// SEP-40 price feed (RedStone, Reflector or the Nostro NAV oracle).
#[contractclient(name = "PriceFeedClient")]
pub trait PriceFeed {
    fn lastprice(e: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(e: Env) -> u32;
}

/// Transfer agent that redeems fund shares at NAV.
#[contractclient(name = "DeskClient")]
pub trait RedemptionDesk {
    fn request_redeem(e: Env, holder: Address, shares: i128) -> u64;
    fn claim(e: Env, ticket: u64) -> i128;
}

#[contracttype]
enum Key {
    Roles,
    Cash,
    CashDec,
    Oracle,
    PriceDec,
    Params,
    Calendar,
    Paused,
    Pool,
    Assets,
    Collateral(Address),
    Borrower(Address),
    Draw(u64),
    Lot(Address),
    Shares(Address),
    Queue(u64),
    Holiday(u32),
    /// An inbound transfer already settled: its transaction hash and event index.
    Settled(BytesN<32>, u32),
    /// Share of a borrower's limit usable while the market is closed, in bps.
    /// Kept out of `Params` so that live facilities take it on an upgrade.
    AfterHours,
}

const DAY_LEDGERS: u32 = 17_280;
// Rent is paid for the whole length of an extension, and testnet rent rose
// steeply once its state passed the target size (a fresh 56 KB code entry
// cost 429.5 XLM to extend to 120 days, the cap on one transaction's fee).
// Entries in use are extended on access, by a month at most; an entry idle
// for longer is archived and restored automatically when next used.
const TTL_MIN: u32 = 15 * DAY_LEDGERS;
const TTL_MAX: u32 = 30 * DAY_LEDGERS;

#[contract]
pub struct Facility;

#[contractimpl]
impl Facility {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        e: Env,
        admin: Address,
        operator: Address,
        agent: Address,
        cash: Address,
        oracle: Address,
        params: Params,
        calendar: Calendar,
    ) {
        check_params(&e, &params);
        check_calendar(&e, &calendar);
        let s = e.storage().instance();
        s.set(
            &Key::Roles,
            &Roles {
                admin,
                operator,
                agent,
            },
        );
        s.set(&Key::CashDec, &TokenClient::new(&e, &cash).decimals());
        s.set(&Key::Cash, &cash);
        s.set(
            &Key::PriceDec,
            &PriceFeedClient::new(&e, &oracle).decimals(),
        );
        s.set(&Key::Oracle, &oracle);
        s.set(&Key::Params, &params);
        s.set(&Key::Calendar, &calendar);
        s.set(&Key::Paused, &false);
        s.set(&Key::Assets, &Vec::<Address>::new(&e));
        s.set(
            &Key::Pool,
            &Pool {
                cash: 0,
                reserve: 0,
                principal: 0,
                interest: 0,
                weight: 0,
                acc_ts: e.ledger().timestamp(),
                in_default: 0,
                shares: 0,
                queued: 0,
                next_draw: 1,
                q_head: 0,
                q_tail: 0,
                losses: 0,
                owed: 0,
            },
        );
    }

    // ================= governance =================

    pub fn set_roles(e: Env, admin: Address, operator: Address, agent: Address) {
        roles(&e).admin.require_auth();
        e.storage().instance().set(
            &Key::Roles,
            &Roles {
                admin,
                operator,
                agent,
            },
        );
    }

    pub fn set_params(e: Env, params: Params) {
        roles(&e).admin.require_auth();
        check_params(&e, &params);
        let mut p = load_pool(&e);
        accrue_pool(&mut p, e.ledger().timestamp());
        save_pool(&e, &p);
        e.storage().instance().set(&Key::Params, &params);
    }

    /// List or update a collateral asset. `desk` is the fund's transfer agent.
    pub fn set_collateral(
        e: Env,
        asset: Address,
        ltv_bps: u32,
        liq_bps: u32,
        desk: Option<Address>,
        enabled: bool,
    ) {
        roles(&e).admin.require_auth();
        if ltv_bps == 0 || ltv_bps > liq_bps || liq_bps as i128 >= BPS {
            fail(&e, Error::BadParams);
        }
        let decimals = TokenClient::new(&e, &asset).decimals();
        let mut assets: Vec<Address> = e.storage().instance().get(&Key::Assets).unwrap();
        if !assets.contains(&asset) {
            if assets.len() >= MAX_COLLATERAL_ASSETS {
                fail(&e, Error::BadParams);
            }
            assets.push_back(asset.clone());
            e.storage().instance().set(&Key::Assets, &assets);
        }
        pset(
            &e,
            &Key::Collateral(asset),
            &CollateralCfg {
                ltv_bps,
                liq_bps,
                decimals,
                desk,
                enabled,
            },
        );
    }

    pub fn set_calendar(e: Env, calendar: Calendar) {
        roles(&e).operator.require_auth();
        check_calendar(&e, &calendar);
        e.storage().instance().set(&Key::Calendar, &calendar);
    }

    /// Lend while the collateral's market is closed (nights, weekends,
    /// holidays) up to `usable_bps` of each borrower's limit. Shares seized
    /// then wait for the fund to reopen before they can be redeemed, so a
    /// closed market lends less. 0, the default, lends nothing until it opens.
    pub fn set_after_hours(e: Env, usable_bps: u32) {
        roles(&e).admin.require_auth();
        if usable_bps as i128 > BPS {
            fail(&e, Error::BadParams);
        }
        e.storage().instance().set(&Key::AfterHours, &usable_bps);
    }

    /// Mark days (days since 1970-01-01 in market local time) as holidays.
    pub fn set_holidays(e: Env, days: Vec<u32>, closed: bool) {
        roles(&e).operator.require_auth();
        for d in days.iter() {
            let k = Key::Holiday(d);
            if closed {
                pset(&e, &k, &true);
            } else {
                e.storage().persistent().remove(&k);
            }
        }
    }

    /// Stop new deposits, draws and rolls. Repayments, withdrawals, margin
    /// calls and liquidations keep working.
    pub fn set_paused(e: Env, paused: bool) {
        roles(&e).operator.require_auth();
        e.storage().instance().set(&Key::Paused, &paused);
        PausedSet { paused }.publish(&e);
    }

    pub fn withdraw_reserve(e: Env, to: Address, amount: i128) {
        roles(&e).admin.require_auth();
        let mut p = load_pool(&e);
        if amount <= 0 || amount > p.reserve {
            fail(&e, Error::BadAmount);
        }
        p.reserve -= amount;
        p.cash -= amount;
        save_pool(&e, &p);
        cash_token(&e).transfer(&e.current_contract_address(), &to, &amount);
    }

    pub fn upgrade(e: Env, wasm_hash: BytesN<32>) {
        roles(&e).admin.require_auth();
        e.deployer()
            .update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    /// Approve or update a borrower. Pledged collateral and open draws are kept.
    pub fn set_borrower(e: Env, borrower: Address, limit: i128, rate_bps: u32, active: bool) {
        roles(&e).operator.require_auth();
        if limit < 0 || rate_bps as i128 > BPS {
            fail(&e, Error::BadParams);
        }
        let k = Key::Borrower(borrower.clone());
        let mut b: Borrower = pget(&e, &k).unwrap_or(Borrower {
            limit: 0,
            rate_bps: 0,
            active: false,
            collateral: Map::new(&e),
            draws: Vec::new(&e),
            call_deadline: 0,
            defaulted: false,
        });
        b.limit = limit;
        b.rate_bps = rate_bps;
        b.active = active;
        pset(&e, &k, &b);
        BorrowerSet {
            borrower,
            limit,
            rate_bps,
            active,
        }
        .publish(&e);
    }

    // ================= lenders =================

    pub fn deposit(e: Env, lender: Address, amount: i128) -> i128 {
        lender.require_auth();
        not_paused(&e);
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let mut p = load_pool(&e);
        let a = lender_assets(&e, &p);
        let shares = amount * (p.shares + VIRTUAL_SHARES) / (a + VIRTUAL_ASSETS);
        if shares <= 0 {
            fail(&e, Error::BadAmount);
        }
        cash_token(&e).transfer(&lender, e.current_contract_address(), &amount);
        p.cash += amount;
        p.shares += shares;
        add_shares(&e, &lender, shares);
        save_pool(&e, &p);
        Deposited {
            lender,
            amount,
            shares,
        }
        .publish(&e);
        shares
    }

    /// Redeem shares now, if free liquidity allows.
    pub fn withdraw(e: Env, lender: Address, shares: i128) -> i128 {
        lender.require_auth();
        if shares <= 0 {
            fail(&e, Error::BadAmount);
        }
        let mut p = load_pool(&e);
        let amount = assets_for(&e, &p, shares);
        if amount > free_cash(&e, &p) {
            fail(&e, Error::InsufficientLiquidity);
        }
        sub_shares(&e, &lender, shares);
        p.shares -= shares;
        p.cash -= amount;
        save_pool(&e, &p);
        cash_token(&e).transfer(&e.current_contract_address(), &lender, &amount);
        Withdrawn {
            lender,
            shares,
            amount,
        }
        .publish(&e);
        amount
    }

    /// Escrow shares in the FIFO withdrawal queue; `process_queue` pays them
    /// at the share price of the moment as repayments come in.
    pub fn request_withdraw(e: Env, lender: Address, shares: i128) -> u64 {
        lender.require_auth();
        if shares <= 0 {
            fail(&e, Error::BadAmount);
        }
        sub_shares(&e, &lender, shares);
        let mut p = load_pool(&e);
        p.queued += shares;
        let id = p.q_tail;
        p.q_tail += 1;
        pset(
            &e,
            &Key::Queue(id),
            &QueueEntry {
                lender: lender.clone(),
                shares,
            },
        );
        save_pool(&e, &p);
        WithdrawQueued { lender, id, shares }.publish(&e);
        id
    }

    /// Pay queued withdrawals in order. Anyone may call.
    pub fn process_queue(e: Env, max: u32) -> u32 {
        let mut p = load_pool(&e);
        let token = cash_token(&e);
        let me = e.current_contract_address();
        let mut filled = 0u32;
        while p.q_head < p.q_tail && filled < max {
            let k = Key::Queue(p.q_head);
            let mut q: QueueEntry = match pget(&e, &k) {
                Some(q) => q,
                None => {
                    p.q_head += 1;
                    continue;
                }
            };
            let a = lender_assets(&e, &p) + VIRTUAL_ASSETS;
            let s_tot = p.shares + VIRTUAL_SHARES;
            let avail = p.cash - p.reserve;
            if avail <= 0 {
                break;
            }
            let full = q.shares * a / s_tot;
            let (s, amt) = if full <= avail {
                (q.shares, full)
            } else {
                let s = avail * s_tot / a;
                if s == 0 {
                    break;
                }
                (s, s * a / s_tot)
            };
            p.shares -= s;
            p.queued -= s;
            p.cash -= amt;
            q.shares -= s;
            // ponytail: a lender frozen by the cash token issuer stalls the queue; skip-and-park if that ever matters.
            token.transfer(&me, &q.lender, &amt);
            WithdrawFilled {
                lender: q.lender.clone(),
                id: p.q_head,
                shares: s,
                amount: amt,
            }
            .publish(&e);
            if q.shares == 0 {
                e.storage().persistent().remove(&k);
                p.q_head += 1;
                filled += 1;
            } else {
                pset(&e, &k, &q);
                break;
            }
        }
        save_pool(&e, &p);
        filled
    }

    pub fn transfer_shares(e: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        sub_shares(&e, &from, amount);
        add_shares(&e, &to, amount);
        SharesTransferred { from, to, amount }.publish(&e);
    }

    // ================= borrowers =================

    pub fn deposit_collateral(e: Env, borrower: Address, asset: Address, amount: i128) {
        borrower.require_auth();
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let mut b = load_borrower(&e, &borrower);
        if b.defaulted {
            fail(&e, Error::InDefault);
        }
        match pget::<CollateralCfg>(&e, &Key::Collateral(asset.clone())) {
            Some(c) if c.enabled => {}
            _ => fail(&e, Error::UnsupportedCollateral),
        }
        TokenClient::new(&e, &asset).transfer(&borrower, e.current_contract_address(), &amount);
        let cur = b.collateral.get(asset.clone()).unwrap_or(0);
        b.collateral.set(asset.clone(), cur + amount);
        save_borrower(&e, &borrower, &b);
        CollateralMoved {
            borrower,
            asset,
            amount,
        }
        .publish(&e);
    }

    pub fn withdraw_collateral(e: Env, borrower: Address, asset: Address, amount: i128) {
        borrower.require_auth();
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let mut b = load_borrower(&e, &borrower);
        if b.defaulted {
            fail(&e, Error::InDefault);
        }
        b.collateral = less(&e, b.collateral, &asset, amount);
        if !b.draws.is_empty() {
            if b.call_deadline != 0 {
                fail(&e, Error::MarginCallActive);
            }
            let (debt, overdue) = borrower_debt(&e, &b);
            if overdue {
                fail(&e, Error::Overdue);
            }
            if debt > limit_now(&e, &borrower, &b) {
                fail(&e, Error::OverCollateralLimit);
            }
        }
        save_borrower(&e, &borrower, &b);
        TokenClient::new(&e, &asset).transfer(&e.current_contract_address(), &borrower, &amount);
        CollateralMoved {
            borrower,
            asset,
            amount: -amount,
        }
        .publish(&e);
    }

    /// Draw an advance of `amount` for `tenor` seconds, paid to `to`. `to` may
    /// be a muxed account (M...) or muxed contract (W...) address, so the
    /// funds can land directly in a payout partner's sub-account.
    pub fn draw(e: Env, borrower: Address, amount: i128, tenor: u64, to: MuxedAddress) -> u64 {
        borrower.require_auth();
        not_paused(&e);
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let prm = params(&e);
        if tenor == 0 || tenor > prm.max_tenor {
            fail(&e, Error::BadTenor);
        }
        let mut b = load_borrower(&e, &borrower);
        can_borrow(&e, &b);
        if b.draws.len() >= MAX_OPEN_DRAWS {
            fail(&e, Error::TooManyDraws);
        }
        let (debt, overdue) = borrower_debt(&e, &b);
        if overdue {
            fail(&e, Error::Overdue);
        }
        if debt + amount > b.limit {
            fail(&e, Error::OverLimit);
        }
        if debt + amount > limit_now(&e, &borrower, &b) {
            fail(&e, Error::OverCollateralLimit);
        }
        let mut p = load_pool(&e);
        if amount > free_cash(&e, &p) {
            fail(&e, Error::InsufficientLiquidity);
        }
        let now = e.ledger().timestamp();
        let id = p.next_draw;
        p.next_draw += 1;
        let d = Draw {
            borrower: borrower.clone(),
            principal: amount,
            interest: 0,
            rate_bps: b.rate_bps,
            last: now,
            opened: now,
            maturity: now + tenor,
        };
        p.principal += amount;
        p.weight += amount * b.rate_bps as i128;
        p.cash -= amount;
        b.draws.push_back(id);
        pset(&e, &Key::Draw(id), &d);
        save_borrower(&e, &borrower, &b);
        save_pool(&e, &p);
        cash_token(&e).transfer(&e.current_contract_address(), &to, &amount);
        Drawn {
            borrower,
            draw_id: id,
            amount,
            rate_bps: d.rate_bps,
            maturity: d.maturity,
            to: to.address(),
            to_muxed_id: to.id(),
        }
        .publish(&e);
        id
    }

    /// Repay a draw, interest first. Anyone may pay for a borrower. The payer
    /// authorizes `amount`; anything above the debt is refunded in the same
    /// call, so an exact payoff can be signed although interest accrues
    /// between simulation and execution.
    pub fn repay(e: Env, payer: Address, draw_id: u64, amount: i128) -> i128 {
        payer.require_auth();
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let mut p = load_pool(&e);
        let mut d = load_draw(&e, draw_id);
        accrue_draw(&mut d, e.ledger().timestamp());
        let pay = amount.min(d.principal + d.interest);
        pull(&e, &payer, amount, pay);
        apply_payment(&e, &mut p, draw_id, &mut d, pay, false);
        save_pool(&e, &p);
        pay
    }

    /// Settle a transfer that reached the contract without a call: a payment
    /// to a draw's W address, read from the cash token's transfer event
    /// (to_muxed_id = draw id). `tx` and `event` name that transfer (its
    /// transaction hash and event index) so it is settled once at most. The
    /// draw takes what it is owed; the rest, or all of it when the draw is
    /// already closed, goes back to `from`. Only the settlement agent, and
    /// only from cash the pool does not account for. Returns (paid, returned).
    pub fn settle_inbound(
        e: Env,
        tx: BytesN<32>,
        event: u32,
        draw_id: u64,
        amount: i128,
        from: MuxedAddress,
    ) -> (i128, i128) {
        roles(&e).agent.require_auth();
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let k = Key::Settled(tx.clone(), event);
        if e.storage().persistent().has(&k) {
            fail(&e, Error::AlreadySettled);
        }
        let mut p = load_pool(&e);
        if unallocated(&e, &p) < amount {
            fail(&e, Error::UnallocatedTooLow);
        }
        pset(&e, &k, &true);
        let mut paid = 0;
        if let Some(mut d) = pget::<Draw>(&e, &Key::Draw(draw_id)) {
            accrue_draw(&mut d, e.ledger().timestamp());
            paid = amount.min(d.principal + d.interest);
            apply_payment(&e, &mut p, draw_id, &mut d, paid, true);
            save_pool(&e, &p);
        }
        let returned = amount - paid;
        if returned > 0 {
            cash_token(&e).transfer(&e.current_contract_address(), &from, &returned);
        }
        InboundSettled {
            tx,
            event,
            draw_id,
            paid,
            returned,
            from: from.address(),
            from_muxed_id: from.id(),
        }
        .publish(&e);
        (paid, returned)
    }

    /// Extend a draw before maturity: the borrower pays accrued interest (at
    /// most `max_interest`, the excess is refunded) and the principal rolls
    /// for a new tenor, if the position is within limits.
    pub fn roll(e: Env, draw_id: u64, tenor: u64, max_interest: i128) -> u64 {
        let mut d = load_draw(&e, draw_id);
        let borrower = d.borrower.clone();
        borrower.require_auth();
        not_paused(&e);
        let prm = params(&e);
        if tenor == 0 || tenor > prm.max_tenor {
            fail(&e, Error::BadTenor);
        }
        let b = load_borrower(&e, &borrower);
        can_borrow(&e, &b);
        let now = e.ledger().timestamp();
        if now > d.maturity {
            fail(&e, Error::Overdue);
        }
        let (debt, overdue) = borrower_debt(&e, &b);
        if overdue {
            fail(&e, Error::Overdue);
        }
        if debt > limit_now(&e, &borrower, &b) {
            fail(&e, Error::OverCollateralLimit);
        }
        let mut p = load_pool(&e);
        accrue_draw(&mut d, now);
        let interest = d.interest;
        if interest > max_interest {
            fail(&e, Error::SlippageExceeded);
        }
        pull(&e, &borrower, max_interest, interest);
        if interest > 0 {
            take_interest(&mut p, &mut d, interest, prm.reserve_bps);
        }
        d.maturity = now + tenor;
        pset(&e, &Key::Draw(draw_id), &d);
        save_pool(&e, &p);
        Rolled {
            borrower,
            draw_id,
            interest,
            maturity: d.maturity,
        }
        .publish(&e);
        d.maturity
    }

    // ================= risk =================

    /// Open a margin call on a borrower whose debt exceeds the liquidation
    /// value of its collateral, or who has an overdue draw. Anyone may call.
    pub fn margin_call(e: Env, borrower: Address) -> u64 {
        let mut b = load_borrower(&e, &borrower);
        if b.defaulted {
            fail(&e, Error::InDefault);
        }
        if b.call_deadline != 0 {
            fail(&e, Error::MarginCallActive);
        }
        if b.draws.is_empty() {
            fail(&e, Error::Healthy);
        }
        let prm = params(&e);
        let (debt, overdue) = borrower_debt(&e, &b);
        let mut liq = 0;
        if !overdue {
            liq = valuation(&e, &borrower, &b, prm.liq_price_age).2;
            if debt <= liq {
                fail(&e, Error::Healthy);
            }
        }
        let deadline = open_call(&e, &borrower, &mut b, debt, liq, overdue);
        save_borrower(&e, &borrower, &b);
        deadline
    }

    /// Close a margin call once the borrower is back within its loan-to-value
    /// limit and nothing is overdue. Anyone may call.
    pub fn cure(e: Env, borrower: Address) {
        let mut b = load_borrower(&e, &borrower);
        if b.call_deadline == 0 {
            fail(&e, Error::NoMarginCall);
        }
        let (debt, overdue) = borrower_debt(&e, &b);
        if overdue {
            fail(&e, Error::Overdue);
        }
        if debt > 0 && debt > valuation(&e, &borrower, &b, params(&e).max_price_age).1 {
            fail(&e, Error::StillUnhealthy);
        }
        b.call_deadline = 0;
        save_borrower(&e, &borrower, &b);
        Cured { borrower }.publish(&e);
    }

    /// After the cure window, seize all pledged collateral into a lot and move
    /// the debt to the lenders' default claim. Anyone may call.
    pub fn liquidate(e: Env, borrower: Address) -> i128 {
        let mut b = load_borrower(&e, &borrower);
        if b.defaulted {
            fail(&e, Error::InDefault);
        }
        if b.call_deadline == 0 {
            fail(&e, Error::NoMarginCall);
        }
        let now = e.ledger().timestamp();
        if now < b.call_deadline {
            fail(&e, Error::GracePeriod);
        }
        let prm = params(&e);
        let (debt, overdue) = borrower_debt(&e, &b);
        if !overdue && debt <= valuation(&e, &borrower, &b, prm.liq_price_age).2 {
            fail(&e, Error::Healthy);
        }
        let mut p = load_pool(&e);
        let (mut tp, mut ti, mut w) = (0i128, 0i128, 0i128);
        for id in b.draws.iter() {
            let mut d = load_draw(&e, id);
            accrue_draw(&mut d, now);
            tp += d.principal;
            ti += d.interest;
            w += d.principal * d.rate_bps as i128;
            e.storage().persistent().remove(&Key::Draw(id));
        }
        p.principal -= tp;
        p.weight -= w;
        p.interest = (p.interest - ti).max(0);
        drop_dust(&mut p);
        let claim = tp + ti - ti * prm.reserve_bps as i128 / BPS;
        p.in_default += claim;
        let lot = Lot {
            debt: claim,
            collateral: b.collateral.clone(),
            started: now,
            pending: Vec::new(&e),
            recovered: 0,
            surplus: 0,
        };
        b.collateral = Map::new(&e);
        b.draws = Vec::new(&e);
        b.call_deadline = 0;
        b.defaulted = true;
        b.active = false;
        pset(&e, &Key::Lot(borrower.clone()), &lot);
        save_borrower(&e, &borrower, &b);
        save_pool(&e, &p);
        Liquidated { borrower, claim }.publish(&e);
        claim
    }

    /// Buy seized collateral at the Dutch auction price. Only holders the fund
    /// issuer approved can receive the shares: the asset contract enforces it.
    /// Never sells more than the remaining debt needs. The buyer authorizes
    /// `max_cost` and is refunded the difference, since the price falls
    /// between simulation and execution.
    pub fn buy_collateral(
        e: Env,
        buyer: Address,
        borrower: Address,
        asset: Address,
        amount: i128,
        max_cost: i128,
    ) -> Quote {
        buyer.require_auth();
        let mut lot = load_lot(&e, &borrower);
        let q = quote(&e, &lot, &asset, amount);
        if q.cost > max_cost {
            fail(&e, Error::SlippageExceeded);
        }
        let me = e.current_contract_address();
        pull(&e, &buyer, max_cost, q.cost);
        TokenClient::new(&e, &asset).transfer(&me, &buyer, &q.amount);
        let left = lot.collateral.get(asset.clone()).unwrap_or(0) - q.amount;
        lot.collateral.set(asset.clone(), left);
        CollateralSold {
            borrower: borrower.clone(),
            buyer,
            asset,
            amount: q.amount,
            cost: q.cost,
            discount_bps: q.discount_bps,
        }
        .publish(&e);
        let mut p = load_pool(&e);
        recover(&e, &borrower, &mut lot, &mut p, q.cost);
        save_pool(&e, &p);
        q
    }

    /// Once the auction window is over, send seized shares to the fund's
    /// transfer agent for redemption at NAV. Anyone may call.
    pub fn redeem_collateral(e: Env, borrower: Address, asset: Address, amount: i128) -> u64 {
        let mut lot = load_lot(&e, &borrower);
        let prm = params(&e);
        if e.ledger().timestamp() < lot.started + prm.auction_duration {
            fail(&e, Error::AuctionRunning);
        }
        if amount <= 0 || lot.debt == 0 {
            fail(&e, Error::BadAmount);
        }
        let avail = lot.collateral.get(asset.clone()).unwrap_or(0);
        let cfg: CollateralCfg = pget(&e, &Key::Collateral(asset.clone())).unwrap();
        let desk = match cfg.desk.clone() {
            Some(d) => d,
            None => fail(&e, Error::NoRedemptionDesk),
        };
        let price = price_of(&e, &asset, prm.liq_price_age);
        let needed = ceil_div(
            lot.debt * pow10(price_dec(&e) + cfg.decimals),
            price * pow10(cash_dec(&e)),
        );
        let amount = amount.min(avail).min(needed);
        if amount <= 0 {
            fail(&e, Error::NotEnoughCollateral);
        }
        let me = e.current_contract_address();
        // The desk burns the shares from this contract: pre-authorize that sub-call.
        e.authorize_as_current_contract(vec![
            &e,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: asset.clone(),
                    fn_name: Symbol::new(&e, "burn"),
                    args: vec![&e, me.clone().into_val(&e), amount.into_val(&e)],
                },
                sub_invocations: vec![&e],
            }),
        ]);
        let ticket = DeskClient::new(&e, &desk).request_redeem(&me, &amount);
        lot.collateral.set(asset.clone(), avail - amount);
        lot.pending.push_back(Pending {
            desk,
            ticket,
            asset: asset.clone(),
            amount,
        });
        pset(&e, &Key::Lot(borrower.clone()), &lot);
        RedemptionRequested {
            borrower,
            asset,
            amount,
            ticket,
        }
        .publish(&e);
        ticket
    }

    /// Collect a matured redemption and apply it to the lot. Anyone may call.
    pub fn claim_redemption(e: Env, borrower: Address, index: u32) -> i128 {
        let mut lot = load_lot(&e, &borrower);
        let pend = match lot.pending.get(index) {
            Some(x) => x,
            None => fail(&e, Error::UnknownTicket),
        };
        let token = cash_token(&e);
        let me = e.current_contract_address();
        let before = token.balance(&me);
        DeskClient::new(&e, &pend.desk).claim(&pend.ticket);
        let got = token.balance(&me) - before;
        lot.pending.remove(index);
        let mut p = load_pool(&e);
        recover(&e, &borrower, &mut lot, &mut p, got);
        save_pool(&e, &p);
        got
    }

    /// Pay down a defaulted borrower's debt in cash. Anyone may pay.
    pub fn settle_default(e: Env, payer: Address, borrower: Address, amount: i128) -> i128 {
        payer.require_auth();
        let mut lot = load_lot(&e, &borrower);
        let pay = amount.min(lot.debt);
        if pay <= 0 {
            fail(&e, Error::BadAmount);
        }
        pull(&e, &payer, amount, pay);
        let mut p = load_pool(&e);
        recover(&e, &borrower, &mut lot, &mut p, pay);
        save_pool(&e, &p);
        pay
    }

    /// Close a lot. Debt repaid: remaining collateral and surplus go back to
    /// the borrower. Collateral exhausted with debt left: the reserve covers
    /// what it can and lenders absorb the rest. Anyone may call.
    pub fn resolve(e: Env, borrower: Address) -> i128 {
        let lot = load_lot(&e, &borrower);
        if !lot.pending.is_empty() {
            fail(&e, Error::LotNotExhausted);
        }
        let mut p = load_pool(&e);
        let mut b = load_borrower(&e, &borrower);
        let me = e.current_contract_address();
        let (mut shortfall, mut cover) = (0i128, 0i128);
        if lot.debt == 0 {
            for (asset, amt) in lot.collateral.iter() {
                if amt <= 0 {
                    continue;
                }
                // A borrower the issuer froze cannot receive the shares: they
                // stay pledged in its name, within reach of `issuer_clawback`.
                let sent = TokenClient::new(&e, &asset).try_transfer(&me, &borrower, &amt);
                if !matches!(sent, Ok(Ok(()))) {
                    let cur = b.collateral.get(asset.clone()).unwrap_or(0);
                    b.collateral.set(asset.clone(), cur + amt);
                    CollateralMoved {
                        borrower: borrower.clone(),
                        asset,
                        amount: amt,
                    }
                    .publish(&e);
                }
            }
            if lot.surplus > 0 {
                p.owed -= lot.surplus;
                cash_token(&e).transfer(&me, &borrower, &lot.surplus);
            }
        } else {
            for (_, amt) in lot.collateral.iter() {
                if amt > 0 {
                    fail(&e, Error::LotNotExhausted);
                }
            }
            shortfall = lot.debt;
            cover = shortfall.min(p.reserve);
            p.reserve -= cover;
            p.in_default -= shortfall;
            p.losses += shortfall - cover;
        }
        e.storage().persistent().remove(&Key::Lot(borrower.clone()));
        b.defaulted = false;
        save_borrower(&e, &borrower, &b);
        save_pool(&e, &p);
        LotClosed {
            borrower,
            shortfall,
            reserve_cover: cover,
        }
        .publish(&e);
        shortfall
    }

    // ================= issuer controls =================

    /// Claw back `amount` of `asset` that `borrower` pledged, or that waits in
    /// its seized lot. Only the asset's own admin may call: the issuer, or the
    /// transfer agent its Stellar Asset Contract names. The borrower's pledge
    /// and the facility's balance fall together, so the books never count a
    /// share the issuer took back. A position the remaining collateral no
    /// longer covers gets a margin call at once.
    pub fn issuer_clawback(e: Env, asset: Address, borrower: Address, amount: i128) {
        let sac = StellarAssetClient::new(&e, &asset);
        sac.admin().require_auth();
        if amount <= 0 {
            fail(&e, Error::BadAmount);
        }
        let mut b = load_borrower(&e, &borrower);
        if b.defaulted {
            let mut lot = load_lot(&e, &borrower);
            lot.collateral = less(&e, lot.collateral, &asset, amount);
            pset(&e, &Key::Lot(borrower.clone()), &lot);
        } else {
            b.collateral = less(&e, b.collateral, &asset, amount);
            if !b.draws.is_empty() && b.call_deadline == 0 {
                let (debt, overdue) = borrower_debt(&e, &b);
                let liq = valuation_soft(&e, &borrower, &b).2;
                if overdue || debt > liq {
                    open_call(&e, &borrower, &mut b, debt, liq, overdue);
                }
            }
            save_borrower(&e, &borrower, &b);
        }
        sac.clawback(&e.current_contract_address(), &amount);
        IssuerClawback {
            borrower,
            asset,
            amount,
        }
        .publish(&e);
    }

    // ================= views =================

    pub fn pool(e: Env) -> Pool {
        let mut p = load_pool(&e);
        accrue_pool(&mut p, e.ledger().timestamp());
        p
    }

    /// Value of all lender shares in cash token units.
    pub fn lender_assets(e: Env) -> i128 {
        lender_assets(&e, &load_pool(&e))
    }

    /// Cash value of 1.0000000 share.
    pub fn share_price(e: Env) -> i128 {
        assets_for(&e, &load_pool(&e), 10_000_000)
    }

    pub fn shares_of(e: Env, lender: Address) -> i128 {
        pget(&e, &Key::Shares(lender)).unwrap_or(0)
    }

    pub fn preview_withdraw(e: Env, shares: i128) -> i128 {
        assets_for(&e, &load_pool(&e), shares)
    }

    /// Cash available for draws and instant withdrawals.
    pub fn free_liquidity(e: Env) -> i128 {
        free_cash(&e, &load_pool(&e))
    }

    /// Cash held by the contract that the pool does not account for yet.
    pub fn unallocated(e: Env) -> i128 {
        unallocated(&e, &load_pool(&e))
    }

    pub fn utilization_bps(e: Env) -> i128 {
        let p = load_pool(&e);
        let base = p.principal + p.cash - p.reserve;
        if base <= 0 {
            0
        } else {
            p.principal * BPS / base
        }
    }

    pub fn borrower(e: Env, borrower: Address) -> Option<Borrower> {
        pget(&e, &Key::Borrower(borrower))
    }

    /// Debt, collateral value and health at the last published NAV.
    pub fn position(e: Env, borrower: Address) -> Position {
        let b = load_borrower(&e, &borrower);
        let (debt, overdue) = borrower_debt(&e, &b);
        let (value, limit, liq, fresh) = valuation_soft(&e, &borrower, &b);
        Position {
            debt,
            collateral_value: value,
            borrow_limit: limit,
            liq_value: liq,
            health_bps: if debt == 0 {
                i128::MAX
            } else {
                liq * BPS / debt
            },
            overdue,
            call_deadline: b.call_deadline,
            defaulted: b.defaulted,
            price_fresh: fresh,
        }
    }

    pub fn draw_info(e: Env, draw_id: u64) -> Option<Draw> {
        pget(&e, &Key::Draw(draw_id))
    }

    /// Principal plus interest owed on a draw now.
    pub fn draw_debt(e: Env, draw_id: u64) -> i128 {
        let mut d = load_draw(&e, draw_id);
        accrue_draw(&mut d, e.ledger().timestamp());
        d.principal + d.interest
    }

    pub fn lot(e: Env, borrower: Address) -> Option<Lot> {
        pget(&e, &Key::Lot(borrower))
    }

    /// Price `amount` of seized `asset` at the current auction discount.
    pub fn quote_buy(e: Env, borrower: Address, asset: Address, amount: i128) -> Quote {
        let lot = load_lot(&e, &borrower);
        quote(&e, &lot, &asset, amount)
    }

    pub fn market_open(e: Env) -> bool {
        is_open(&e, e.ledger().timestamp())
    }

    /// Share of each limit usable while the market is closed, in bps.
    pub fn after_hours(e: Env) -> u32 {
        after_hours(&e)
    }

    pub fn is_holiday(e: Env, day: u32) -> bool {
        e.storage().persistent().has(&Key::Holiday(day))
    }

    pub fn params(e: Env) -> Params {
        params(&e)
    }

    pub fn calendar(e: Env) -> Calendar {
        e.storage().instance().get(&Key::Calendar).unwrap()
    }

    pub fn roles(e: Env) -> Roles {
        roles(&e)
    }

    pub fn paused(e: Env) -> bool {
        e.storage().instance().get(&Key::Paused).unwrap()
    }

    pub fn collateral_cfg(e: Env, asset: Address) -> Option<CollateralCfg> {
        pget(&e, &Key::Collateral(asset))
    }

    pub fn collateral_assets(e: Env) -> Vec<Address> {
        e.storage().instance().get(&Key::Assets).unwrap()
    }

    pub fn cash_token(e: Env) -> Address {
        e.storage().instance().get(&Key::Cash).unwrap()
    }

    pub fn oracle(e: Env) -> Address {
        e.storage().instance().get(&Key::Oracle).unwrap()
    }

    pub fn queue_entry(e: Env, id: u64) -> Option<QueueEntry> {
        pget(&e, &Key::Queue(id))
    }
}

// ================= internals =================

fn fail(e: &Env, err: Error) -> ! {
    panic_with_error!(e, err)
}

fn pget<V: TryFromVal<Env, Val>>(e: &Env, k: &Key) -> Option<V> {
    let v = e.storage().persistent().get(k);
    if v.is_some() {
        e.storage().persistent().extend_ttl(k, TTL_MIN, TTL_MAX);
    }
    v
}

fn pset<V: IntoVal<Env, Val>>(e: &Env, k: &Key, v: &V) {
    e.storage().persistent().set(k, v);
    e.storage().persistent().extend_ttl(k, TTL_MIN, TTL_MAX);
}

/// Take `authorized` from `from` and refund what exceeds `due`. The amount in
/// the signed transfer is then a call argument, not a value that moves with
/// the ledger clock, so the signature stays valid from simulation to execution.
fn pull(e: &Env, from: &Address, authorized: i128, due: i128) {
    if authorized <= 0 {
        return;
    }
    let token = cash_token(e);
    let me = e.current_contract_address();
    token.transfer(from, &me, &authorized);
    if authorized > due {
        token.transfer(&me, from, &(authorized - due));
    }
}

fn roles(e: &Env) -> Roles {
    e.storage().instance().get(&Key::Roles).unwrap()
}

fn params(e: &Env) -> Params {
    e.storage().instance().get(&Key::Params).unwrap()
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

fn cash_dec(e: &Env) -> u32 {
    e.storage().instance().get(&Key::CashDec).unwrap()
}

fn price_dec(e: &Env) -> u32 {
    e.storage().instance().get(&Key::PriceDec).unwrap()
}

fn pow10(n: u32) -> i128 {
    10i128.pow(n)
}

fn ceil_div(a: i128, b: i128) -> i128 {
    (a + b - 1) / b
}

fn check_params(e: &Env, p: &Params) {
    if p.reserve_bps as i128 > BPS
        || p.auction_start_bps > p.auction_max_bps
        || p.auction_max_bps as i128 >= BPS
        || p.auction_duration == 0
        || p.max_tenor == 0
        || p.liq_price_age < p.max_price_age
    {
        fail(e, Error::BadParams);
    }
}

fn check_calendar(e: &Env, c: &Calendar) {
    if c.closed_weekdays >= 128 || c.open_from >= c.open_to || c.open_to as i64 > DAY {
        fail(e, Error::BadParams);
    }
}

fn not_paused(e: &Env) {
    if e.storage().instance().get::<_, bool>(&Key::Paused).unwrap() {
        fail(e, Error::Paused);
    }
}

fn is_open(e: &Env, now: u64) -> bool {
    let c: Calendar = e.storage().instance().get(&Key::Calendar).unwrap();
    let local = now as i64 + c.utc_offset;
    let day = local.div_euclid(DAY);
    let sod = local.rem_euclid(DAY) as u32;
    let weekday = (day + 3).rem_euclid(7) as u32; // 1970-01-01 was a Thursday
    c.closed_weekdays & (1 << weekday) == 0
        && !e.storage().persistent().has(&Key::Holiday(day as u32))
        && sod >= c.open_from
        && sod < c.open_to
}

fn can_borrow(e: &Env, b: &Borrower) {
    if b.defaulted {
        fail(e, Error::InDefault);
    }
    if !b.active {
        fail(e, Error::BorrowerInactive);
    }
    if b.call_deadline != 0 {
        fail(e, Error::MarginCallActive);
    }
    if !is_open(e, e.ledger().timestamp()) && after_hours(e) == 0 {
        fail(e, Error::MarketClosed);
    }
}

fn after_hours(e: &Env) -> u32 {
    e.storage().instance().get(&Key::AfterHours).unwrap_or(0)
}

/// Borrow limit usable now: the loan-to-value limit while the collateral's
/// market is open, its after-hours share while it is closed. With none set, a
/// closed market lends nothing and pledged shares backing a draw stay put.
fn limit_now(e: &Env, who: &Address, b: &Borrower) -> i128 {
    let usable = if is_open(e, e.ledger().timestamp()) {
        BPS
    } else {
        after_hours(e) as i128
    };
    if usable == 0 {
        fail(e, Error::MarketClosed);
    }
    valuation(e, who, b, params(e).max_price_age).1 * usable / BPS
}

fn load_pool(e: &Env) -> Pool {
    let mut p: Pool = e.storage().instance().get(&Key::Pool).unwrap();
    accrue_pool(&mut p, e.ledger().timestamp());
    p
}

fn save_pool(e: &Env, p: &Pool) {
    e.storage().instance().set(&Key::Pool, p);
    e.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
}

fn accrue_pool(p: &mut Pool, now: u64) {
    if now > p.acc_ts {
        p.interest += p.weight * (now - p.acc_ts) as i128 / (BPS * YEAR);
        p.acc_ts = now;
    }
}

fn accrue_draw(d: &mut Draw, now: u64) {
    if now > d.last {
        d.interest += d.principal * d.rate_bps as i128 * (now - d.last) as i128 / (BPS * YEAR);
        d.last = now;
    }
}

/// Rounding leaves a few units of pool interest when every draw is closed.
fn drop_dust(p: &mut Pool) {
    if p.weight == 0 && p.principal == 0 {
        p.interest = 0;
    }
}

fn lender_assets(e: &Env, p: &Pool) -> i128 {
    let r = params(e).reserve_bps as i128;
    p.cash - p.reserve + p.principal + p.interest * (BPS - r) / BPS + p.in_default
}

fn assets_for(e: &Env, p: &Pool, shares: i128) -> i128 {
    shares * (lender_assets(e, p) + VIRTUAL_ASSETS) / (p.shares + VIRTUAL_SHARES)
}

/// Cash not reserved and not promised to the withdrawal queue.
fn free_cash(e: &Env, p: &Pool) -> i128 {
    (p.cash - p.reserve - assets_for(e, p, p.queued)).max(0)
}

fn unallocated(e: &Env, p: &Pool) -> i128 {
    cash_token(e).balance(&e.current_contract_address()) - p.cash - p.owed
}

fn add_shares(e: &Env, who: &Address, n: i128) {
    let k = Key::Shares(who.clone());
    let cur: i128 = pget(e, &k).unwrap_or(0);
    pset(e, &k, &(cur + n));
}

fn sub_shares(e: &Env, who: &Address, n: i128) {
    let k = Key::Shares(who.clone());
    let cur: i128 = pget(e, &k).unwrap_or(0);
    if cur < n {
        fail(e, Error::InsufficientShares);
    }
    if cur == n {
        e.storage().persistent().remove(&k);
    } else {
        pset(e, &k, &(cur - n));
    }
}

fn load_borrower(e: &Env, who: &Address) -> Borrower {
    match pget(e, &Key::Borrower(who.clone())) {
        Some(b) => b,
        None => fail(e, Error::UnknownBorrower),
    }
}

fn save_borrower(e: &Env, who: &Address, b: &Borrower) {
    pset(e, &Key::Borrower(who.clone()), b);
}

fn load_draw(e: &Env, id: u64) -> Draw {
    match pget(e, &Key::Draw(id)) {
        Some(d) => d,
        None => fail(e, Error::UnknownDraw),
    }
}

fn load_lot(e: &Env, who: &Address) -> Lot {
    match pget(e, &Key::Lot(who.clone())) {
        Some(l) => l,
        None => fail(e, Error::NoLot),
    }
}

/// Total owed by a borrower now, and whether any draw is past maturity.
fn borrower_debt(e: &Env, b: &Borrower) -> (i128, bool) {
    let now = e.ledger().timestamp();
    let (mut debt, mut overdue) = (0i128, false);
    for id in b.draws.iter() {
        let mut d = load_draw(e, id);
        accrue_draw(&mut d, now);
        debt += d.principal + d.interest;
        overdue |= now > d.maturity;
    }
    (debt, overdue)
}

fn try_price(e: &Env, asset: &Address) -> Option<PriceData> {
    let oracle: Address = e.storage().instance().get(&Key::Oracle).unwrap();
    PriceFeedClient::new(e, &oracle).lastprice(&Asset::Stellar(asset.clone()))
}

fn price_of(e: &Env, asset: &Address, max_age: u64) -> i128 {
    match try_price(e, asset) {
        None => fail(e, Error::PriceMissing),
        Some(p) => {
            if e.ledger().timestamp() > p.timestamp + max_age {
                fail(e, Error::PriceStale);
            }
            if p.price <= 0 {
                fail(e, Error::PriceMissing);
            }
            p.price
        }
    }
}

fn value_of(e: &Env, amount: i128, price: i128, decimals: u32) -> i128 {
    amount * price * pow10(cash_dec(e)) / pow10(price_dec(e) + decimals)
}

/// False when the asset's issuer froze `who` (Stellar Asset Contract
/// `authorized`). A token without that notion never says no.
fn issuer_allows(e: &Env, asset: &Address, who: &Address) -> bool {
    !matches!(
        StellarAssetClient::new(e, asset).try_authorized(who),
        Ok(Ok(false))
    )
}

/// `m` with `amount` of `asset` taken out. Fails if it holds less.
fn less(e: &Env, mut m: Map<Address, i128>, asset: &Address, amount: i128) -> Map<Address, i128> {
    let held = m.get(asset.clone()).unwrap_or(0);
    if held < amount {
        fail(e, Error::NotEnoughCollateral);
    }
    if held == amount {
        m.remove(asset.clone());
    } else {
        m.set(asset.clone(), held - amount);
    }
    m
}

/// Open a margin call that ends after the grace period.
fn open_call(
    e: &Env,
    who: &Address,
    b: &mut Borrower,
    debt: i128,
    liq: i128,
    overdue: bool,
) -> u64 {
    let deadline = e.ledger().timestamp() + params(e).grace_period;
    b.call_deadline = deadline;
    MarginCalled {
        borrower: who.clone(),
        deadline,
        debt,
        liq_value: liq,
        overdue,
    }
    .publish(e);
    deadline
}

/// (collateral value, borrow limit at LTV, liquidation value). Panics on a
/// missing or stale price. Disabled assets, and assets whose issuer froze the
/// borrower, count toward liquidation value only.
fn valuation(e: &Env, who: &Address, b: &Borrower, max_age: u64) -> (i128, i128, i128) {
    let (mut value, mut limit, mut liq) = (0i128, 0i128, 0i128);
    for (asset, amt) in b.collateral.iter() {
        if amt <= 0 {
            continue;
        }
        let cfg: CollateralCfg = pget(e, &Key::Collateral(asset.clone())).unwrap();
        let v = value_of(e, amt, price_of(e, &asset, max_age), cfg.decimals);
        value += v;
        if cfg.enabled && issuer_allows(e, &asset, who) {
            limit += v * cfg.ltv_bps as i128 / BPS;
        }
        liq += v * cfg.liq_bps as i128 / BPS;
    }
    (value, limit, liq)
}

/// Like `valuation` but never panics: uses the last price whatever its age
/// and reports whether every price was fresh.
fn valuation_soft(e: &Env, who: &Address, b: &Borrower) -> (i128, i128, i128, bool) {
    let max_age = params(e).max_price_age;
    let now = e.ledger().timestamp();
    let (mut value, mut limit, mut liq, mut fresh) = (0i128, 0i128, 0i128, true);
    for (asset, amt) in b.collateral.iter() {
        if amt <= 0 {
            continue;
        }
        let cfg: CollateralCfg = pget(e, &Key::Collateral(asset.clone())).unwrap();
        match try_price(e, &asset) {
            None => fresh = false,
            Some(p) => {
                fresh &= now <= p.timestamp + max_age;
                let v = value_of(e, amt, p.price, cfg.decimals);
                value += v;
                if cfg.enabled && issuer_allows(e, &asset, who) {
                    limit += v * cfg.ltv_bps as i128 / BPS;
                }
                liq += v * cfg.liq_bps as i128 / BPS;
            }
        }
    }
    (value, limit, liq, fresh)
}

fn take_interest(p: &mut Pool, d: &mut Draw, amount: i128, reserve_bps: u32) {
    d.interest -= amount;
    p.interest = (p.interest - amount).max(0);
    p.reserve += amount * reserve_bps as i128 / BPS;
    p.cash += amount;
}

fn apply_payment(e: &Env, p: &mut Pool, id: u64, d: &mut Draw, pay: i128, inbound: bool) {
    let pi = pay.min(d.interest);
    take_interest(p, d, pi, params(e).reserve_bps);
    let pp = (pay - pi).min(d.principal);
    d.principal -= pp;
    p.principal -= pp;
    p.weight -= pp * d.rate_bps as i128;
    p.cash += pp;
    let closed = d.principal == 0 && d.interest == 0;
    let borrower = d.borrower.clone();
    if closed {
        e.storage().persistent().remove(&Key::Draw(id));
        let mut b = load_borrower(e, &borrower);
        if let Some(i) = b.draws.first_index_of(id) {
            b.draws.remove(i);
        }
        save_borrower(e, &borrower, &b);
        drop_dust(p);
    } else {
        pset(e, &Key::Draw(id), d);
    }
    Repaid {
        borrower,
        draw_id: id,
        interest: pi,
        principal: pp,
        closed,
        inbound,
    }
    .publish(e);
}

fn auction_discount(prm: &Params, elapsed: u64) -> u32 {
    let t = elapsed.min(prm.auction_duration) as i128;
    let span = (prm.auction_max_bps - prm.auction_start_bps) as i128;
    prm.auction_start_bps + (span * t / prm.auction_duration as i128) as u32
}

fn quote(e: &Env, lot: &Lot, asset: &Address, amount: i128) -> Quote {
    if amount <= 0 || lot.debt == 0 {
        fail(e, Error::BadAmount);
    }
    let avail = lot.collateral.get(asset.clone()).unwrap_or(0);
    if avail <= 0 {
        fail(e, Error::NotEnoughCollateral);
    }
    let prm = params(e);
    let cfg: CollateralCfg = pget(e, &Key::Collateral(asset.clone())).unwrap();
    let price = price_of(e, asset, prm.liq_price_age);
    let disc = auction_discount(&prm, e.ledger().timestamp() - lot.started);
    let keep = BPS - disc as i128;
    let num = pow10(cash_dec(e));
    let den = pow10(price_dec(e) + cfg.decimals);
    let cap = ceil_div(lot.debt * BPS * den, price * keep * num);
    let amt = amount.min(avail).min(cap);
    let cost = ceil_div(amt * price * keep * num, BPS * den);
    Quote {
        amount: amt,
        cost,
        discount_bps: disc,
    }
}

/// Apply recovered cash to a lot: debt first, the rest is held for the
/// borrower until `resolve`.
fn recover(e: &Env, borrower: &Address, lot: &mut Lot, p: &mut Pool, proceeds: i128) {
    let to_debt = proceeds.min(lot.debt);
    let surplus = proceeds - to_debt;
    lot.debt -= to_debt;
    lot.recovered += to_debt;
    lot.surplus += surplus;
    p.in_default -= to_debt;
    p.cash += to_debt;
    p.owed += surplus;
    pset(e, &Key::Lot(borrower.clone()), lot);
    Recovered {
        borrower: borrower.clone(),
        to_debt,
        surplus,
        remaining_debt: lot.debt,
    }
    .publish(e);
}

#[cfg(test)]
mod test;
