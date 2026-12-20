# Architecture

Three Soroban contracts and an off-chain settlement agent.

```mermaid
flowchart LR
    subgraph Stellar
      USDC[USDC SAC]
      TMMF[tMMF SAC<br/>AUTH_REQUIRED, revocable, clawback]
      FUND[fund<br/>transfer agent, SAC admin]
      ORA[oracle<br/>SEP-40 NAV]
      FAC[facility<br/>credit line]
    end
    AGENT[settlement agent<br/>scripts/keeper.ts]
    BACKUP[backup NAV publisher<br/>scripts/nav.ts, GitHub Actions]
    RS[RedStone SEP-40<br/>Stellar mainnet]
    FUND -- set_authorized, mint, clawback --> TMMF
    FUND -- clawback_pledge --> FAC
    FAC -- authorized, clawback --> TMMF
    FAC -- lastprice --> ORA
    FAC -- request_redeem, claim --> FUND
    FAC <-- transfer --> USDC
    FAC <-- transfer --> TMMF
    AGENT -- set_price --> ORA
    BACKUP -- set_price when stale --> ORA
    AGENT -- reads --> RS
    AGENT -- getEvents to_muxed_id --> USDC
    AGENT -- settle_inbound, margin_call, liquidate, redeem --> FAC
```

## Contracts

| Contract | Source | Role |
|---|---|---|
| `facility` | [`contracts/facility/src/lib.rs`](../contracts/facility/src/lib.rs) | Lender pool, borrower credit lines, draws, repayment, margin calls, liquidation, auction, redemption, loss allocation |
| `fund` | [`contracts/fund/src/lib.rs`](../contracts/fund/src/lib.rs) | Transfer agent of the fund share: holder registry on the share's SAC, freezes and clawbacks (including a borrower's pledge), NAV, subscription, redemption tickets with a settlement delay |
| `oracle` | [`contracts/oracle/src/lib.rs`](../contracts/oracle/src/lib.rs) | SEP-40 price feed with RedStone's layout (8 decimals, `PriceData { price, timestamp }`), publisher allow-list, 96 records of history |

The facility talks to the price feed and the redemption desk through two small client traits (`PriceFeed`, `RedemptionDesk`, top of `lib.rs`), so on mainnet it points at RedStone's contract and at the fund issuer's own transfer agent without a code change.

## Roles

| Role | Can do | Cannot do |
|---|---|---|
| admin | `set_roles`, `set_params`, `set_collateral`, `set_after_hours`, `withdraw_reserve` (up to the reserve balance), `upgrade` | Move lender cash or borrower collateral |
| operator (credit desk) | `set_borrower` (limit, rate, active), `set_calendar`, `set_holidays`, `set_paused` | Same |
| agent (settlement) | `settle_inbound`: settle a W-address transfer once; the draw takes its debt and the rest goes back to the sender, only from unallocated cash | Touch pool cash, lender shares or collateral |
| asset admin (the fund's issuer or transfer agent, as the asset's SAC names it) | `issuer_clawback`: take back part of one borrower's pledge or seized lot | Touch another borrower's shares, or any cash |
| anyone | `margin_call`, `cure`, `liquidate`, `redeem_collateral`, `claim_redemption`, `resolve`, `process_queue`, `repay` (own funds), `settle_default` (own funds) | Act before the conditions hold: every risk call checks the borrower's state itself |

Borrowers sign their own `deposit_collateral`, `withdraw_collateral`, `draw` and `roll`. Lenders sign `deposit`, `withdraw`, `request_withdraw`, `transfer_shares`. A test runs every role-gated call with no authorization and expects a refusal ([`test.rs`](../contracts/facility/src/test.rs), `privileged_calls_need_their_role`).

## Accounting

The pool keeps its own ledger and never reads its token balance to price shares, so a donation cannot move the share price.

```
lender_assets = cash − reserve + principal + interest × (1 − reserve_bps) + in_default
share_price   = (lender_assets + 1) / (shares + 1)      one virtual share and one virtual unit of cash
```

| Field | Meaning |
|---|---|
| `cash` | USDC the pool holds for lenders and the reserve |
| `reserve` | First-loss reserve: `reserve_bps` of every interest payment |
| `principal`, `interest` | Open draws: principal and interest accrued to now (per second, simple interest at each draw's rate, tracked in aggregate through `weight = Σ principal × rate`) |
| `in_default` | Claims of lots still being worked out |
| `owed` | Cash that belongs to a defaulted borrower (auction or redemption surplus) until `resolve` returns it |
| `losses` | Shortfalls lenders absorbed after the reserve |

`unallocated = balance − cash − owed` is cash that arrived by plain transfer (W-address repayments) and has not been settled yet. `settle_inbound` can only consume that amount, and each transfer once.

The property test ([`test/prop.rs`](../contracts/facility/src/test/prop.rs)) runs 64 random sequences of up to 60 operations (deposits, withdrawals, queued exits, pledges, releases, draws, repayments, W-address repayments, rolls, NAV moves, time jumps, margin calls, cures, liquidations, auction fills, redemptions, claims, resolutions, issuer freezes and clawbacks) and checks after every step:

1. token balance ≥ `cash + owed`
2. Σ principal of open draws = `principal`
3. Σ lender shares = `shares`
4. share price does not fall unless `losses` grew
5. fund shares the facility holds = shares pledged + shares seized

## Lifecycle of a draw

```mermaid
stateDiagram-v2
    [*] --> Open: draw (market open, NAV fresh, within limit and LTV)
    Open --> Open: repay (partial), roll (before maturity, interest paid)
    Open --> Closed: repay in full, or transfer to W address + settle_inbound
    Open --> Called: margin_call (overdue, or debt > liq value), or an issuer clawback that leaves debt > liq value
    Called --> Open: cure (debt ≤ LTV value, nothing overdue)
    Called --> Lot: liquidate (after grace_period)
    Lot --> Lot: buy_collateral (auction), redeem_collateral, claim_redemption, settle_default
    Lot --> [*]: resolve
```

### Gates on new credit

`draw` and `roll` need, besides the borrower's signature and limit:

- the facility not paused;
- a NAV younger than `max_price_age` for every pledged asset;
- debt after the draw ≤ Σ collateral value × `ltv_bps`, counting only assets whose issuer has not frozen the borrower, times the share of that limit the calendar allows now:
  - all of it while the market is open: the weekday is not in `closed_weekdays` at `utc_offset`, the day is not a stored holiday, and the time of day is inside `[open_from, open_to)`;
  - while it is closed, the `after_hours` share set by the admin (80% on the live facilities, so 72% of NAV instead of 90%), because shares seized on a Saturday wait for the fund to reopen before they can be redeemed. With no share set, a closed market lends nothing (`MarketClosed`).

`withdraw_collateral` is held to the same limit while draws are open, so a borrower cannot draw at the weekend limit and then take shares back up to the business-day one.

Repayment is never gated: borrowers can always pay back.

### Repayment by W address

Each draw has its own muxed contract address, `W(facility, draw_id)` ([`sdk/nostro.ts`](../sdk/nostro.ts), `muxedContract`). A bank, anchor or wallet pays it with a plain USDC transfer. The USDC contract emits the transfer with `to_muxed_id = draw_id`; the agent scans those events (`inboundTransfers`) and calls `settle_inbound(tx, event, draw_id, amount, from)` with the transfer's transaction hash, event index and sender. The draw takes what it owes; any excess, or the whole transfer when the draw is already closed, goes back to the sender in the same call. The facility checks the amount against unallocated cash, so the agent cannot invent a repayment, and records the transfer, so a second settlement of it is refused (`AlreadySettled`) and an agent restarted mid-pass never pays or refunds twice.

### Default

1. **Margin call.** Anyone can call `margin_call` when a draw is past maturity or debt exceeds collateral value × `liq_bps` at a price younger than `liq_price_age`. The borrower gets `grace_period` to repay or pledge more, then anyone can call `cure`.
2. **Liquidation.** After the grace period, `liquidate` moves all pledged collateral into a lot. The lot's debt is principal plus interest net of the reserve's share; the pool books it as `in_default`, so the share price does not move.
3. **Auction.** For `auction_duration` the lot sells at NAV minus a discount that grows linearly from `auction_start_bps` to `auction_max_bps`. The facility sends shares with a plain SAC transfer, which only succeeds when the fund approved the buyer. Sales stop at what the debt needs. The buyer authorizes `max_cost` and gets the difference back, because the price moves between simulation and execution.
4. **Redemption.** After the auction window anyone can call `redeem_collateral`. The facility pre-authorizes the fund's `burn` of its shares with `authorize_as_current_contract`, receives a ticket, and `claim_redemption` collects the cash after the fund's settlement delay.
5. **Resolution.** `resolve` closes the lot. If the debt is paid, remaining shares and any surplus go back to the borrower. If collateral ran out first, the reserve covers the shortfall and lenders take the rest as `losses`.

### Issuer controls

The facility holds every borrower's shares in one balance, as a custodian does, and keeps the issuer's controls working borrower by borrower.

- **Freeze.** The issuer freezes a borrower with its usual tool: `set_authorized(false)` on the asset's SAC, `freeze_holder` on the fund. The facility reads that status (`authorized`) whenever it values a position: frozen shares stop counting toward the borrowing limit but still secure what is owed, and the asset itself refuses to send them back. A lot that closes while the borrower is frozen returns its unsold shares to the borrower's pledge rather than its wallet. Other borrowers carry on, so the issuer never has to freeze the facility itself, which would stop every movement of its shares as for any holder.
- **Clawback.** `issuer_clawback(asset, borrower, amount)` can only be called by the asset's admin, the issuer or the transfer agent its SAC names. It takes the shares off that borrower's pledge or lot and claws them back from the facility's balance in the same call, so the books never count a share the facility no longer holds. When the rest no longer covers the debt, a margin call opens at once. The fund wraps it as `clawback_pledge(lender, borrower, amount)`: the manager signs once, and the fund authorizes the asset's clawback for that one call with `authorize_as_current_contract`. The admin's signature names the borrower, so an authorization for the asset's clawback alone cannot be redirected to another borrower's pledge (test `only_the_asset_admin_claws_back_and_only_what_is_pledged`).

## Lender exits

`withdraw` pays out at once from free cash. When cash is lent out, `request_withdraw` locks the shares in a FIFO queue; `process_queue` (anyone) pays the head of the queue as repayments arrive. A lender can also sell the position: `transfer_shares`.

## Parameters

| Parameter | Shared testnet deployment | Practice facility | Demo run | Meaning |
|---|---|---|---|---|
| `max_price_age` | 36 h | 36 h | 24 h | NAV age allowed for new credit and cures |
| `liq_price_age` | 4 days | 4 days | 4 days | NAV age allowed for margin calls and liquidation (covers a long weekend) |
| `max_tenor` | 7 days | 10 min | 7 days | Longest draw |
| `grace_period` | 24 h | 60 s | 30 s | Time to cure a margin call |
| `reserve_bps` | 10% | 10% | 10% | Share of interest that funds the first-loss reserve |
| `auction_start_bps` → `auction_max_bps` | 1% → 5% | 1% → 5% | 1% → 5% | Auction discount to NAV |
| `auction_duration` | 6 h | 60 s | 60 s | Auction window before redemption opens |
| collateral `ltv_bps` / `liq_bps` | 90% / 95% | 90% / 95% | 90% / 95% | Borrowing limit and margin-call threshold per asset |
| calendar | closed Saturday and Sunday, UTC−5, 13 US bond market holidays through 2027 | open every day | open every day, one holiday marked during the run | When the full limit is available |
| `after_hours` | 80% of each limit | 80% of each limit | 80% of each limit | Share of each limit lent while the fund is closed |

The practice facility ([`deployments/practice.json`](../deployments/practice.json)) serves the credit lines that visitors of the web app open. Advances last ten minutes at most and a default resolves in about four, so the pool's cash always comes back on its own. The demo shortens the waits so the whole lifecycle fits in about six minutes.

## Applying for a line

An application is an ordinary Stellar payment: 1 XLM to the desk, memo `credit line`. Since CAP-67 a classic payment emits the same `transfer` event as a contract call, with the memo in `to_muxed_id`, so the desk finds applications with one `getEvents` filter (`applications` in [`sdk/line.ts`](../sdk/line.ts)) and needs no web server. The payment covers the two transactions that answer it: `approve_holder` on the fund, then `set_borrower` on the facility. After a default the line is inactive; the same payment reopens it.

The same channel carries what a visitor asks the fund for its own account, as the issuer would do it: 0.1 XLM with the memo `issuer freeze`, `issuer unfreeze` or `issuer clawback` (`requests` in [`sdk/line.ts`](../sdk/line.ts)). The keeper, acting as the fund's transfer agent, answers with the fund's own call (`freeze_holder`, `approve_holder`, `clawback_pledge` of 100 tMMF at most), for borrowers of the practice facility only. A request leaves the queue before it runs, so a restarted keeper never claws back twice. The contracts are the production ones: only the request travels as a payment.

In the web app the account is a key generated in the browser or the visitor's Freighter wallet. Both sign through the same `Signer` type in [`sdk/nostro.ts`](../sdk/nostro.ts).

## Settlement agent

[`scripts/keeper.ts`](../scripts/keeper.ts) runs one pass per minute on the live facility and one every three seconds on the practice facility (or once with `--once`). Each facility has its own desk account, so the two loops never compete for a sequence number:

1. Mirror the USDY NAV from RedStone on mainnet to the testnet oracle when it changes, or every hour.
2. Approve the accounts that applied, then act on visitors' requests to the fund: freeze, lift the freeze, claw back (practice facility).
3. Scan USDC transfer events to the facility's W addresses and settle each new one with `settle_inbound`. A refusal from the contract is final and logged; network trouble leaves the transfer for the next pass.
4. For each borrower with an open draw or a lot: open margin calls, cure, liquidate; for each lot: redeem after the auction, claim matured tickets, resolve.
5. Pay the withdrawal queue.
6. Roll the demo borrower's draws four days before maturity, with the borrower's own signature, so the live facility always shows an open loan.
7. Every hour, extend the code and instances of the facility, fund and oracle to 30 days once fewer than 25 remain (`keepAlive`), so that rent is paid by the desk in small steps and never by a visitor's transaction.

[`deploy/nostro-keeper.service`](../deploy/nostro-keeper.service) runs it as a systemd user service.

A second publisher, with its own key on the oracles' allow-list, backs up the NAV: [`scripts/nav.ts`](../scripts/nav.ts) runs every 30 minutes on GitHub Actions ([`.github/workflows/nav.yml`](../.github/workflows/nav.yml)), publishes when an oracle has gone two hours without an update, and fails when a facility's NAV is too old to lend, which the workflow badge shows.

Every step goes through the same contract checks a stranger would face; the agent's only privilege is `settle_inbound`, bounded by unallocated cash and once per transfer.

## Upgrades

All three contracts upgrade through the admin with `update_current_contract(ContractExecutable::Wasm(hash))`. [`scripts/upgrade.ts`](../scripts/upgrade.ts) (`npm run upgrade`) uploads the current wasm and upgrades the live facilities and funds in place, storage untouched, and records each upgrade in the deployment file.

Storage entries extend their TTL when used. The facility and the fund extend to 30 days whenever fewer than 15 remain: rent is paid for the whole length of an extension, and a short one keeps each transaction's fee far below the network's cap. The oracle extends to 120 days.
