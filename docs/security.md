# Security

Every defense below was removed once and a named test failed every time: 7 of 7 mutations caught ([table](#mutation-checks)). The contracts carry 47 tests, and a property test runs 64 random sequences of up to 59 operations, issuer freezes and clawbacks included, with the accounting checked after every step.

Who can act on a facility, and what each one can sign:

| Actor | Can | Cannot |
|---|---|---|
| Borrower | pledge and withdraw its fund shares, draw, repay, roll | draw past its limit or its collateral, touch another borrower |
| Lender | deposit, withdraw, queue a withdrawal, transfer pool shares | take cash that backs an open draw |
| Buyer | buy seized shares at the auction price, with a price cap it signs | buy more than the debt needs |
| Fund issuer (asset admin) | freeze a holder, claw back shares, including pledged ones | claw back more than is pledged |
| Admin | set terms and collateral, withdraw the reserve, upgrade | move borrower collateral or lender cash |
| Operator | approve borrowers, set the trading calendar, pause new credit | stop repayments |
| Settlement agent (keeper) | apply a payment that reached a W address | apply the same payment twice |
| NAV publishers | publish a price with a timestamp | publish a zero, a past or a future price |

## Threats, defenses and tests

### A borrower takes more than its collateral covers

Each draw values the pledged shares at the oracle NAV times the advance rate, then checks the borrower's own limit and the pool's free cash ([facility lib.rs:480](../contracts/facility/src/lib.rs#L480)). A pledge can only be withdrawn while the rest still covers the debt.

Tests: [`draw_limits`](../contracts/facility/src/test.rs#L271), [`draw_cannot_exceed_free_liquidity`](../contracts/facility/src/test.rs#L319), [`collateral_release_respects_ltv`](../contracts/facility/src/test.rs#L1064), [`draw_requires_borrower_signature`](../contracts/facility/src/test.rs#L1137), [`interest_accrues_linearly_across_draws`](../contracts/facility/src/test.rs#L249).

### A stale or false NAV

A price older than the facility's `max_price_age`, or missing, stops new credit with `PriceStale` or `PriceMissing` ([facility lib.rs:1365](../contracts/facility/src/lib.rs#L1365)); repayments keep working. The oracle accepts a price only from a listed publisher, only above zero, at most 60 seconds ahead of the ledger clock, and only newer than the last one ([oracle lib.rs:164](../contracts/oracle/src/lib.rs#L164)). Only the oracle admin lists publishers. Two publishers with separate keys keep the NAV fresh: the keeper and a backup on GitHub Actions ([`scripts/nav.ts`](../scripts/nav.ts)).

Tests: [`stale_or_missing_nav_blocks_new_credit_only`](../contracts/facility/src/test.rs#L411), [`missing_price_is_reported`](../contracts/facility/src/test.rs#L434), [`rejects_bad_updates`](../contracts/oracle/src/test.rs#L72), [`only_admin_manages_publishers`](../contracts/oracle/src/test.rs#L100), [`history_is_bounded`](../contracts/oracle/src/test.rs#L62), [`metadata_matches_redstone_layout`](../contracts/oracle/src/test.rs#L36).

### Credit while the fund cannot redeem

Fund shares are redeemed on business days, so the facility lends only inside the fund's trading window and never on a weekend or a listed holiday ([facility lib.rs:1226](../contracts/facility/src/lib.rs#L1226)).

Tests: [`no_new_credit_on_weekends_or_holidays_but_repay_works`](../contracts/facility/src/test.rs#L355), [`trading_window_is_enforced`](../contracts/facility/src/test.rs#L391).

### The fund issuer freezes or claws back pledged shares

Regulated fund shares can be frozen or clawed back by their issuer at any time, which is why lenders rarely accept them. The facility reads the issuer's own flag on every valuation: a frozen borrower's shares count for zero, so it cannot draw ([facility lib.rs:1386](../contracts/facility/src/lib.rs#L1386)), and other borrowers are untouched. When the issuer claws back, only the asset admin can sign, only what that borrower has pledged or had seized can be taken, and a margin call opens at once if the rest no longer covers the debt ([facility lib.rs:965](../contracts/facility/src/lib.rs#L965), [facility lib.rs:967](../contracts/facility/src/lib.rs#L967)). Shares a frozen borrower cannot receive stay pledged in its name, within the issuer's reach ([facility lib.rs:916](../contracts/facility/src/lib.rs#L916)). The fund authorizes the token clawback for the facility in the same call ([fund lib.rs:200](../contracts/fund/src/lib.rs#L200)).

Tests: [`a_frozen_borrower_cannot_borrow_against_its_shares`](../contracts/facility/src/test.rs#L875), [`freezing_one_borrower_leaves_the_others_alone`](../contracts/facility/src/test.rs#L898), [`a_frozen_borrower_keeps_its_unsold_shares_pledged`](../contracts/facility/src/test.rs#L915), [`issuer_claws_back_part_of_one_pledge`](../contracts/facility/src/test.rs#L788), [`clawback_that_uncovers_the_debt_opens_a_margin_call`](../contracts/facility/src/test.rs#L812), [`clawback_reaches_seized_shares`](../contracts/facility/src/test.rs#L829), [`only_the_asset_admin_claws_back_and_only_what_is_pledged`](../contracts/facility/src/test.rs#L840), [`unsupported_or_unauthorized_collateral_is_rejected`](../contracts/facility/src/test.rs#L334), [`freeze_blocks_transfers_and_clawback_works`](../contracts/fund/src/test.rs#L88), [`unapproved_address_cannot_receive_shares`](../contracts/fund/src/test.rs#L105), [`subscribe_requires_approval`](../contracts/fund/src/test.rs#L54).

On testnet, anyone can play the issuer from the app: the keeper freezes, lifts or claws back that visitor's own shares, and [`npm run line`](../scripts/line.ts) checks each refusal on chain.

### A payment applied twice, or kept

A customer pays a draw's W address; the agent applies it with `settle_inbound`, keyed by the payment's transaction hash and event index, so the same payment can never be applied twice (`AlreadySettled`, [facility lib.rs:583](../contracts/facility/src/lib.rs#L583)). Any excess goes back to the sender, and a payment to a closed draw goes back whole.

Tests: [`transfer_to_w_address_is_settled_once_and_the_excess_returned`](../contracts/facility/src/test.rs#L453), [`transfer_to_a_closed_draw_goes_back_to_its_sender`](../contracts/facility/src/test.rs#L486), [`draw_to_muxed_payout_and_repay_by_third_party`](../contracts/facility/src/test.rs#L219), [`partial_payments_go_to_interest_first`](../contracts/facility/src/test.rs#L508).

### An unfair liquidation

A margin call gives the borrower a grace period to repay or pledge more ([facility lib.rs:723](../contracts/facility/src/lib.rs#L723)); a borrower back above water cannot be liquidated. The auction sells only what the debt needs and returns the rest, its discount rises to a cap and no further ([facility lib.rs:1515](../contracts/facility/src/lib.rs#L1515)), and a buyer signs a price cap that a NAV move cannot break. What the auction leaves is redeemed at NAV through the fund.

Tests: [`nav_drop_margin_call_then_cure_with_more_collateral`](../contracts/facility/src/test.rs#L548), [`liquidation_waits_for_grace_period`](../contracts/facility/src/test.rs#L584), [`healthy_borrower_cannot_be_liquidated_after_recovery`](../contracts/facility/src/test.rs#L608), [`defaulted_by_overdue`](../contracts/facility/src/test.rs#L623), [`auction_sells_only_what_the_debt_needs_and_returns_the_rest`](../contracts/facility/src/test.rs#L637), [`buyer_signature_survives_a_price_move`](../contracts/facility/src/test.rs#L695), [`auction_discount_is_capped`](../contracts/facility/src/test.rs#L734), [`redemption_at_nav_after_auction_window`](../contracts/facility/src/test.rs#L745), [`roll_pays_interest_and_extends_maturity`](../contracts/facility/src/test.rs#L524).

### Lenders robbed through the pool

Pool shares are priced with virtual shares and assets, and the pool counts only the cash it booked, so a first depositor cannot inflate the share price with a donation ([facility lib.rs:282](../contracts/facility/src/lib.rs#L282)). A loss hits the first-loss reserve before lenders ([facility lib.rs:939](../contracts/facility/src/lib.rs#L939)). Withdrawals that wait for repayments are paid in arrival order.

Tests: [`first_depositor_cannot_inflate_share_price`](../contracts/facility/src/test.rs#L1048), [`shortfall_hits_reserve_first_then_lenders`](../contracts/facility/src/test.rs#L939), [`defaulted_debt_can_be_settled_in_cash`](../contracts/facility/src/test.rs#L982), [`withdrawal_queue_is_fifo_and_fills_from_repayments`](../contracts/facility/src/test.rs#L999), [`shares_are_transferable`](../contracts/facility/src/test.rs#L1035), [`reserve_withdrawal_and_params_validation`](../contracts/facility/src/test.rs#L1083).

### A privileged key misused

Roles are split: the admin sets terms, collateral and the reserve, and upgrades; the operator approves borrowers, sets the calendar and pauses; the agent applies inbound payments ([facility lib.rs:142](../contracts/facility/src/lib.rs#L142)). A pause stops new credit only ([facility lib.rs:1220](../contracts/facility/src/lib.rs#L1220)): borrowers can always repay and lenders can always withdraw free cash. Terms outside safe bounds are refused (`BadParams`).

Tests: [`privileged_calls_need_their_role`](../contracts/facility/src/test.rs#L1112) (params, borrowers, holidays, pause, reserve, settlement, clawback, draw), [`reserve_withdrawal_and_params_validation`](../contracts/facility/src/test.rs#L1083), [`bad_inputs`](../contracts/fund/src/test.rs#L116).

## Accounting invariants

After every step of every facility test, and after each of up to 59 random operations in [`accounting_invariants_hold`](../contracts/facility/src/test/prop.rs#L207) ([`test/prop.rs`](../contracts/facility/src/test/prop.rs)):

- the facility's USDC balance covers booked cash plus what it owes back;
- the reserve stays between zero and booked cash;
- every fund share the facility holds is pledged by, or seized from, a borrower;
- open draws add up to the pool's principal;
- pool shares are conserved;
- the share price falls only when a loss is booked.

## The deployed code is the reviewed code

- CI rebuilds the three contracts with a pinned toolchain (Rust 1.99.1, Stellar CLI 30.0.1) and fails if the wasm differs from [`artifacts/`](../artifacts) ([`ci.yml`](../.github/workflows/ci.yml)).
- [`npm run verify`](../scripts/verify.ts), with no key, compares the on-chain code of all 9 deployed contracts with `artifacts/`, reads the tMMF issuer flags and the token admin from Horizon and the chain, checks solvency, NAV age and pause, and finds every recorded transaction on Horizon: 22 of 22 checks passed.
- Only the admin can upgrade ([facility lib.rs:237](../contracts/facility/src/lib.rs#L237)), and every upgrade is a public transaction that `npm run verify` checks against `artifacts/`.

## Mutation checks

Each row removes one defense from the code, runs the facility tests, and restores it. A row passes when at least one test fails.

| Defense removed | Where | Caught by |
|---|---|---|
| The facility reads the issuer's freeze flag | `issuer_allows` | `a_frozen_borrower_cannot_borrow_against_its_shares` |
| Shares a frozen borrower cannot receive stay pledged | `resolve` | `a_frozen_borrower_keeps_its_unsold_shares_pledged` |
| A payment cannot be applied twice | `settle_inbound` | `transfer_to_w_address_is_settled_once_and_the_excess_returned` |
| A clawback that uncovers the debt opens a margin call | `issuer_clawback` | `clawback_that_uncovers_the_debt_opens_a_margin_call` |
| Only the asset admin claws back | `issuer_clawback` | `only_the_asset_admin_claws_back_and_only_what_is_pledged` |
| The facility takes the shares it books as clawed back | `issuer_clawback` | `issuer_claws_back_part_of_one_pledge`, `clawback_reaches_seized_shares`, `accounting_invariants_hold` and 2 more |
| The fund authorizes the token clawback for the facility | `clawback_pledge` (fund) | `issuer_claws_back_part_of_one_pledge`, `clawback_reaches_seized_shares` and 2 more |

The script that runs them: [`scripts/mutate.py`](../scripts/mutate.py), `python3 scripts/mutate.py` (about 10 minutes).

