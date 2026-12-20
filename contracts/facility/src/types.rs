use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, Map, Symbol, Vec};

pub const BPS: i128 = 10_000;
pub const YEAR: i128 = 31_536_000;
pub const DAY: i64 = 86_400;
/// Virtual offset in the share price. Pool assets come from internal
/// accounting (donations to the contract are not counted), so the classic
/// first-depositor inflation attack has no lever; the offset only keeps the
/// first deposit at 1:1 and avoids division by zero.
pub const VIRTUAL_SHARES: i128 = 1;
pub const VIRTUAL_ASSETS: i128 = 1;
pub const MAX_OPEN_DRAWS: u32 = 16;
pub const MAX_COLLATERAL_ASSETS: u32 = 8;

/// SEP-40 asset identifier (same encoding as RedStone and Reflector).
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
    BadAmount = 1,
    Paused = 2,
    UnknownBorrower = 3,
    BorrowerInactive = 4,
    UnsupportedCollateral = 5,
    MarketClosed = 6,
    PriceMissing = 7,
    PriceStale = 8,
    BadTenor = 9,
    OverLimit = 10,
    OverCollateralLimit = 11,
    InsufficientLiquidity = 12,
    UnknownDraw = 13,
    NotOwner = 14,
    MarginCallActive = 15,
    Overdue = 16,
    InDefault = 17,
    Healthy = 18,
    NoMarginCall = 19,
    GracePeriod = 20,
    NoLot = 21,
    NotEnoughCollateral = 22,
    SlippageExceeded = 23,
    AuctionRunning = 24,
    NoRedemptionDesk = 25,
    UnknownTicket = 26,
    LotNotExhausted = 27,
    UnallocatedTooLow = 28,
    TooManyDraws = 29,
    InsufficientShares = 30,
    UnknownWithdrawal = 31,
    BadParams = 32,
    StillUnhealthy = 33,
    AlreadySettled = 34,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Params {
    /// New draws, rolls and collateral releases need a NAV younger than this.
    pub max_price_age: u64,
    /// Margin calls and liquidation pricing accept a NAV up to this age
    /// (a money market fund strikes NAV once per business day).
    pub liq_price_age: u64,
    pub max_tenor: u64,
    /// Time a borrower has to cure a margin call.
    pub grace_period: u64,
    /// Share of interest kept as a first-loss reserve.
    pub reserve_bps: u32,
    /// Dutch auction on seized collateral: discount to NAV at start and cap.
    pub auction_start_bps: u32,
    pub auction_max_bps: u32,
    pub auction_duration: u64,
}

/// Business calendar of the collateral's home market. While it is closed the
/// exit (issuer redemption) is shut, so borrowers can use only the after-hours
/// share of their limit (`set_after_hours`), or nothing when none is set.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Calendar {
    /// Bit n set = closed on weekday n (0 = Monday ... 6 = Sunday).
    pub closed_weekdays: u32,
    /// Seconds added to UTC to get market local time (e.g. -18000 for New York EST).
    pub utc_offset: i64,
    /// Open window, in seconds after local midnight: [open_from, open_to).
    pub open_from: u32,
    pub open_to: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollateralCfg {
    pub ltv_bps: u32,
    pub liq_bps: u32,
    pub decimals: u32,
    /// Transfer agent that redeems the asset at NAV, if any.
    pub desk: Option<Address>,
    pub enabled: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Borrower {
    pub limit: i128,
    pub rate_bps: u32,
    pub active: bool,
    pub collateral: Map<Address, i128>,
    pub draws: Vec<u64>,
    /// 0 when no margin call is open.
    pub call_deadline: u64,
    pub defaulted: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Draw {
    pub borrower: Address,
    pub principal: i128,
    /// Interest accrued and unpaid as of `last`.
    pub interest: i128,
    pub rate_bps: u32,
    pub last: u64,
    pub opened: u64,
    pub maturity: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pool {
    /// Cash token the pool accounts for (the contract balance may be higher:
    /// the difference is unallocated inbound settlement).
    pub cash: i128,
    /// First-loss reserve, held inside `cash`.
    pub reserve: i128,
    pub principal: i128,
    /// Accrued unpaid interest on open draws as of `acc_ts`.
    pub interest: i128,
    /// Sum of principal * rate_bps over open draws.
    pub weight: i128,
    pub acc_ts: u64,
    /// Lenders' claim on defaulted borrowers, pending recovery.
    pub in_default: i128,
    pub shares: i128,
    /// Shares escrowed in the withdrawal queue.
    pub queued: i128,
    pub next_draw: u64,
    pub q_head: u64,
    pub q_tail: u64,
    /// Cumulative losses absorbed by lenders after the reserve.
    pub losses: i128,
    /// Cash held for defaulted borrowers (auction surplus), paid on `resolve`.
    pub owed: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pending {
    pub desk: Address,
    pub ticket: u64,
    pub asset: Address,
    pub amount: i128,
}

/// Seized collateral of a defaulted borrower and the debt it secures.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Lot {
    pub debt: i128,
    pub collateral: Map<Address, i128>,
    pub started: u64,
    pub pending: Vec<Pending>,
    pub recovered: i128,
    /// Proceeds above the debt, returned to the borrower on `resolve`.
    pub surplus: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    pub amount: i128,
    pub cost: i128,
    pub discount_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueueEntry {
    pub lender: Address,
    pub shares: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub debt: i128,
    pub collateral_value: i128,
    /// Maximum debt at the loan-to-value limits.
    pub borrow_limit: i128,
    /// Debt above which a margin call may be opened.
    pub liq_value: i128,
    /// liq_value / debt in basis points (i128::MAX when debt is zero).
    pub health_bps: i128,
    pub overdue: bool,
    pub call_deadline: u64,
    pub defaulted: bool,
    pub price_fresh: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Roles {
    pub admin: Address,
    pub operator: Address,
    pub agent: Address,
}

// ----- events -----

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposited {
    #[topic]
    pub lender: Address,
    pub amount: i128,
    pub shares: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub lender: Address,
    pub shares: i128,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawQueued {
    #[topic]
    pub lender: Address,
    pub id: u64,
    pub shares: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawFilled {
    #[topic]
    pub lender: Address,
    pub id: u64,
    pub shares: i128,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SharesTransferred {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BorrowerSet {
    #[topic]
    pub borrower: Address,
    pub limit: i128,
    pub rate_bps: u32,
    pub active: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollateralMoved {
    #[topic]
    pub borrower: Address,
    #[topic]
    pub asset: Address,
    /// Positive when pledged, negative when released.
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Drawn {
    #[topic]
    pub borrower: Address,
    pub draw_id: u64,
    pub amount: i128,
    pub rate_bps: u32,
    pub maturity: u64,
    pub to: Address,
    pub to_muxed_id: Option<u64>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Repaid {
    #[topic]
    pub borrower: Address,
    pub draw_id: u64,
    pub interest: i128,
    pub principal: i128,
    pub closed: bool,
    /// True when attributed from an inbound transfer to the draw's W address.
    pub inbound: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rolled {
    #[topic]
    pub borrower: Address,
    pub draw_id: u64,
    pub interest: i128,
    pub maturity: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarginCalled {
    #[topic]
    pub borrower: Address,
    pub deadline: u64,
    pub debt: i128,
    pub liq_value: i128,
    pub overdue: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Cured {
    #[topic]
    pub borrower: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Liquidated {
    #[topic]
    pub borrower: Address,
    pub claim: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollateralSold {
    #[topic]
    pub borrower: Address,
    #[topic]
    pub buyer: Address,
    pub asset: Address,
    pub amount: i128,
    pub cost: i128,
    pub discount_bps: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedemptionRequested {
    #[topic]
    pub borrower: Address,
    pub asset: Address,
    pub amount: i128,
    pub ticket: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recovered {
    #[topic]
    pub borrower: Address,
    pub to_debt: i128,
    pub surplus: i128,
    pub remaining_debt: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LotClosed {
    #[topic]
    pub borrower: Address,
    pub shortfall: i128,
    pub reserve_cover: i128,
}

/// One inbound transfer settled: `paid` went to the draw, `returned` back to
/// the sender.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InboundSettled {
    #[topic]
    pub from: Address,
    pub from_muxed_id: Option<u64>,
    pub tx: BytesN<32>,
    pub event: u32,
    pub draw_id: u64,
    pub paid: i128,
    pub returned: i128,
}

/// The asset's issuer took back part of a borrower's pledge or lot.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssuerClawback {
    #[topic]
    pub borrower: Address,
    #[topic]
    pub asset: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PausedSet {
    pub paused: bool,
}
