# Nostro

[![ci](https://github.com/4n0nn43x/nostro/actions/workflows/ci.yml/badge.svg)](https://github.com/4n0nn43x/nostro/actions/workflows/ci.yml) [![NAV feed of the live facilities](https://github.com/4n0nn43x/nostro/actions/workflows/nav.yml/badge.svg)](https://github.com/4n0nn43x/nostro/actions/workflows/nav.yml)

**Stellar holds $3.56B of tokenized real-world assets, yet about 0.1% of that value backs a loan (RedStone Research, October 2026).** Nostro turns the biggest idle pile, tokenized T-bill and money market fund shares, into prefunding credit for the companies that move money on Stellar: a remittance company pledges its fund shares, draws USDC to pay out in the destination country before its customer's money settles, and repays when it does. The full lifecycle runs on testnet in one command: 42 transactions, about 6 minutes, every one linked in [`proofs/testnet-run.json`](proofs/testnet-run.json).

- Soroban contracts in Rust: [`contracts/facility`](contracts/facility/src/lib.rs) (the credit line), [`contracts/fund`](contracts/fund/src/lib.rs) (a fund transfer agent), [`contracts/oracle`](contracts/oracle/src/lib.rs) (SEP-40 NAV feed)
- 48 contract tests, including a property test that replays 64 random sequences of up to 60 operations against the whole stack and checks the accounting after every step
- A live facility on testnet with production parameters: [`deployments/testnet.json`](deployments/testnet.json), [facility on stellar.expert](https://stellar.expert/explorer/testnet/contract/CCACONNTQFWPEA7TMA5JY4MFOAKM3WI74NAWG3SB6BPAYANLQJHOQZQ6)
- A [web app](https://4n0nn43x.github.io/nostro/) where you open your own credit line in about 40 seconds and use it: pledge, draw, get refused, repay, default, lend. No wallet needed, Freighter welcome

## The problem

Cross-border payment companies pay out before they get paid. A US remittance company sending pesos to Mexico or shillings to Tanzania must hold cash at its payout partner days ahead of each customer's settlement. That cash earns nothing and costs the sender: the World Bank puts the global average cost of sending $200 at 6.49% (Remittance Prices Worldwide, Q1 2025), and the BIS Committee on Payments and Market Infrastructures finds that funding costs drive the high price of cross-border payments, while short overlaps between national settlement hours force providers to preposition liquidity (CPMI Brief 13, May 2026).

The same companies already park treasury in tokenized money market funds on Stellar, where Franklin Templeton's BENJI, Ondo's USDY and Etherfuse's bonds live next to USDC. Those shares should be the obvious collateral for a two-day advance, but they are almost never used. RedStone found why in October 2026: 83% of tokenized RWA value has no on-chain market where a lender could sell seized collateral, and issuer controls (AUTH_REQUIRED, freeze, clawback) stop permissionless liquidation. Lending protocols built for free-floating tokens cannot take them.

## What Nostro does

Nostro is a credit facility designed around those controls instead of against them.

| Step | What happens on-chain |
|---|---|
| Lenders fund the pool | USDC in, transferable pool shares out; interest accrues per second; a FIFO queue pays exits as repayments arrive |
| The credit desk approves a borrower | Limit and rate per borrower, set by the operator (a remittance company, an anchor, a PSP) |
| The borrower pledges fund shares | The fund issuer approves the facility as a holder; the shares never leave the issuer's control perimeter |
| Draw | USDC goes straight to the payout partner, to a muxed M address (sub-account id) or a muxed contract W address (CAP-84) |
| Repay | Anyone can repay. A bank or anchor can also send a plain USDC transfer to the draw's own W address: the `to_muxed_id` in the transfer event names the draw, and the settlement agent settles it once. Any excess, or a payment to a draw already closed, goes back to the sender in the same call |
| Weekends and holidays | Payouts do not stop when the fund closes, so the facility keeps lending, at 80% of each limit (72% of NAV instead of 90%), because shares seized on a Saturday wait for the fund to reopen before they can be redeemed. The calendar is on-chain: New York time and the US bond market holidays. On Sunday 20 December 2026 the live facility [lent 100 USDC](https://stellar.expert/explorer/testnet/tx/ee0e647bb3bca4c4983bd9f3eeca732f7f004039faafd587d43d9ecf124bdc56) with the fund closed |
| New credit gates | A fresh NAV (SEP-40 oracle, 36 h), a borrower the fund has not frozen, no overdue draw or open margin call |
| Margin call | Anyone can open one when debt passes 95% of collateral value or a draw is overdue; the borrower has 24 h to cure |
| Default | The pledged shares move into a lot. Two exits that work for permissioned assets: a Dutch auction (1% to 5% under NAV) open only to holders the fund approved, enforced by the asset itself, and redemption at NAV with the fund's transfer agent. Only what the debt needs is sold; the rest goes back to the borrower |
| Losses | A first-loss reserve funded by 10% of interest absorbs shortfalls before lenders |
| Issuer controls | Per borrower, inside the facility's pooled balance. A borrower the fund freezes stops borrowing against its shares at once, and the fund can claw back part of one borrower's pledge (`issuer_clawback`) with the facility's books following in the same call. The issuer never has to freeze the facility |

```mermaid
sequenceDiagram
    participant L as Lender
    participant F as Facility
    participant B as Remittance company
    participant P as Payout partner (M address)
    participant K as Settlement bank
    participant T as Fund transfer agent
    L->>F: deposit USDC, get shares
    B->>F: pledge tMMF shares (issuer-approved holder)
    B->>F: draw 2,500 USDC
    F->>P: USDC to M...(id 7)
    K->>F: USDC to W(facility, draw 1)
    Note over F: agent reads to_muxed_id = 1, settle_inbound
    B--xF: misses a maturity
    F->>F: margin call, 24 h cure, liquidate into a lot
    F->>T: Dutch auction to approved holders, then redeem the rest at NAV
    F->>B: unsold shares and surplus returned
    F->>L: share price keeps the interest, reserve takes first loss
```

### Why not a Blend pool

Blend is Stellar's main lending protocol, and it is built for tokens anyone may hold. A tokenized fund share breaks three of its assumptions. Its liquidation auctions are open to every account, while the share can only move to holders the fund approved. It does not read the issuer's freeze, so an issuer that must stop one borrower has to freeze the whole pool, and every lender with it. And it prices collateral as if a market were always there, while the fund only redeems on business days. Nostro is built on those three facts: seized shares go to approved holders and then to the fund at NAV, a freeze stops one borrower, and the calendar sets how much a weekend lends.

## Try it

**In the browser, as the borrower.** Open https://4n0nn43x.github.io/nostro/ (or `npm run app` with Node 22.12+ and http://localhost:5173) and press **Open a test credit line**. You are now the remittance company, and every button is a transaction you sign:

1. The page creates a testnet account for you, or connects your Freighter wallet. You apply on-chain, with a 1 XLM payment to the credit desk and the memo `credit line`. The desk reads it from the ledger, the fund registers you as a holder, and the facility sets your limit.
2. **Pledge** fund shares and your credit limit appears.
3. **Draw** USDC to the payout partner's M address, or to any address of yours. Ask for 10,000 and the contract refuses.
4. **Repay** by sending USDC to the advance's own W address, from the page or from any wallet. The desk reads the loan number from the transfer, closes the advance and sends any excess back.
5. **Play the fund issuer.** Ask the fund's transfer agent to freeze your account: your borrowing limit drops to zero while your shares still secure the debt, and the contract refuses new advances. Lift the freeze, then have the fund claw back 100 tMMF of your pledge: the facility takes them off your books in the same transaction. Each request is a 0.1 XLM payment with a memo, answered in 10 to 25 seconds.
6. Or choose a 1-minute advance and let it run out: margin call, seizure, auction, redemption at NAV, and the shares the debt did not need come back to you. About 4 minutes.
7. **Lend** USDC to the pool and withdraw it.

Next to your line, a panel shows what the contract checks before it lends, read from the chain every few seconds: the fund's NAV and its age, whether the fund redeems today, whether the fund approves your account, how far the NAV can fall before a margin call, and the pool's free cash.

These lines live on the [practice facility](https://stellar.expert/explorer/testnet/contract/CDZBWEE4LWQLHTIIKKNELJO7QJG4MW3CPKTCIHPOA7D3BOCPPZCCDDVH): the same contracts as the live one, open every day, with advances of 1 to 10 minutes and a 1-minute margin call ([`deployments/practice.json`](deployments/practice.json)).

**In the browser, as a spectator.** **Run it on testnet**, further down, plays a whole loan with seven fresh accounts and a receipt for every transaction. The page also reads the long-lived facility from chain: how far the fund's NAV can fall before a margin call, the lender pool, the NAV next to RedStone's live USDY price on mainnet, open draws with their W repayment address, and the latest movements.

**In a terminal.**

```bash
npm install
npm run demo
```

The script needs only Node and internet access. It funds 7 fresh accounts with friendbot, buys Circle's testnet USDC on the Stellar DEX, issues a fund asset with `AUTH_REQUIRED | AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED`, deploys the three contracts from [`artifacts/`](artifacts), and plays the lifecycle: a prefunded payout repaid through a W address with the overpayment sent back, a fund holiday that lends 80% of the usual limit (a large draw refused, a smaller one paid out), the fund freezing the borrower and then clawing back part of its pledge, a missed maturity, a margin call, a liquidation, an auction fill, a redemption at NAV and the lender's exit. It prints each transaction with its stellar.expert link and writes them to `proofs/testnet-run.json`.

## Verify in 5 minutes

| Check | Command | Expected |
|---|---|---|
| What runs on testnet is this repository, no key needed | `npm run verify` | "all 24 checks passed": the code of all 9 deployed contracts equals [`artifacts/`](artifacts), the fund share is a regulated asset whose admin is the fund contract, each live facility holds the cash its books owe with a fresh NAV and lends while the fund is closed, and every transaction in [`proofs/`](proofs) and [`deployments/`](deployments) is on the ledger and succeeded |
| Contract tests | `cargo test --workspace` | 48 passed (facility 38 with the property test, fund 5, oracle 5) |
| Each defense is tested | `python3 scripts/mutate.py` | "8 of 8 mutations caught": each defense is removed in turn and a named test fails, threat by threat in [`docs/security.md`](docs/security.md) |
| Build the wasm | `make wasm` (Stellar CLI 30.0.1, Rust 1.99.1) | facility 56 KB, fund 12 KB, oracle 7 KB, byte for byte the files in `artifacts/` (CI rebuilds them on every push) |
| End to end on testnet | `npm run demo` | "Done in about 380 s, 42 transactions" |
| A visitor's credit line, against the hosted desk | `npm run line` | "all checks passed" in about 7 minutes: 7 refusals, a W-address repayment, a freeze and a clawback by the fund, a default recovered |
| Fees and timings of a run | `npm run measure` | table in [`docs/measurements.md`](docs/measurements.md) |

Testnet runs to read without running anything: [`proofs/testnet-run.json`](proofs/testnet-run.json) (lifecycle) and [`deployments/testnet.json`](deployments/testnet.json) (live facility, with its deployment transactions).

## Built on Stellar, not next to it

| Stellar feature | Where | Why Nostro needs it |
|---|---|---|
| Classic asset issuer flags: `AUTH_REQUIRED`, `AUTH_REVOCABLE`, `AUTH_CLAWBACK_ENABLED` | [`sdk/scenario.ts:111`](sdk/scenario.ts#L111) | The collateral is a regulated fund share; the issuer decides who may hold it |
| Stellar Asset Contract admin handed to a contract | [`contracts/fund/src/lib.rs:165`](contracts/fund/src/lib.rs#L165), [`:175`](contracts/fund/src/lib.rs#L175), [`:185`](contracts/fund/src/lib.rs#L185), [`:257`](contracts/fund/src/lib.rs#L257) | The fund's transfer agent onboards, freezes, claws back and mints through `set_authorized`, `clawback`, `mint` |
| Issuer freeze and clawback per borrower, on a pooled SAC balance | [`contracts/facility/src/lib.rs:979`](contracts/facility/src/lib.rs#L979), [`:981`](contracts/facility/src/lib.rs#L981), [`:1001`](contracts/facility/src/lib.rs#L1001), [`:1426`](contracts/facility/src/lib.rs#L1426) | The facility reads the asset's `authorized` flag for each borrower and lets only the asset's admin claw back one borrower's pledge, so the issuer keeps its controls without freezing the facility |
| Issuer approval as the liquidation whitelist | [`contracts/facility/src/lib.rs:801`](contracts/facility/src/lib.rs#L801) | The auction sends shares with a plain SAC transfer; the asset refuses any buyer the fund did not approve |
| `MuxedAddress` payouts (CAP-84) | [`contracts/facility/src/lib.rs:496`](contracts/facility/src/lib.rs#L496), [`:552`](contracts/facility/src/lib.rs#L552) | Draws land in the payout partner's sub-account |
| Muxed contract W addresses and `to_muxed_id` events | [`sdk/nostro.ts:375`](sdk/nostro.ts#L375), [`sdk/nostro.ts:441`](sdk/nostro.ts#L441), [`sdk/line.ts:232`](sdk/line.ts#L232), [`contracts/facility/src/lib.rs:584`](contracts/facility/src/lib.rs#L584) | Each draw has its own repayment address that any bank or wallet can pay |
| Unified asset events (CAP-67): a classic payment emits a `transfer` event that carries its memo | [`sdk/line.ts:109`](sdk/line.ts#L109), [`sdk/line.ts:263`](sdk/line.ts#L263), [`scripts/keeper.ts:176`](scripts/keeper.ts#L176) | A company applies for credit by paying the desk with a memo; the desk answers from the ledger, with no server in between |
| SEP-40 oracle interface, RedStone layout | [`contracts/oracle/src/lib.rs:108`](contracts/oracle/src/lib.rs#L108), [`contracts/facility/src/lib.rs:39`](contracts/facility/src/lib.rs#L39) | The facility reads RedStone on mainnet without a code change |
| RedStone on mainnet (USDY NAV) | [`sdk/nostro.ts:399`](sdk/nostro.ts#L399) | The testnet NAV mirrors the live USDY price |
| `authorize_as_current_contract` | [`contracts/facility/src/lib.rs:847`](contracts/facility/src/lib.rs#L847), [`contracts/fund/src/lib.rs:200`](contracts/fund/src/lib.rs#L200) | The facility pre-authorizes the fund burning its seized shares during redemption; the fund pre-authorizes the asset's clawback of a pledge inside the facility |
| Constructors, `#[contractevent]`, TTL extension | [`contracts/facility/src/lib.rs:92`](contracts/facility/src/lib.rs#L92), [`types.rs`](contracts/facility/src/types.rs), [`lib.rs:1162`](contracts/facility/src/lib.rs#L1162) | One-transaction deployment, indexable events, state that does not expire |
| Upgrades through `update_current_contract` | [`contracts/facility/src/lib.rs:257`](contracts/facility/src/lib.rs#L257) | Admin-controlled code upgrades |
| Classic DEX path payments | [`sdk/scenario.ts:80`](sdk/scenario.ts#L80) | Test accounts buy real Circle testnet USDC |
| Fixed signed amounts with in-call refunds | [`contracts/facility/src/lib.rs:1175`](contracts/facility/src/lib.rs#L1175), test [`test.rs:748`](contracts/facility/src/test.rs#L748) | Interest and auction prices move between simulation and execution; signatures must not |

## Numbers

- 48 contract tests; the property test, which also freezes borrowers, claws back pledges and changes the after-hours share at random, checks after every random step that token balance covers pool cash plus amounts owed, that open draws carry exactly the pool's principal, that lender shares and pledged fund shares are both conserved that the share price only falls when a loss is booked, and that no draw, roll or collateral release goes past the limit the calendar allows at that moment ([`prop.rs`](contracts/facility/src/test/prop.rs))
- Lifecycle on testnet from a fresh clone: 42 transactions in 377 s including 4 enforced waits (maturity, cure window, auction window, settlement delay), 2.85 XLM of fees in total, median confirmation 3.6 s from submission ([`docs/measurements.md`](docs/measurements.md))
- Wasm: facility 56,847 bytes, fund 12,545 bytes, oracle 7,274 bytes (limit 131,072)

## On testnet and on mainnet

On testnet, the fund share tMMF is issued by Nostro's fund contract and priced at the live USDY NAV that RedStone publishes on Stellar mainnet; lenders and borrowers use Circle's testnet USDC. On mainnet the facility reads RedStone's SEP-40 contract (`CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`), lists the issuer's own share token as collateral, and uses the issuer's transfer agent as its redemption desk. The contracts do not change.

## Repository

| Path | Content |
|---|---|
| [`contracts/facility`](contracts/facility) | Credit facility, tests and property test |
| [`contracts/fund`](contracts/fund) | Fund transfer agent: holder registry, NAV, subscribe, redeem with settlement delay |
| [`contracts/oracle`](contracts/oracle) | SEP-40 NAV oracle with publisher allow-list and bounded history |
| [`sdk`](sdk) | TypeScript toolkit, lifecycle scenario and visitor credit line, shared by the CLI and the browser |
| [`scripts`](scripts) | `demo`, `line`, `verify`, `deploy`, `keeper`, `nav` (backup NAV publisher and health check), `upgrade`, `measure`, `mutate.py` |
| [`app`](app) | Web app: your own credit line, priced example, in-browser run with receipts, live facility |
| [`docs/architecture.md`](docs/architecture.md) | Accounting, risk parameters, default path, roles |
| [`docs/security.md`](docs/security.md) | Threats, the defense in the code and the test for each, accounting invariants, mutation checks |
| [`AGENTS.md`](AGENTS.md) | Setup and commands for coding agents and judges |

## Sources

- RedStone Research on Stellar RWAs, October 2026, reported by [onebullex](https://www.onebullex.com/news/articles/stellar-rwa-value-hits-3-56-billion-but-issuer-controls-block-defi-collateral-use) and [crypto.news](https://crypto.news/stellars-3b-rwa-market-faces-a-2m-defi-gap/)
- World Bank, [Remittance Prices Worldwide, Q1 2025](https://remittanceprices.worldbank.org/sites/default/files/rpw_main_report_and_annex_q125_1_0.pdf)
- BIS CPMI, [Brief 13, May 2026](https://www.bis.org/cpmi/publ/brief13.pdf)
- Stellar, [oracle providers and RedStone contract addresses](https://developers.stellar.org/docs/data/oracles/oracle-providers)

## License

Apache-2.0
